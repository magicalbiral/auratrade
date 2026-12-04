import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  checkMissedDeposits,
  checkUserDeposit,
  flushForwarder,
  generateDepositAddress,
  getHotWalletStatus,
  listSmartWallets,
} from "./crypto-service.server";

async function assertAdmin(userId: string) {
  const { data: role } = await supabaseAdmin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (!role) throw new Error("Unauthorized");
}

/**
 * Returns the user's permanent, unique BEP-20 USDT deposit address and triggers a background deposit check.
 */
export const getMyDepositAddress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;

    const { data: cust } = await supabaseAdmin
      .from("customers")
      .select("email, balance")
      .eq("user_id", userId)
      .maybeSingle();

    const address = await generateDepositAddress(userId, cust?.email ?? null);

    // Fire-and-forget on-chain scan when user opens the Deposit page
    checkUserDeposit(userId, cust?.email ?? null).catch(() => {});

    return {
      address,
      network: "Binance Smart Chain (BEP-20)",
      token: "USDT",
      balance: Number(cust?.balance ?? 0),
    };
  });

/**
 * Actively scans the user's BEP-20 deposit address on-chain, credits any new USDT deposit,
 * notifies both user and admin, sweeps to hot wallet, and returns updated balance + history.
 */
export const checkMyDepositStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;

    const { data: cust } = await supabaseAdmin
      .from("customers")
      .select("email")
      .eq("user_id", userId)
      .maybeSingle();

    const result = await checkUserDeposit(userId, cust?.email ?? null);

    const [updatedCust, depositsRes] = await Promise.all([
      supabaseAdmin
        .from("customers")
        .select("balance, total_deposited")
        .eq("user_id", userId)
        .maybeSingle(),
      supabaseAdmin
        .from("deposits")
        .select("id, amount, currency, network, tx_hash, from_address, provider_ref, status, created_at, approved_at, admin_notes")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    return {
      ok: true,
      address: result.address,
      credited: result.credited,
      swept: result.swept,
      balance: Number(updatedCust.data?.balance ?? 0),
      deposits: depositsRes.data ?? [],
    };
  });

/**
 * Admin: returns Hot/Gas wallet BNB balance, Factory address, and all user smart deposit wallets.
 */
export const getAdminCryptoOverview = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.userId);
    const [hotWallet, smartWallets] = await Promise.all([
      getHotWalletStatus(),
      listSmartWallets(),
    ]);
    return { hotWallet, smartWallets };
  });

/**
 * Admin: manually triggers a sweep of USDT (or BNB) from a user deposit address to the Hot Wallet.
 */
export const adminFlushAddress = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z
      .object({
        forwarderAddress: z.string().trim().regex(/^0x[a-fA-F0-9]{40}$/, "Invalid EVM address"),
        tokenAddress: z.string().trim().optional().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context.userId);

    const { data: walletRow } = await supabaseAdmin
      .from("user_deposit_wallets")
      .select("user_id, private_key")
      .ilike("address", data.forwarderAddress)
      .maybeSingle();

    const receipt = await flushForwarder(
      data.forwarderAddress,
      data.tokenAddress ?? "0x55d398326f99059fF775485246999027B3197955",
      walletRow?.user_id ?? null,
      walletRow?.private_key ?? null,
    );

    // Reset unswept_credited_wei after successful sweep
    await supabaseAdmin
      .from("user_deposit_wallets")
      .update({ unswept_credited_wei: "0" })
      .ilike("address", data.forwarderAddress);

    if (walletRow?.user_id) {
      await supabaseAdmin
        .from("customers")
        .update({ unswept_credited_wei: "0" })
        .eq("user_id", walletRow.user_id);
    }

    return { ok: true, txHash: receipt.hash };
  });

/**
 * Admin: scans all user deposit addresses on BSC immediately.
 */
export const adminScanAllDeposits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context.userId);
    const result = await checkMissedDeposits();
    return { ok: true, ...result };
  });
