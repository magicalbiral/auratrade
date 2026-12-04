import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { createUserNotification, createAdminNotification } from "@/lib/notifications.functions";
import { validateBep20Address } from "@/lib/web3/address-validator";

export const getMyWallet = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const [customer, txns, flags] = await Promise.all([
      supabase
        .from("customers")
        .select("balance,total_deposited,total_withdrawn,currency:preferred_coin,full_name,binance_uid,binance_wallet_address,avatar_url")
        .eq("user_id", userId)
        .maybeSingle(),
      supabase
        .from("wallet_transactions")
        .select("id,kind,amount,currency,status,notes,created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50),
      supabase
        .from("site_settings")
        .select("withdraw_binance_uid_enabled,withdraw_wallet_address_enabled,first_deposit_bonus_enabled,first_deposit_bonus_percentage,first_deposit_bonus_min_deposit")
        .eq("id", 1)
        .maybeSingle(),
    ]);
    return {
      customer: customer.data,
      transactions: txns.data ?? [],
      withdraw_flags: {
        binance_uid: false,
        wallet_address: true,
      },
      welcome_bonus_settings: {
        enabled: (flags.data as { first_deposit_bonus_enabled?: boolean } | null)?.first_deposit_bonus_enabled !== false,
        percentage: Number((flags.data as { first_deposit_bonus_percentage?: number } | null)?.first_deposit_bonus_percentage ?? 25),
        min_deposit: Number((flags.data as { first_deposit_bonus_min_deposit?: number } | null)?.first_deposit_bonus_min_deposit ?? 50),
      }
    };
  });

export const getMyInvestments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data } = await supabase
      .from("investments")
      .select("id,service,plan_name,amount,currency,status,started_at,ends_at,created_at,external_provider")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    return data ?? [];
  });

export const requestWithdrawal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      amount: z.number().positive().max(1_000_000),
      destination: z.string().trim().min(10).max(200),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    const addrCheck = validateBep20Address(data.destination);
    if (!addrCheck.valid || !addrCheck.normalized) {
      throw new Error(addrCheck.message || "Invalid BEP-20 wallet address.");
    }

    const { data: cust } = await supabase
      .from("customers")
      .select("balance, email")
      .eq("user_id", userId)
      .maybeSingle();
    const balance = Number(cust?.balance ?? 0);
    if (balance < data.amount) throw new Error("Insufficient balance");

    const { data: row, error } = await supabase
      .from("withdrawals")
      .insert({
        user_id: userId,
        amount: data.amount,
        currency: "USDT",
        destination_type: "wallet_address",
        destination: addrCheck.normalized,
        status: "pending",
      })
      .select()
      .single();
    if (error) throw new Error(error.message);

    const formattedAmt = Number(data.amount).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    await Promise.all([
      createUserNotification({
        userId,
        type: "withdrawal_submitted",
        title: "Withdrawal Request Submitted",
        message: `Your withdrawal of $${formattedAmt} USDT (BEP-20) to ${addrCheck.normalized} is pending review.`,
        link: "/withdraw",
      }),
      createAdminNotification({
        type: "withdrawal_submitted",
        title: `New Withdrawal: $${formattedAmt} USDT`,
        message: `${cust?.email || userId} requested $${formattedAmt} USDT (BEP-20) to ${addrCheck.normalized}.`,
        userId,
        userEmail: cust?.email ?? null,
        link: "/admin/operations",
      }),
    ]);

    return row;
  });

export const createInvestment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      service: z.enum(["ai_trading", "mining", "staking"]),
      plan_name: z.string().trim().min(1).max(100),
      amount: z.number().positive().max(1_000_000),
      duration_days: z.number().int().min(1).max(3650).optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: cust } = await supabase
      .from("customers")
      .select("balance")
      .eq("user_id", userId)
      .maybeSingle();
    const balance = Number(cust?.balance ?? 0);
    if (balance < data.amount) {
      throw new Error("Insufficient balance. Deposit first, then invest.");
    }
    // Insert as pending, then activate to fire trg_investment_status
    // (debits balance + records wallet_transaction atomically in the trigger).
    const { data: row, error } = await supabase
      .from("investments")
      .insert({
        user_id: userId,
        service: data.service,
        plan_name: data.plan_name,
        amount: data.amount,
        status: "pending",
      })
      .select()
      .single();
    if (error) throw new Error(error.message);

    const startedAt = new Date();
    const days = data.duration_days ?? 30;
    const endsAt = new Date(startedAt.getTime() + days * 24 * 60 * 60 * 1000);
    const { data: activated, error: actErr } = await supabaseAdmin
      .from("investments")
      .update({
        status: "active",
        started_at: startedAt.toISOString(),
        ends_at: endsAt.toISOString(),
      })
      .eq("id", row.id)
      .select()
      .single();
    if (actErr) {
      // Roll back the pending row so we don't leave orphans
      await supabaseAdmin.from("investments").delete().eq("id", row.id);
      throw new Error(actErr.message);
    }
    return activated;
  });

export const listLiveActiveInvestments = createServerFn({ method: "POST" })
  .handler(async () => {
    const { data, error } = await supabaseAdmin
      .from("investments")
      .select("id,service,plan_name,amount,started_at,ends_at,user_id")
      .eq("status", "active")
      .order("started_at", { ascending: false })
      .limit(30);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    const userIds = Array.from(new Set(rows.map((r) => r.user_id)));
    const handles = new Map<string, string>();
    if (userIds.length > 0) {
      const { data: custs } = await supabaseAdmin
        .from("customers")
        .select("user_id,full_name")
        .in("user_id", userIds);
      for (const c of custs ?? []) {
        const name = (c.full_name ?? "").trim();
        const h = name ? name.slice(0, 2) + "***" : "an***";
        handles.set(c.user_id as string, h);
      }
    }
    return rows.map((r) => ({
      id: r.id,
      service: r.service,
      plan_name: r.plan_name,
      amount: Number(r.amount),
      started_at: r.started_at,
      ends_at: r.ends_at,
      masked_handle: handles.get(r.user_id as string) ?? "an***",
    }));
  });

export const getMyWelcomeBonus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data } = await supabase
      .from("welcome_bonuses")
      .select("amount,granted_at")
      .eq("user_id", userId)
      .maybeSingle();
    return data;
  });

export const getMyDeposits = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data } = await supabase
      .from("deposits")
      .select("id,amount,currency,network,tx_hash,from_address,provider_ref,status,created_at,approved_at,admin_notes")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);
    return data ?? [];
  });

export const getMyWithdrawals = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data } = await supabase
      .from("withdrawals")
      .select("id,amount,currency,destination,destination_type,status,created_at,paid_at,admin_notes")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);
    return data ?? [];
  });

export const updateBinanceUid = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      binance_uid: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    // Use admin client because RLS on customers has no user UPDATE policy.
    const { error } = await supabaseAdmin
      .from("customers")
      .update({ binance_uid: data.binance_uid })
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
    return { ok: true, binance_uid: data.binance_uid };
  });

export const getMyProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { referredBy?: string } | void) => d)
  .handler(async ({ data: input, context }) => {
    const { supabase, userId } = context;
    let { data } = await supabase
      .from("customers")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();

    const referredBy = input && typeof input === 'object' && 'referredBy' in input ? input.referredBy : undefined;

    if (!data) {
      // Self-heal: Create customer record if missing (e.g. Google OAuth or failed email confirmation)
      const { data: userAuth } = await supabaseAdmin.auth.admin.getUserById(userId);
      const u = userAuth?.user;
      if (u) {
        const full_name = u.user_metadata?.full_name || u.email?.split('@')[0] || "Unknown";
        const email = u.email || "";
        const avatar_url = u.user_metadata?.avatar_url || null;

        const { data: newCustomer } = await supabaseAdmin.from("customers").upsert(
          {
            user_id: userId,
            full_name,
            email,
            avatar_url,
            binance_uid: "", // Can be empty initially
            referred_by: referredBy || null,
          },
          { onConflict: "user_id" }
        ).select("*").maybeSingle();
        
        data = newCustomer;
      }
    } else if (!data.referred_by && referredBy) {
      await supabaseAdmin.from("customers").update({ referred_by: referredBy }).eq("user_id", userId);
      data.referred_by = referredBy;
    }

    return data;
  });

export const updateMyProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      full_name: z.string().trim().min(1).max(120).optional(),
      phone: z.string().trim().min(4).max(32).regex(/^[+0-9 ()\-]+$/).optional().or(z.literal("")),
      country: z.string().trim().max(80).optional().or(z.literal("")),
      binance_uid: z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional().or(z.literal("")),
      binance_wallet_address: z.string().trim().min(6).max(120).regex(/^[a-zA-Z0-9]+$/).optional().or(z.literal("")),
      preferred_coin: z.enum(["USDT", "BTC", "ETH", "BNB"]).optional(),
      avatar_url: z.string().url().max(1000).optional().or(z.literal("")),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const patch: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      patch[k] = v === "" ? null : (v as string);
    }
    if (Object.keys(patch).length === 0) return { ok: true };
    const { error } = await supabaseAdmin
      .from("customers")
      .update(patch as never)
      .eq("user_id", userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const syncMyEmailVerification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    const { data: userAuth } = await supabaseAdmin.auth.admin.getUserById(userId);
    const confirmedAt = userAuth?.user?.email_confirmed_at;
    if (!confirmedAt) return { verified: false };
    await supabaseAdmin
      .from("customers")
      .update({ email_verified_at: new Date().toISOString() })
      .eq("user_id", userId)
      .is("email_verified_at", null);
    return { verified: true };
  });

export const approveDepositAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      deposit_id: z.string().uuid(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { data: role } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .eq("role", "admin")
      .maybeSingle();
    if (!role) throw new Error("Unauthorized");

    const { data: dep } = await supabaseAdmin
      .from("deposits")
      .select("id, user_id, amount, currency, status")
      .eq("id", data.deposit_id)
      .maybeSingle();
    if (!dep) throw new Error("Deposit not found");
    if (dep.status !== "pending") throw new Error("Deposit already processed");

    const { error } = await supabaseAdmin
      .from("deposits")
      .update({ status: "approved", admin_notes: "Approved by admin" })
      .eq("id", data.deposit_id)
      .eq("status", "pending");
    if (error) throw new Error(error.message);

    await createUserNotification({
      userId: dep.user_id,
      type: "deposit",
      title: "Deposit Approved",
      message: `Your deposit of $${Number(dep.amount).toFixed(2)} ${dep.currency || "USDT"} has been credited to your account.`,
      link: "/deposit",
      meta: { deposit_id: dep.id, amount: dep.amount },
    });

    return { ok: true };
  });

export const rejectDepositAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) =>
    z.object({
      deposit_id: z.string().uuid(),
      reason: z.string().optional(),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;

    // Verify admin
    const { data: role } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", userId).eq("role", "admin").maybeSingle();
    if (!role) throw new Error("Unauthorized");

    const { data: dep } = await supabaseAdmin
      .from("deposits")
      .select("id, user_id, amount, currency")
      .eq("id", data.deposit_id)
      .maybeSingle();

    const { error } = await supabaseAdmin
      .from("deposits")
      .update({ status: "rejected", admin_notes: data.reason ?? "Rejected by admin" })
      .eq("id", data.deposit_id);
    if (error) throw new Error(error.message);

    if (dep) {
      await createUserNotification({
        userId: dep.user_id,
        type: "deposit",
        title: "Deposit Declined",
        message: `Your deposit of $${Number(dep.amount).toFixed(2)} ${dep.currency || "USDT"} was declined.${data.reason ? ` Reason: ${data.reason}` : ""}`,
        link: "/deposit",
        meta: { deposit_id: dep.id, amount: dep.amount },
      });
    }

    return { ok: true };
  });
