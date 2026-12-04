import { ethers } from "ethers";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ERC20_ABI, FORWARDER_ABI } from "./deposit-abis";
import { createAdminNotification, createUserNotification } from "@/lib/notifications.functions";

const DEFAULT_USDT_ADDRESS = "0x55d398326f99059fF775485246999027B3197955";
const DEFAULT_FACTORY_ADDRESS = "0x09Bc7cAA3A2f0f1fBD559165D00bccB01FddB1fC";
const DEFAULT_HOT_WALLET_ADDRESS = "0x05aC1f45B5D2d3f00A099B0176f11D89C7f29e72";

function getConfig() {
  const bscRpcUrl = (process.env.BSC_RPC_URL || "https://bsc-dataseed.binance.org/").trim();
  const usdtAddress = (process.env.USDT_ADDRESS || DEFAULT_USDT_ADDRESS).trim();
  const factoryAddress = (process.env.FACTORY_ADDRESS || DEFAULT_FACTORY_ADDRESS).trim();
  const hotWalletAddress = (process.env.HOT_WALLET_ADDRESS || DEFAULT_HOT_WALLET_ADDRESS).trim();
  const adminPrivateKey = (process.env.ADMIN_PRIVATE_KEY || "").trim();
  const masterFallbackSecret = (
    process.env.DEPOSIT_MASTER_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    "auratrade_master_wallet_seed_v1"
  ).trim();

  const rpcList = Array.from(
    new Set(
      [
        bscRpcUrl,
        "https://bsc-rpc.publicnode.com",
        "https://bsc-dataseed1.defibit.io/",
        "https://bsc-dataseed1.ninicoin.io/",
        "https://1rpc.io/bnb",
        "https://bsc-dataseed.binance.org/",
      ].filter(Boolean),
    ),
  );

  return {
    bscRpcUrl,
    usdtAddress,
    factoryAddress,
    hotWalletAddress,
    adminPrivateKey,
    masterFallbackSecret,
    rpcList,
  };
}

// Prevent concurrent checks/sweeps on the same deposit address within this process
const sweepingAddresses = new Set<string>();
let primaryProvider: ethers.JsonRpcProvider | null = null;
let pollInterval: ReturnType<typeof setInterval> | null = null;

function createBscProvider(rpcUrl: string) {
  return new ethers.JsonRpcProvider(rpcUrl, 56, { staticNetwork: true });
}

async function executeWithRpcFallback<T>(fn: (provider: ethers.JsonRpcProvider) => Promise<T>): Promise<T> {
  const { rpcList } = getConfig();
  let lastErr: unknown;
  for (let i = 0; i < rpcList.length; i++) {
    const rpcUrl = rpcList[i];
    try {
      const rpcProvider =
        i === 0
          ? (primaryProvider ?? (primaryProvider = createBscProvider(rpcUrl)))
          : createBscProvider(rpcUrl);
      return await fn(rpcProvider);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("All BSC RPC endpoints failed");
}

function normalizePrivateKey(pk: string): string {
  const clean = pk.trim();
  return clean.startsWith("0x") ? clean : `0x${clean}`;
}

/**
 * Deterministically derives a unique, permanent EVM deposit wallet for each user.
 * Derived from server master key + user's immutable identifier (email or userId),
 * so the address NEVER changes across reloads, restarts, or deployments,
 * and the private key can always be reconstructed for sweeping.
 */
export function getDeterministicUserWallet(
  userId: string,
  userEmail?: string | null,
  customProvider?: ethers.Provider,
): ethers.Wallet {
  const { adminPrivateKey, masterFallbackSecret } = getConfig();
  const cleanEmail = userEmail ? String(userEmail).trim().toLowerCase() : "";
  const identifier = cleanEmail || `uid_${userId}`;
  const masterSecret = (adminPrivateKey || masterFallbackSecret)
    .trim()
    .replace(/^0x/i, "");

  const derivedPrivateKey = ethers.keccak256(
    ethers.toUtf8Bytes(`AURATRADE_USER_DEPOSIT_WALLET_V1:${masterSecret}:${identifier}`),
  );

  return new ethers.Wallet(derivedPrivateKey, customProvider);
}

/**
 * Generates or retrieves the permanent, unique, deterministic BEP-20 deposit address for a user.
 * Never overwrites or randomizes an address on reload.
 */
export async function generateDepositAddress(userId: string, userEmail?: string | null): Promise<string> {
  if (!userId) throw new Error("userId is required");

  // Fetch customer row to resolve email if not passed
  const { data: customer } = await supabaseAdmin
    .from("customers")
    .select("email, deposit_address, unswept_credited_wei")
    .eq("user_id", userId)
    .maybeSingle();

  let effectiveEmail = (userEmail || customer?.email || "").trim().toLowerCase();
  if (!effectiveEmail) {
    try {
      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (authUser?.user?.email) {
        effectiveEmail = authUser.user.email.trim().toLowerCase();
      }
    } catch {
      // ignore fallback lookup error
    }
  }

  const detWallet = getDeterministicUserWallet(userId, effectiveEmail);
  const permanentAddress = detWallet.address;
  const permanentPrivateKey = detWallet.privateKey;

  // Upsert into user_deposit_wallets without wiping unswept_credited_wei
  const { data: existingWallet } = await supabaseAdmin
    .from("user_deposit_wallets")
    .select("address, unswept_credited_wei")
    .eq("address", permanentAddress)
    .maybeSingle();

  if (!existingWallet) {
    const { error: insErr } = await supabaseAdmin.from("user_deposit_wallets").insert({
      address: permanentAddress,
      user_id: userId,
      email: effectiveEmail || null,
      private_key: permanentPrivateKey,
      unswept_credited_wei: "0",
    });
    if (insErr && !insErr.message.toLowerCase().includes("duplicate")) {
      console.error("[CRYPTO] Failed to insert user_deposit_wallets:", insErr.message);
    }
  } else {
    await supabaseAdmin
      .from("user_deposit_wallets")
      .update({
        user_id: userId,
        email: effectiveEmail || null,
        private_key: permanentPrivateKey,
      })
      .eq("address", permanentAddress);
  }

  // Sync permanent deposit_address to customers table
  if (customer?.deposit_address !== permanentAddress) {
    await supabaseAdmin
      .from("customers")
      .update({ deposit_address: permanentAddress })
      .eq("user_id", userId);
  }

  return permanentAddress;
}

type WalletRecord = {
  address: string;
  user_id: string;
  email: string | null;
  private_key: string;
  unswept_credited_wei: string;
};

/**
 * Inspects a single user deposit address on BSC, credits any new BEP-20 USDT balance
 * with strict idempotency (via unswept_credited_wei + optimistic locking),
 * notifies BOTH user and admin, and auto-sweeps USDT to HOT_WALLET_ADDRESS.
 */
async function inspectAndProcessDepositAddress(
  walletRow: WalletRecord,
): Promise<{ credited: number; swept: boolean; sweepTxHash?: string }> {
  const { address, user_id: userId, email, private_key: privateKey } = walletRow;
  if (!address || !userId) return { credited: 0, swept: false };

  const lockKey = address.trim().toLowerCase();
  if (sweepingAddresses.has(lockKey)) {
    return { credited: 0, swept: false };
  }

  sweepingAddresses.add(lockKey);
  let creditedAmount = 0;
  let swept = false;
  let sweepTxHash: string | undefined;

  try {
    const { usdtAddress, adminPrivateKey, hotWalletAddress } = getConfig();

    const balanceWei = await executeWithRpcFallback<bigint>(async (rpcProvider) => {
      const contract = new ethers.Contract(usdtAddress, ERC20_ABI, rpcProvider);
      return await contract.balanceOf(address);
    });

    const { data: currentRecord } = await supabaseAdmin
      .from("user_deposit_wallets")
      .select("unswept_credited_wei, email")
      .eq("address", address)
      .maybeSingle();

    const currentUnsweptStr = currentRecord?.unswept_credited_wei || "0";
    const unsweptCreditedWei = BigInt(currentUnsweptStr);
    const effectiveEmail = currentRecord?.email || email || "";

    if (balanceWei === 0n) {
      if (unsweptCreditedWei > 0n) {
        await supabaseAdmin
          .from("user_deposit_wallets")
          .update({ unswept_credited_wei: "0" })
          .eq("address", address);
        await supabaseAdmin
          .from("customers")
          .update({ unswept_credited_wei: "0" })
          .eq("user_id", userId);
      }
      return { credited: 0, swept: false };
    }

    let latestDepositId: string | null = null;

    if (balanceWei > unsweptCreditedWei) {
      const newDepositWei = balanceWei - unsweptCreditedWei;
      const rawAmount = parseFloat(ethers.formatUnits(newDepositWei, 18));
      const amount = Math.round(rawAmount * 1e6) / 1e6;

      if (amount > 0) {
        // Optimistic lock update so blue/green cluster instances can never double-credit the same balance
        const { data: claimed, error: claimErr } = await supabaseAdmin
          .from("user_deposit_wallets")
          .update({ unswept_credited_wei: balanceWei.toString() })
          .eq("address", address)
          .eq("unswept_credited_wei", currentUnsweptStr)
          .select("address")
          .maybeSingle();

        if (claimErr || !claimed) {
          // Another worker already claimed this balance delta
          return { credited: 0, swept: false };
        }

        await supabaseAdmin
          .from("customers")
          .update({ unswept_credited_wei: balanceWei.toString() })
          .eq("user_id", userId);

        const txHash = `bsc_usdt_${address.slice(0, 10).toLowerCase()}_${balanceWei.toString()}_${Date.now()}`;
        console.log(
          `[DEPOSIT DETECTED] +${amount} USDT for user ${userId} (${effectiveEmail}) at ${address}`,
        );

        // Insert as pending then update to approved so PostgreSQL trg_deposit_status fires cleanly:
        // credits customers.balance + total_deposited, upgrades demo -> real, writes wallet_transactions,
        // and applies first-deposit welcome bonus automatically!
        const { data: depRow, error: insDepErr } = await supabaseAdmin
          .from("deposits")
          .insert({
            user_id: userId,
            amount,
            currency: "USDT",
            network: "BEP20",
            method: "crypto_auto_bep20",
            tx_hash: txHash,
            from_address: address,
            status: "pending",
            admin_notes: "Auto-credited USDT (BEP-20) deposit",
          })
          .select("id")
          .single();

        if (insDepErr || !depRow) {
          // Roll back unswept_credited_wei so the next poll retries cleanly
          await supabaseAdmin
            .from("user_deposit_wallets")
            .update({ unswept_credited_wei: currentUnsweptStr })
            .eq("address", address);
          throw new Error(insDepErr?.message || "Failed to insert deposit row");
        }

        const { error: approveErr } = await supabaseAdmin
          .from("deposits")
          .update({
            status: "approved",
            admin_notes: "Auto-credited USDT (BEP-20) deposit",
          })
          .eq("id", depRow.id)
          .eq("status", "pending");

        if (approveErr) {
          throw new Error(`Failed to approve deposit ${depRow.id}: ${approveErr.message}`);
        }

        latestDepositId = depRow.id;
        creditedAmount = amount;

        // Upgrade customer account_type to real (belt-and-suspenders alongside trigger)
        await supabaseAdmin
          .from("customers")
          .update({ account_type: "real" })
          .eq("user_id", userId);

        const formattedAmt = amount.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 4,
        });

        // 1. Notify USER
        await createUserNotification({
          userId,
          type: "deposit",
          title: "Deposit Credited",
          message: `Your deposit of ${formattedAmt} USDT (BEP-20) has been successfully credited to your account.`,
          link: "/deposit",
          meta: {
            deposit_id: depRow.id,
            amount,
            currency: "USDT",
            network: "BEP20",
            address,
            tx_hash: txHash,
          },
        });

        // 2. Notify ADMIN
        await createAdminNotification({
          type: "deposit",
          title: "⚡ Crypto Auto-Deposit Received",
          message: `$${formattedAmt} USDT auto-deposited for ${effectiveEmail || `User ${userId.slice(0, 8)}`}.`,
          userId,
          userEmail: effectiveEmail || null,
          link: "/admin/operations",
          meta: {
            deposit_id: depRow.id,
            amount,
            currency: "USDT",
            network: "BEP20",
            address,
            tx_hash: txHash,
          },
        });
      }
    } else if (balanceWei < unsweptCreditedWei) {
      await supabaseAdmin
        .from("user_deposit_wallets")
        .update({ unswept_credited_wei: balanceWei.toString() })
        .eq("address", address);
      await supabaseAdmin
        .from("customers")
        .update({ unswept_credited_wei: balanceWei.toString() })
        .eq("user_id", userId);
    }

    // Attempt auto-sweep to HOT_WALLET_ADDRESS whenever balanceWei > 0n
    if (balanceWei > 0n && adminPrivateKey && hotWalletAddress) {
      try {
        console.log(
          `[AUTO-SWEEP] Sweeping ${ethers.formatUnits(balanceWei, 18)} USDT from ${address} -> ${hotWalletAddress}...`,
        );
        const receipt = await flushForwarder(address, usdtAddress, userId, privateKey);
        swept = true;
        sweepTxHash = receipt?.hash;

        await supabaseAdmin
          .from("user_deposit_wallets")
          .update({ unswept_credited_wei: "0" })
          .eq("address", address);
        await supabaseAdmin
          .from("customers")
          .update({ unswept_credited_wei: "0" })
          .eq("user_id", userId);

        if (latestDepositId && sweepTxHash && sweepTxHash !== "already_in_hot_wallet") {
          await supabaseAdmin
            .from("deposits")
            .update({ provider_ref: sweepTxHash })
            .eq("id", latestDepositId);
        }

        if (sweepTxHash) {
          console.log(
            `[AUTO-SWEEP SUCCESS] Swept ${address} -> ${hotWalletAddress} (tx: ${sweepTxHash})`,
          );
        }
      } catch (sweepErr) {
        console.error(
          `[AUTO-SWEEP ERROR] Could not sweep ${address}:`,
          sweepErr instanceof Error ? sweepErr.message : String(sweepErr),
        );
      }
    }
  } catch (err) {
    console.error(
      `[CRYPTO CHECK ERROR] ${address}:`,
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    sweepingAddresses.delete(lockKey);
  }

  return { credited: creditedAmount, swept, sweepTxHash };
}

/**
 * Actively checks all registered deposit wallets for a specific user.
 */
export async function checkUserDeposit(
  userId: string,
  userEmail?: string | null,
): Promise<{ address: string; credited: number; swept: boolean }> {
  if (!userId) return { address: "", credited: 0, swept: false };

  const address = await generateDepositAddress(userId, userEmail);

  const { data: wallets } = await supabaseAdmin
    .from("user_deposit_wallets")
    .select("address, user_id, email, private_key, unswept_credited_wei")
    .eq("user_id", userId);

  let totalCredited = 0;
  let anySwept = false;
  for (const w of (wallets ?? []) as WalletRecord[]) {
    const res = await inspectAndProcessDepositAddress(w);
    totalCredited += res.credited;
    if (res.swept) anySwept = true;
  }

  return { address, credited: totalCredited, swept: anySwept };
}

/**
 * Periodically scans all registered user deposit wallets for incoming BEP-20 USDT & sweeps them.
 */
export async function checkMissedDeposits(): Promise<{
  checked: number;
  creditedTotal: number;
  sweptCount: number;
}> {
  let checked = 0;
  let creditedTotal = 0;
  let sweptCount = 0;

  try {
    const { data: wallets, error } = await supabaseAdmin
      .from("user_deposit_wallets")
      .select("address, user_id, email, private_key, unswept_credited_wei")
      .order("updated_at", { ascending: false })
      .limit(500);

    if (error) {
      console.error("[CRYPTO] checkMissedDeposits query error:", error.message);
      return { checked: 0, creditedTotal: 0, sweptCount: 0 };
    }

    for (const w of (wallets ?? []) as WalletRecord[]) {
      checked++;
      const res = await inspectAndProcessDepositAddress(w);
      creditedTotal += res.credited;
      if (res.swept) sweptCount++;
    }
  } catch (err) {
    console.error(
      "[CRYPTO ERROR] checkMissedDeposits:",
      err instanceof Error ? err.message : String(err),
    );
  }

  return { checked, creditedTotal, sweptCount };
}

/**
 * Sweeps a specific ERC-20 token (default: BEP-20 USDT) or native BNB from a user's
 * deposit wallet (EOA) or Forwarder smart contract clone to HOT_WALLET_ADDRESS.
 */
export async function flushForwarder(
  forwarderAddress: string,
  tokenAddress: string | null = null,
  userId: string | null = null,
  explicitPrivateKey: string | null = null,
): Promise<{ hash: string }> {
  const { adminPrivateKey, hotWalletAddress, usdtAddress } = getConfig();
  const effectiveToken = tokenAddress === "" ? null : (tokenAddress ?? usdtAddress);

  if (!adminPrivateKey || !hotWalletAddress) {
    throw new Error("Crypto service not configured (missing ADMIN_PRIVATE_KEY or HOT_WALLET_ADDRESS)");
  }

  if (forwarderAddress.trim().toLowerCase() === hotWalletAddress.trim().toLowerCase()) {
    return { hash: "already_in_hot_wallet" };
  }

  return await executeWithRpcFallback(async (rpcProvider) => {
    const adminWallet = new ethers.Wallet(normalizePrivateKey(adminPrivateKey), rpcProvider);

    const code = await rpcProvider.getCode(forwarderAddress);
    const isContract = Boolean(code && code !== "0x");

    if (!isContract) {
      // Resolve the matching EOA private key
      const candidates: string[] = [];
      if (explicitPrivateKey) candidates.push(explicitPrivateKey);

      const { data: walletRow } = await supabaseAdmin
        .from("user_deposit_wallets")
        .select("private_key, user_id, email")
        .ilike("address", forwarderAddress.trim())
        .maybeSingle();

      if (walletRow?.private_key) candidates.push(walletRow.private_key);

      const effectiveUserId = userId || walletRow?.user_id || null;
      if (effectiveUserId) {
        const { data: custRow } = await supabaseAdmin
          .from("customers")
          .select("email")
          .eq("user_id", effectiveUserId)
          .maybeSingle();

        const detWallet = getDeterministicUserWallet(
          effectiveUserId,
          custRow?.email || walletRow?.email || null,
          rpcProvider,
        );
        candidates.push(detWallet.privateKey);
      }

      let matchedWallet: ethers.Wallet | null = null;
      for (const pk of candidates) {
        try {
          const w = new ethers.Wallet(normalizePrivateKey(pk), rpcProvider);
          if (w.address.toLowerCase() === forwarderAddress.trim().toLowerCase()) {
            matchedWallet = w;
            break;
          }
        } catch {
          // try next candidate
        }
      }

      if (!matchedWallet) {
        throw new Error(`Private key not found for EOA deposit address ${forwarderAddress}`);
      }

      const feeData = await rpcProvider.getFeeData();
      const minGasPrice = ethers.parseUnits("0.05", "gwei");
      const rawGasPrice = feeData.gasPrice ?? minGasPrice;
      // Add 20% priority bump above network gasPrice (min 0.05 Gwei on BSC)
      const baseGasPrice = rawGasPrice < minGasPrice ? minGasPrice : rawGasPrice;
      const gasPrice = (baseGasPrice * 120n) / 100n;

      if (effectiveToken) {
        const tokenContract = new ethers.Contract(effectiveToken, ERC20_ABI, matchedWallet);
        const balance: bigint = await tokenContract.balanceOf(forwarderAddress);
        if (balance === 0n) throw new Error("No tokens to flush");

        const gasLimit = 65000n;
        const bnbRequired = gasLimit * gasPrice;

        const userBnbBalance = await rpcProvider.getBalance(forwarderAddress);
        if (userBnbBalance < bnbRequired) {
          // Fund exact deficit + 25% buffer so the ERC-20 transfer never runs out of gas
          const bnbNeeded = ((bnbRequired - userBnbBalance) * 125n) / 100n;
          console.log(
            `[GAS] Funding ${ethers.formatEther(bnbNeeded)} BNB from ${adminWallet.address} -> ${forwarderAddress}...`,
          );
          const fundTx = await adminWallet.sendTransaction({
            to: forwarderAddress,
            value: bnbNeeded,
            gasLimit: 21000n,
            gasPrice,
          });
          await fundTx.wait();
        }

        const tx = await tokenContract.transfer(hotWalletAddress, balance, {
          gasLimit,
          gasPrice,
        });
        const receipt = await tx.wait();
        return { hash: receipt?.hash || tx.hash };
      } else {
        const balance = await rpcProvider.getBalance(forwarderAddress);
        const gasLimit = 21000n;
        const bnbRequired = gasLimit * gasPrice;
        if (balance <= bnbRequired) throw new Error("No sufficient BNB to flush");

        const tx = await matchedWallet.sendTransaction({
          to: hotWalletAddress,
          value: balance - bnbRequired,
          gasLimit,
          gasPrice,
        });
        const receipt = await tx.wait();
        return { hash: receipt?.hash || tx.hash };
      }
    }

    // Forwarder smart contract clone logic
    const forwarder = new ethers.Contract(forwarderAddress, FORWARDER_ABI, adminWallet);
    if (effectiveToken) {
      const tokenContract = new ethers.Contract(effectiveToken, ERC20_ABI, rpcProvider);
      const balance: bigint = await tokenContract.balanceOf(forwarderAddress);
      if (balance === 0n) throw new Error("No tokens to flush");

      const tx = await forwarder.flushToken(effectiveToken);
      const receipt = await tx.wait();
      return { hash: receipt?.hash || tx.hash };
    } else {
      const balance = await rpcProvider.getBalance(forwarderAddress);
      if (balance === 0n) throw new Error("No BNB to flush");

      const tx = await forwarder.flushBNB();
      const receipt = await tx.wait();
      return { hash: receipt?.hash || tx.hash };
    }
  });
}

/**
 * Returns the Admin/Gas Wallet BNB balance + Factory & Hot Wallet configuration for Admin UI.
 */
export async function getHotWalletStatus(): Promise<{
  address: string;
  hotWalletAddress: string;
  factoryAddress: string;
  balance: number;
  configured: boolean;
  error?: string;
}> {
  const { adminPrivateKey, hotWalletAddress, factoryAddress } = getConfig();
  try {
    if (!adminPrivateKey) {
      return {
        address: hotWalletAddress,
        hotWalletAddress,
        factoryAddress,
        balance: 0,
        configured: false,
        error: "ADMIN_PRIVATE_KEY not configured",
      };
    }

    const adminWallet = new ethers.Wallet(normalizePrivateKey(adminPrivateKey));
    const bal = await executeWithRpcFallback(async (rpcProvider) => {
      return await rpcProvider.getBalance(adminWallet.address);
    });

    return {
      address: adminWallet.address,
      hotWalletAddress: hotWalletAddress || adminWallet.address,
      factoryAddress,
      balance: Number(ethers.formatEther(bal)),
      configured: true,
    };
  } catch (err) {
    return {
      address: hotWalletAddress,
      hotWalletAddress,
      factoryAddress,
      balance: 0,
      configured: Boolean(adminPrivateKey),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Lists all registered user deposit wallets for the Admin panel (NEVER includes private_key).
 */
export async function listSmartWallets() {
  const { data, error } = await supabaseAdmin
    .from("user_deposit_wallets")
    .select("address, user_id, email, unswept_credited_wei, created_at, updated_at")
    .order("created_at", { ascending: false })
    .limit(500);

  if (error) {
    console.error("[CRYPTO] listSmartWallets error:", error.message);
    return [];
  }
  return data ?? [];
}

/**
 * Starts the 20-second background deposit scanner (safe singleton for long-running Node server).
 */
export function startCryptoDepositPoller() {
  if (pollInterval) return;
  if (process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME) return;

  const { hotWalletAddress, factoryAddress } = getConfig();
  console.log(
    `[CryptoService] Auto-deposit poller active on BSC (Factory: ${factoryAddress} -> Hot Wallet: ${hotWalletAddress})`,
  );

  setTimeout(() => {
    checkMissedDeposits().catch(() => {});
  }, 5000);

  pollInterval = setInterval(() => {
    checkMissedDeposits().catch(() => {});
  }, 20_000);
}
