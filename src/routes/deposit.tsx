import { createFileRoute, redirect, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "react-qr-code";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { GlassCard, Section } from "@/components/ui-bits";
import { WelcomeBonusBanner } from "@/components/WelcomeBonusBanner";
import { supabase } from "@/integrations/supabase/client";
import { getMyDeposits, getMyWallet } from "@/lib/wallet.functions";
import { checkMyDepositStatus, getMyDepositAddress } from "@/lib/web3/deposit.functions";

export const Route = createFileRoute("/deposit")({
  component: DepositPage,
  head: () => ({ meta: [{ title: "Crypto Deposit — AuraTrade Ai" }] }),
  beforeLoad: async () => {
    if (typeof window === "undefined") return;
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw redirect({ to: "/login" });
  },
});

type DepositRow = {
  id: string;
  amount: number;
  currency: string;
  network: string | null;
  tx_hash: string | null;
  from_address?: string | null;
  provider_ref?: string | null;
  status: string;
  created_at: string;
  approved_at?: string | null;
  admin_notes: string | null;
};

function DepositPage() {
  const [userId, setUserId] = useState<string>("");
  const [depositAddress, setDepositAddress] = useState<string>("");
  const userIdRef = useRef<string>("");
  const depositAddressRef = useRef<string>("");
  const [balance, setBalance] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const [history, setHistory] = useState<DepositRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(true);

  const cacheAddress = useCallback((uid: string, addr: string) => {
    if (!uid || !addr) return;
    try {
      localStorage.setItem(`auratrade_deposit_addr_${uid}`, addr);
    } catch {
      // ignore storage errors
    }
  }, []);

  const syncBalanceAndHistory = useCallback(async () => {
    try {
      const [walletData, depositsData] = await Promise.all([
        getMyWallet().catch(() => null),
        getMyDeposits().catch(() => []),
      ]);
      if (walletData?.customer) {
        setBalance(Number(walletData.customer.balance ?? 0));
      }
      if (Array.isArray(depositsData)) {
        setHistory(depositsData as DepositRow[]);
      }
    } catch (err) {
      console.error("Failed to sync deposit history and balance", err);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const fetchAddress = useCallback(
    async (checkOnChain = false, explicitUid?: string) => {
      const resolvedUid = explicitUid || userIdRef.current;
      try {
        if (checkOnChain) {
          setRefreshing(true);
          setStatusMessage("");
        } else if (!depositAddressRef.current) {
          setLoading(true);
        }
        setError("");

        if (checkOnChain) {
          const res = await checkMyDepositStatus();
          if (res.address) {
            depositAddressRef.current = res.address;
            setDepositAddress(res.address);
            cacheAddress(resolvedUid, res.address);
          }
          setBalance(Number(res.balance ?? 0));
          if (Array.isArray(res.deposits)) {
            setHistory(res.deposits as DepositRow[]);
            setLoadingHistory(false);
          } else {
            await syncBalanceAndHistory();
          }

          if (res.credited > 0) {
            setStatusMessage(
              `+$${Number(res.credited).toFixed(2)} USDT deposit detected and credited to your balance!`,
            );
          } else {
            setStatusMessage(
              "On-chain status synced. Any confirmed USDT (BEP-20) transfer credits automatically.",
            );
          }
          setTimeout(() => setStatusMessage(""), 6000);
        } else {
          const res = await getMyDepositAddress();
          if (res.address) {
            depositAddressRef.current = res.address;
            setDepositAddress(res.address);
            cacheAddress(resolvedUid, res.address);
          }
          setBalance(Number(res.balance ?? 0));
          await syncBalanceAndHistory();
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Failed to load deposit address. Please try again.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [cacheAddress, syncBalanceAndHistory],
  );

  // Resolve current user ID & restore cached permanent address immediately
  useEffect(() => {
    let active = true;
    const init = async () => {
      let uid = "";
      try {
        const { data: sess } = await supabase.auth.getSession();
        uid = sess.session?.user?.id ?? "";
        if (!uid) {
          const { data: u } = await supabase.auth.getUser();
          uid = u.user?.id ?? "";
        }
      } catch {
        // ignore
      }
      if (!active) return;
      userIdRef.current = uid;
      setUserId(uid);
      if (uid) {
        try {
          const cached = localStorage.getItem(`auratrade_deposit_addr_${uid}`);
          if (cached) {
            depositAddressRef.current = cached;
            setDepositAddress(cached);
            setLoading(false);
          }
        } catch {
          // ignore
        }
      }
      void fetchAddress(false, uid);
    };
    void init();
    return () => {
      active = false;
    };
  }, [fetchAddress]);

  // Poll balance & history every 15 seconds + refresh immediately on Realtime deposit notification
  useEffect(() => {
    const interval = setInterval(() => {
      void syncBalanceAndHistory();
    }, 15_000);

    const onCredited = () => {
      void syncBalanceAndHistory();
    };
    window.addEventListener("auratrade:deposit-credited", onCredited);

    return () => {
      clearInterval(interval);
      window.removeEventListener("auratrade:deposit-credited", onCredited);
    };
  }, [syncBalanceAndHistory]);

  // Realtime Supabase subscription on deposits table for instant UI updates
  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel(`deposit-page-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "deposits",
          filter: `user_id=eq.${userId}`,
        },
        () => {
          void syncBalanceAndHistory();
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, syncBalanceAndHistory]);

  const handleCopy = async () => {
    if (!depositAddress) return;
    try {
      await navigator.clipboard.writeText(depositAddress);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = depositAddress;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Section className="!py-10 max-w-3xl">
      <Link
        to="/wallet"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-primary mb-5 transition"
      >
        <ArrowLeft className="w-4 h-4" /> Back to wallet
      </Link>

      {/* Header + Available Balance */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="text-xs uppercase tracking-[0.3em] text-emerald-400/90 font-semibold mb-1">
            Wallet
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold">Crypto Deposit</h1>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1">
            Send USDT (BEP-20) to your permanent account address below to fund your account automatically.
          </p>
        </div>

        <div className="rounded-2xl glass border border-border/60 px-5 py-3 font-mono flex flex-col items-start sm:items-end w-full sm:w-auto shrink-0">
          <span className="text-xs text-muted-foreground">Available Balance</span>
          <span className="text-xl font-bold text-emerald-400 tabular-nums">
            ${balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>
      </div>

      {userId && (
        <div className="mb-5">
          <WelcomeBonusBanner userId={userId} />
        </div>
      )}

      {error && (
        <div className="mb-5 rounded-2xl bg-destructive/10 border border-destructive/30 p-4 flex items-start gap-3 text-destructive">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <p className="text-sm">{error}</p>
        </div>
      )}

      {statusMessage && (
        <div className="mb-5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 p-4 flex items-center gap-3 text-emerald-300">
          <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400" />
          <p className="text-sm">{statusMessage}</p>
        </div>
      )}

      {/* Main Permanent BEP-20 Deposit Address Card */}
      <GlassCard glow className="relative overflow-hidden border-emerald-500/25 p-5 sm:p-8">
        <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2 pointer-events-none" />
        <div className="absolute bottom-0 left-0 w-64 h-64 bg-primary/10 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2 pointer-events-none" />

        <div className="relative z-10 flex flex-col items-center justify-center space-y-6">
          <div className="text-center space-y-2">
            <div className="flex items-center justify-center gap-2">
              <h2 className="text-xl font-semibold">USDT Deposit Address</h2>
              <button
                type="button"
                onClick={() => fetchAddress(true)}
                disabled={loading || refreshing}
                title="Check On-Chain Deposit Status"
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-muted-foreground hover:text-emerald-400 transition disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin text-emerald-400" : ""}`} />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="inline-block rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300 border border-emerald-500/30">
                Binance Smart Chain (BEP-20)
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-white/5 px-3 py-1 text-xs font-medium text-muted-foreground border border-white/10">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                Permanent Account Address
              </span>
            </div>
          </div>

          {loading && !depositAddress ? (
            <div className="h-52 w-52 bg-white/5 rounded-2xl border border-white/10 flex items-center justify-center flex-col gap-3">
              <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
              <span className="text-xs text-muted-foreground">Loading Permanent Address…</span>
            </div>
          ) : depositAddress ? (
            <>
              <div className="bg-white p-4 rounded-2xl shadow-xl shadow-emerald-950/30 ring-4 ring-white/10 transition-transform hover:scale-[1.02] duration-300">
                <QRCode value={depositAddress} size={200} level="H" className="rounded-lg" />
              </div>

              <div className="w-full space-y-2.5 min-w-0">
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    Your Dedicated Permanent Address
                  </span>
                  <span className="text-[11px] text-emerald-400/90 font-medium">
                    Fixed to your account
                  </span>
                </div>

                <div
                  onClick={handleCopy}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void handleCopy();
                    }
                  }}
                  className="group relative flex flex-col sm:flex-row items-center justify-between w-full bg-black/40 border border-white/10 rounded-xl p-3.5 sm:p-4 cursor-pointer hover:border-emerald-500/50 hover:bg-black/60 transition gap-3 sm:gap-4 min-w-0"
                >
                  <span className="font-mono text-xs sm:text-sm text-foreground break-all text-center sm:text-left w-full leading-relaxed select-all">
                    {depositAddress}
                  </span>
                  <div
                    className={`shrink-0 px-3 py-2 rounded-lg transition flex items-center gap-1.5 text-xs font-semibold ${
                      copied
                        ? "bg-emerald-500/20 text-emerald-400"
                        : "bg-white/5 text-muted-foreground group-hover:bg-emerald-500/20 group-hover:text-emerald-400"
                    }`}
                  >
                    {copied ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Copy</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="w-full flex flex-col sm:flex-row items-center justify-between gap-3 rounded-xl bg-emerald-950/30 border border-emerald-500/25 p-4 text-xs sm:text-sm text-emerald-100/90">
                <div className="text-center sm:text-left">
                  <p>
                    Send only <strong className="text-emerald-400">USDT</strong> via{" "}
                    <strong className="text-emerald-400">BNB Smart Chain (BEP-20)</strong> to this address.
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Deposits credit automatically after on-chain confirmation and notify you immediately.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => fetchAddress(true)}
                  disabled={refreshing}
                  className="shrink-0 inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 font-semibold text-xs transition disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
                  {refreshing ? "Checking…" : "Check Deposit Status"}
                </button>
              </div>
            </>
          ) : !error ? (
            <div className="text-muted-foreground text-sm py-8">No deposit address available.</div>
          ) : null}
        </div>
      </GlassCard>

      {/* Deposit History */}
      <div className="mt-8">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-xl font-bold">Deposit History</h2>
          <span className="text-xs text-muted-foreground">{history.length} records</span>
        </div>

        <GlassCard className="!p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-xs text-muted-foreground uppercase bg-white/5 border-b border-border/50">
                <tr>
                  <th className="px-4 py-3 font-medium">Date</th>
                  <th className="px-4 py-3 font-medium">Amount</th>
                  <th className="px-4 py-3 font-medium">Network</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Reference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30">
                {loadingHistory ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-primary" />
                      Loading history…
                    </td>
                  </tr>
                ) : history.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground text-sm">
                      No deposits yet. Send USDT (BEP-20) to your address above to get started.
                    </td>
                  </tr>
                ) : (
                  history.map((dep) => {
                    const isRealBscTx = Boolean(dep.provider_ref && /^0x[a-fA-F0-9]{64}$/.test(dep.provider_ref));
                    const displayRef = dep.provider_ref || dep.tx_hash;
                    return (
                      <tr key={dep.id} className="hover:bg-white/5 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">
                          {new Date(dep.created_at).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 font-mono text-emerald-400 font-semibold whitespace-nowrap">
                          +${Number(dep.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}{" "}
                          {dep.currency || "USDT"}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">
                          {dep.network || "BEP20"}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider border ${
                              dep.status === "approved"
                                ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                                : dep.status === "pending"
                                  ? "bg-gold/15 text-gold border-gold/30"
                                  : "bg-destructive/15 text-destructive border-destructive/30"
                            }`}
                          >
                            {dep.status === "approved" ? "Credited" : dep.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-xs font-mono text-muted-foreground whitespace-nowrap">
                          {displayRef ? (
                            isRealBscTx ? (
                              <a
                                href={`https://bscscan.com/tx/${displayRef}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-primary hover:underline"
                                title={displayRef}
                              >
                                {displayRef.slice(0, 8)}…{displayRef.slice(-6)}
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : (
                              <span title={displayRef}>
                                {displayRef.slice(0, 10)}…{displayRef.slice(-6)}
                              </span>
                            )
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </div>
    </Section>
  );
}
