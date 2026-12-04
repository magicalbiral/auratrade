import { createFileRoute, redirect, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { GlassCard, Section } from "@/components/ui-bits";
import { supabase } from "@/integrations/supabase/client";
import { getMyWallet, getMyWithdrawals, requestWithdrawal } from "@/lib/wallet.functions";
import { validateBep20Address } from "@/lib/web3/address-validator";
import { useConnectedWallet } from "@/lib/web3/wallet";
import { toast } from "sonner";

export const Route = createFileRoute("/withdraw")({
  component: WithdrawPage,
  head: () => ({ meta: [{ title: "Withdraw — AuraTrade Ai" }] }),
  beforeLoad: async () => {
    if (typeof window === "undefined") return;
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw redirect({ to: "/login" });
  },
});

type Withdrawal = {
  id: string;
  amount: number;
  currency: string;
  destination: string;
  destination_type: string;
  status: string;
  created_at: string;
  paid_at: string | null;
  admin_notes: string | null;
};

function WithdrawPage() {
  const router = useRouter();
  const [balance, setBalance] = useState(0);
  const [savedWallet, setSavedWallet] = useState<string>("");
  const [amount, setAmount] = useState("");
  const [walletAddress, setWalletAddress] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [items, setItems] = useState<Withdrawal[]>([]);
  const wallet = useConnectedWallet();

  const refresh = async () => {
    const [w, list] = await Promise.all([getMyWallet(), getMyWithdrawals()]);
    const c = w.customer as { balance?: number; binance_wallet_address?: string | null } | null;
    setBalance(Number(c?.balance ?? 0));
    const saved = c?.binance_wallet_address ?? "";
    setSavedWallet(saved);
    if (saved && !walletAddress) {
      setWalletAddress(saved);
    }
    setItems(list as Withdrawal[]);
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parsedAmount = Number(amount);
  const validAmount = Number.isFinite(parsedAmount) && parsedAmount >= 0.01 && parsedAmount <= balance + 1e-6;
  const hasAddressInput = walletAddress.trim().length > 0;
  const addressCheck = useMemo(() => validateBep20Address(walletAddress), [walletAddress]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!validAmount) {
      setMsg({ ok: false, text: "Enter a valid withdrawal amount within your available balance." });
      return;
    }
    if (!addressCheck.valid) {
      setMsg({ ok: false, text: addressCheck.message || "Enter a valid BEP-20 wallet address." });
      return;
    }

    setSubmitting(true);
    try {
      const targetAddress = addressCheck.normalized || walletAddress.trim();
      await requestWithdrawal({
        data: {
          amount: Math.floor(parsedAmount * 100) / 100,
          destination: targetAddress,
        },
      });
      toast.success("Withdrawal request submitted successfully.");
      setMsg({
        ok: true,
        text: `Withdrawal request submitted to BEP-20 wallet ${targetAddress}. Processing typically completes within 3–24 hours.`,
      });
      setAmount("");
      await refresh();
      router.invalidate();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed to submit withdrawal." });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Section className="!py-12 max-w-4xl">
      <Link
        to="/wallet"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary mb-4"
      >
        <ArrowLeft className="w-4 h-4" /> Back to wallet
      </Link>

      <h1 className="text-2xl md:text-3xl font-bold mb-2">Withdraw funds</h1>
      <p className="text-muted-foreground mb-2">
        Available balance:{" "}
        <span className="gradient-text font-bold text-lg">
          ${balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      </p>

      <div className="bg-primary/5 border border-primary/20 rounded-lg p-3 text-sm text-muted-foreground mb-6">
        <span className="font-semibold text-primary">Note:</span> Money that is currently invested in an active
        package is locked and cannot be withdrawn until the package completes. Only your Available Balance can be
        withdrawn.
      </div>

      {wallet && (
        <GlassCard className="mb-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm">
              <Wallet className="w-4 h-4 text-success" />
              <span>
                Use your connected <strong>{wallet.chainName}</strong> wallet
              </span>
              <code className="text-xs font-mono text-muted-foreground">
                {wallet.address.slice(0, 6)}…{wallet.address.slice(-6)}
              </code>
            </div>
            <button
              type="button"
              onClick={() => setWalletAddress(wallet.address)}
              className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground"
            >
              Use this wallet
            </button>
          </div>
        </GlassCard>
      )}

      <GlassCard>
        <form onSubmit={submit} className="space-y-4">
          {/* Network */}
          <div>
            <label className="block text-xs text-muted-foreground mb-1.5">Network</label>
            <div className="w-full rounded-xl border border-white/10 bg-black/40 text-foreground px-4 py-3 text-sm font-medium">
              USDT · Binance Smart Chain (BEP-20)
            </div>
          </div>

          {/* Amount */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="withdraw-amount" className="text-xs text-muted-foreground">
                Amount (USDT)
              </label>
              <button
                type="button"
                onClick={() => setAmount(String(Math.floor(balance * 100) / 100))}
                className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 transition-colors"
              >
                Max: ${balance.toFixed(2)}
              </button>
            </div>
            <input
              id="withdraw-amount"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className={`w-full rounded-xl border bg-black/40 text-foreground font-mono px-4 py-3 text-sm placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 ${
                amount && !validAmount
                  ? "border-destructive/60 focus:border-destructive focus:ring-destructive"
                  : "border-white/10 focus:border-primary focus:ring-primary"
              }`}
            />
            {amount && parsedAmount > balance + 1e-6 && (
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-destructive">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Amount exceeds your available balance (${balance.toFixed(2)}).</span>
              </div>
            )}
          </div>

          {/* Wallet Address */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label htmlFor="withdraw-address" className="text-xs text-muted-foreground">
                Wallet Address
              </label>
              <div className="flex items-center gap-2">
                {savedWallet && savedWallet.toLowerCase() !== walletAddress.trim().toLowerCase() && (
                  <button
                    type="button"
                    onClick={() => setWalletAddress(savedWallet)}
                    className="text-[11px] text-primary hover:underline font-medium"
                  >
                    Use saved address
                  </button>
                )}
                {hasAddressInput &&
                  (addressCheck.valid ? (
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                        <ShieldCheck className="w-3 h-3" />
                        {addressCheck.checksumVerified ? "EIP-55 Checksum Verified" : "Valid Address"}
                      </span>
                      {addressCheck.canChecksumFormat &&
                        addressCheck.normalized &&
                        walletAddress.trim() !== addressCheck.normalized && (
                          <button
                            type="button"
                            onClick={() => setWalletAddress(addressCheck.normalized || walletAddress)}
                            className="text-[10px] text-primary hover:underline font-medium"
                          >
                            Format Checksum
                          </button>
                        )}
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-destructive/15 border border-destructive/30 px-2.5 py-0.5 text-[10px] font-semibold text-destructive">
                      <AlertCircle className="w-3 h-3" />
                      Invalid Address
                    </span>
                  ))}
              </div>
            </div>

            <input
              id="withdraw-address"
              type="text"
              required
              placeholder="0x... (42-character BEP-20 address)"
              value={walletAddress}
              onChange={(e) => setWalletAddress(e.target.value)}
              onBlur={() => {
                const trimmed = walletAddress.trim();
                if (trimmed !== walletAddress) setWalletAddress(trimmed);
              }}
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              className={`w-full rounded-xl border bg-black/40 text-foreground font-mono px-4 py-3 text-sm placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 transition-colors ${
                hasAddressInput
                  ? addressCheck.valid
                    ? "border-emerald-500/60 focus:border-emerald-400 focus:ring-emerald-400"
                    : "border-destructive/70 focus:border-destructive focus:ring-destructive"
                  : "border-white/10 focus:border-primary focus:ring-primary"
              }`}
            />

            {hasAddressInput ? (
              addressCheck.valid ? (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{addressCheck.message}</span>
                </div>
              ) : (
                <div className="mt-1.5 flex items-start gap-1.5 text-xs text-destructive">
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <span>{addressCheck.message}</span>
                </div>
              )
            ) : (
              <div className="mt-1.5 text-[11px] text-muted-foreground">
                Automatically verifies wallet format and checksum for Binance Smart Chain (BEP-20).
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting || balance <= 0 || !validAmount || !addressCheck.valid}
            className="w-full rounded-xl px-4 py-3 font-semibold bg-primary text-primary-foreground glow-primary disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />} Request withdrawal
          </button>

          {msg && (
            <p className={`text-sm ${msg.ok ? "text-emerald-400" : "text-destructive"}`}>{msg.text}</p>
          )}
        </form>
      </GlassCard>

      <GlassCard className="mt-6">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold">Withdrawal history</h3>
          <button type="button" onClick={refresh} className="text-xs text-primary hover:underline">
            Refresh
          </button>
        </div>
        {items.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">No withdrawals yet.</p>
        ) : (
          <ul className="space-y-3 text-sm">
            {items.map((w) => {
              const failed = w.status === "rejected" || w.status === "failed" || w.status === "cancelled";
              const paid = w.status === "paid";
              const badgeCls = paid
                ? "bg-success/15 text-success"
                : failed
                ? "bg-destructive/15 text-destructive"
                : "bg-gold/15 text-gold";
              return (
                <li key={w.id} className="rounded-xl glass p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold">
                        ${Number(w.amount).toLocaleString(undefined, { minimumFractionDigits: 2 })} {w.currency}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Ref <span className="font-mono">{w.id.slice(0, 8)}</span> · Binance Smart Chain (BEP-20)
                      </p>
                    </div>
                    <span className={`text-[10px] uppercase tracking-widest px-2 py-1 rounded-full ${badgeCls}`}>
                      {w.status}
                    </span>
                  </div>
                  <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs">
                    <div className="flex justify-between gap-2">
                      <dt className="text-muted-foreground">Requested</dt>
                      <dd>{new Date(w.created_at).toLocaleString()}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-muted-foreground">{paid ? "Paid" : "Settled"}</dt>
                      <dd>{w.paid_at ? new Date(w.paid_at).toLocaleString() : "—"}</dd>
                    </div>
                    <div className="flex justify-between gap-2 sm:col-span-2">
                      <dt className="text-muted-foreground shrink-0">Wallet Address</dt>
                      <dd className="font-mono truncate">{w.destination}</dd>
                    </div>
                  </dl>
                  {w.admin_notes && (
                    <div
                      className={`mt-2 rounded-lg px-3 py-2 text-xs ${
                        failed ? "bg-destructive/10 text-destructive" : "bg-muted/40 text-muted-foreground"
                      }`}
                    >
                      <span className="font-semibold">{failed ? "Failure reason" : "Admin note"}:</span>{" "}
                      {w.admin_notes}
                    </div>
                  )}
                  {failed && !w.admin_notes && (
                    <p className="mt-2 text-xs text-destructive">
                      This payout did not go through. Contact support with reference{" "}
                      <span className="font-mono">{w.id.slice(0, 8)}</span> to investigate.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </GlassCard>
    </Section>
  );
}
