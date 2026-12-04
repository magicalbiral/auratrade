import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState, useCallback } from "react";
import {
  Loader2,
  Check,
  X,
  Play,
  Plus,
  Filter,
  RefreshCw,
  Copy,
  AlertTriangle,
  Wallet,
  Zap,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { GlassCard, Section } from "@/components/ui-bits";
import { supabase } from "@/integrations/supabase/client";
import { AdminNotificationBell } from "@/components/admin/AdminNotificationBell";
import { approveDepositAdmin, rejectDepositAdmin } from "@/lib/wallet.functions";
import {
  adminFlushAddress,
  adminScanAllDeposits,
  getAdminCryptoOverview,
} from "@/lib/web3/deposit.functions";

export const Route = createFileRoute("/admin/operations")({
  component: Ops,
  head: () => ({ meta: [{ title: "Operations — Admin" }, { name: "robots", content: "noindex" }] }),
});

type Tab = "deposits" | "withdrawals" | "investments";

type HotWalletInfo = {
  address: string;
  hotWalletAddress: string;
  factoryAddress: string;
  balance: number;
  configured: boolean;
  error?: string;
};

type SmartWalletRow = {
  address: string;
  user_id: string;
  email: string | null;
  unswept_credited_wei: string;
  created_at: string;
};

function Ops() {
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>("deposits");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [rows, setRows] = useState<any[]>([]);
  const [customerMap, setCustomerMap] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState<string | null>(null);

  // Crypto auto-deposit state (Fexova smart contract wallets + hot wallet gas monitor)
  const [hotWallet, setHotWallet] = useState<HotWalletInfo | null>(null);
  const [smartWallets, setSmartWallets] = useState<SmartWalletRow[]>([]);
  const [loadingCrypto, setLoadingCrypto] = useState(false);
  const [scanningAll, setScanningAll] = useState(false);
  const [sweepingAddr, setSweepingAddr] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);

  // Withdrawal Modal State
  const [isWithdrawModalOpen, setIsWithdrawModalOpen] = useState(false);
  const [selectedWithdrawRow, setSelectedWithdrawRow] = useState<any>(null);
  const [modalTxHash, setModalTxHash] = useState("");
  const [modalAdminNotes, setModalAdminNotes] = useState("");

  useEffect(() => {
    (async () => {
      const { data: sess } = await supabase.auth.getSession();
      if (!sess.session) return navigate({ to: "/admin/login" });
      const { data: role } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", sess.session.user.id)
        .eq("role", "admin")
        .maybeSingle();
      if (!role) return navigate({ to: "/dashboard" });
      setReady(true);
    })();
  }, [navigate]);

  const load = useCallback(async () => {
    const { data } = await supabase
      .from(tab)
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    setRows(data ?? []);
    if (data && data.length > 0) {
      const cIds = Array.from(new Set(data.map((d) => d.user_id)));
      const { data: profs } = await supabase
        .from("profiles")
        .select("id, full_name, email")
        .in("id", cIds);
      if (profs) {
        const pmap: Record<string, any> = {};
        for (const p of profs) pmap[p.id] = p;
        setCustomerMap(pmap);
      }
    }
  }, [tab]);

  const loadCrypto = useCallback(async () => {
    setLoadingCrypto(true);
    try {
      const res = await getAdminCryptoOverview();
      setHotWallet(res.hotWallet);
      setSmartWallets(res.smartWallets as SmartWalletRow[]);
    } catch (err) {
      console.error("Failed to load crypto deposit overview:", err);
    } finally {
      setLoadingCrypto(false);
    }
  }, []);

  useEffect(() => {
    if (ready) {
      void load();
      if (tab === "deposits") void loadCrypto();
    }
    setStatusFilter("all");
  }, [ready, load, loadCrypto, tab]);

  const update = async (id: string, patch: Record<string, unknown>) => {
    setBusy(id);
    const { error } = await (supabase.from(tab) as any).update(patch).eq("id", id);
    if (error) toast.error(error.message);
    await load();
    setBusy(null);
  };

  const handleApproveDeposit = async (id: string) => {
    setBusy(id);
    try {
      await approveDepositAdmin({ data: { deposit_id: id } });
      toast.success("Deposit approved & user notified.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to approve deposit");
    }
    await load();
    setBusy(null);
  };

  const handleRejectDeposit = async (id: string) => {
    const reason = prompt("Reason?");
    if (reason === null) return;
    setBusy(id);
    try {
      await rejectDepositAdmin({ data: { deposit_id: id, reason } });
      toast.success("Deposit rejected & user notified.");
    } catch (err: any) {
      toast.error(err?.message || "Failed to reject deposit");
    }
    await load();
    setBusy(null);
  };

  const handleScanAll = async () => {
    setScanningAll(true);
    try {
      const res = await adminScanAllDeposits();
      toast.success(
        `Scanned ${res.checked} wallet(s). Credited: $${Number(res.creditedTotal).toFixed(2)} USDT · Swept: ${res.sweptCount}`,
      );
      await Promise.all([load(), loadCrypto()]);
    } catch (err: any) {
      toast.error(err?.message || "Scan failed");
    } finally {
      setScanningAll(false);
    }
  };

  const handleSweepWallet = async (address: string) => {
    setSweepingAddr(address);
    try {
      const res = await adminFlushAddress({
        data: {
          forwarderAddress: address,
          tokenAddress: "0x55d398326f99059fF775485246999027B3197955",
        },
      });
      toast.success(`Swept USDT from ${address.slice(0, 10)}…`, {
        description: res.txHash ? `TX: ${res.txHash.slice(0, 18)}…` : undefined,
      });
      await loadCrypto();
    } catch (err: any) {
      toast.error(err?.message || "Failed to sweep wallet");
    } finally {
      setSweepingAddr(null);
    }
  };

  const copyText = async (val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedAddr(val);
      setTimeout(() => setCopiedAddr((curr) => (curr === val ? null : curr)), 1500);
    } catch {
      // ignore
    }
  };

  const creditEarning = async (inv: any) => {
    const amt = prompt(`Credit earning for ${inv.plan_name} (USDT):`);
    if (!amt) return;
    const note = prompt("Note (optional):") ?? "";
    const { error } = await supabase.from("investment_earnings").insert({
      investment_id: inv.id,
      user_id: inv.user_id,
      amount: Number(amt),
      note,
    });
    if (error) toast.error(error.message);
    else toast.success("Earning credited.");
  };

  const confirmWithdrawal = async () => {
    if (!selectedWithdrawRow) return;
    setBusy(selectedWithdrawRow.id);
    setIsWithdrawModalOpen(false);
    const { error } = await (supabase.from("withdrawals") as any)
      .update({
        status: "paid",
        tx_hash: modalTxHash,
        admin_notes: modalAdminNotes,
      })
      .eq("id", selectedWithdrawRow.id);
    if (error) toast.error(error.message);
    else toast.success("Withdrawal marked as paid.");
    await load();
    setBusy(null);
  };

  if (!ready)
    return (
      <div className="flex justify-center py-32">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );

  const filteredRows = rows.filter((r) => statusFilter === "all" || r.status === statusFilter);

  const getStatusColor = (status: string) => {
    switch (status) {
      case "pending":
        return "bg-gold/20 text-gold";
      case "approved":
      case "paid":
      case "active":
      case "completed":
        return "bg-success/20 text-success";
      case "rejected":
        return "bg-destructive/20 text-destructive";
      default:
        return "bg-muted text-muted-foreground";
    }
  };

  return (
    <Section className="!py-10">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Operations</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Automated BEP-20 USDT Deposits, Smart Contract Wallets, Withdrawals & Investments
          </p>
        </div>
        <div className="flex items-center gap-2">
          <AdminNotificationBell
            onNewNotification={() => {
              void load();
              if (tab === "deposits") void loadCrypto();
            }}
          />
          <Link to="/admin" className="px-3 py-2 rounded-xl glass text-xs text-primary hover:border-primary/40">
            ← Admin overview
          </Link>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
        <div className="flex gap-2">
          {(["deposits", "withdrawals", "investments"] as Tab[]).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-4 py-2 rounded-xl text-sm font-medium transition capitalize ${
                tab === t
                  ? "bg-primary text-primary-foreground shadow-[0_0_15px_rgba(var(--primary),0.5)]"
                  : "glass hover:bg-white/5"
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <Filter className="w-4 h-4 text-muted-foreground" />
          <select
            className="glass rounded-xl px-3 py-2 text-sm outline-none appearance-none cursor-pointer hover:bg-white/5 transition"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Statuses</option>
            <option value="pending">Pending</option>
            {tab === "deposits" && (
              <>
                <option value="approved">Approved / Credited</option>
                <option value="rejected">Rejected</option>
              </>
            )}
            {tab === "withdrawals" && (
              <>
                <option value="paid">Paid</option>
                <option value="rejected">Rejected</option>
              </>
            )}
            {tab === "investments" && (
              <>
                <option value="active">Active</option>
                <option value="completed">Completed</option>
              </>
            )}
          </select>
        </div>
      </div>

      {/* Fexova-style BSC Auto-Deposit Infrastructure & Smart Wallets Panel */}
      {tab === "deposits" && (
        <div className="space-y-4 mb-6">
          {/* Low Gas Warning Banner */}
          {hotWallet && hotWallet.configured && hotWallet.balance < 0.0003 && (
            <div className="rounded-2xl bg-destructive/15 border-2 border-destructive/60 p-4 text-destructive-foreground">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-destructive shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <h3 className="text-sm font-bold uppercase tracking-wider text-destructive">
                    Low Gas Warning — Auto-Sweep Needs BNB
                  </h3>
                  <p className="text-xs text-muted-foreground mt-1">
                    Admin gas wallet currently holds{" "}
                    <strong className="text-foreground">{hotWallet.balance.toFixed(6)} BNB</strong>.
                    Top up BNB on BSC so incoming USDT deposits continue auto-sweeping smoothly to your treasury.
                  </p>
                  <div className="mt-2 flex items-center justify-between gap-2 bg-black/40 rounded-lg px-3 py-2 font-mono text-xs break-all">
                    <span>{hotWallet.address}</span>
                    <button
                      type="button"
                      onClick={() => copyText(hotWallet.address)}
                      className="shrink-0 px-2.5 py-1 rounded bg-destructive text-destructive-foreground text-[11px] font-semibold"
                    >
                      {copiedAddr === hotWallet.address ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Hot Wallet + Contract Status Card */}
          <GlassCard className="p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
                  <Zap className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold">BEP-20 Auto-Deposit Engine (BSC Mainnet)</h2>
                  <p className="text-[11px] text-muted-foreground">
                    Per-user permanent deposit wallets · Auto-credit · Auto-sweep to Hot Wallet
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleScanAll}
                  disabled={scanningAll}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanningAll ? "animate-spin" : ""}`} />
                  {scanningAll ? "Scanning BSC…" : "Scan All Deposits Now"}
                </button>
                <button
                  type="button"
                  onClick={() => void loadCrypto()}
                  disabled={loadingCrypto}
                  className="p-2 rounded-xl glass hover:border-primary/40 text-xs"
                  title="Refresh crypto status"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingCrypto ? "animate-spin" : ""}`} />
                </button>
              </div>
            </div>

            <div className="grid sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-xl glass p-3">
                <p className="text-[10px] uppercase tracking-widest text-muted-foreground">
                  Hot / Gas Wallet
                </p>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <span className="font-mono text-[11px] truncate">
                    {hotWallet?.hotWalletAddress || "—"}
                  </span>
                  {hotWallet?.hotWalletAddress && (
                    <button
                      type="button"
                      onClick={() => copyText(hotWallet.hotWalletAddress)}
                      className="text-muted-foreground hover:text-primary shrink-0"
                    >
                      {copiedAddr === hotWallet.hotWalletAddress ? (
                        <Check className="w-3.5 h-3.5 text-success" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-emerald-400 font-mono mt-1">
                  Gas Balance: {hotWallet ? `${hotWallet.balance.toFixed(6)} BNB` : "Loading…"}
                </p>
              </div>

              <div className="rounded-xl glass p-3">
                <p className="text-[10px] uppercase tracking-widest text-muted-foreground">
                  ForwarderFactory Contract
                </p>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <span className="font-mono text-[11px] truncate">
                    {hotWallet?.factoryAddress || "—"}
                  </span>
                  {hotWallet?.factoryAddress && (
                    <a
                      href={`https://bscscan.com/address/${hotWallet.factoryAddress}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline shrink-0"
                      title="View on BscScan"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">BNB Smart Chain (Chain 56)</p>
              </div>

              <div className="rounded-xl glass p-3">
                <p className="text-[10px] uppercase tracking-widest text-muted-foreground">
                  Active User Deposit Wallets
                </p>
                <p className="text-xl font-bold mt-1">{smartWallets.length}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Auto-polled every 20s + on demand
                </p>
              </div>
            </div>

            {/* Smart Contract / User Deposit Wallets List */}
            <div className="mt-4 pt-4 border-t border-border/40">
              <div className="flex items-center justify-between mb-3">
                <span className="text-xs font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-primary" /> User Deposit Wallets
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {smartWallets.length} active
                </span>
              </div>

              {smartWallets.length === 0 ? (
                <p className="text-xs text-muted-foreground py-3">
                  No users have generated a BEP-20 deposit address yet.
                </p>
              ) : (
                <div className="grid md:grid-cols-2 gap-2.5 max-h-64 overflow-y-auto pr-1">
                  {smartWallets.map((w) => (
                    <div
                      key={w.address}
                      className="rounded-xl border border-border/50 bg-black/20 p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold truncate">
                          {w.email || `User ${w.user_id.slice(0, 8)}`}
                        </p>
                        <p className="text-[11px] font-mono text-muted-foreground break-all mt-0.5">
                          {w.address}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleSweepWallet(w.address)}
                        disabled={sweepingAddr === w.address}
                        className="shrink-0 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        {sweepingAddr === w.address && (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        )}
                        Sweep USDT
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </GlassCard>
        </div>
      )}

      <GlassCard>
        {filteredRows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-12 text-center flex flex-col items-center">
            <span className="text-4xl mb-3 opacity-20">📭</span>
            No {tab} found for this filter.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground uppercase tracking-widest border-b border-border/40">
                <tr className="text-left">
                  <th className="py-3 pl-4 font-semibold">Created</th>
                  <th className="font-semibold">User</th>
                  <th className="font-semibold">Amount</th>
                  <th className="font-semibold">Detail</th>
                  <th className="font-semibold">Status</th>
                  <th className="font-semibold pr-4">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/20">
                {filteredRows.map((r) => (
                  <tr key={r.id} className="align-middle hover:bg-white/5 transition-colors">
                    <td className="py-4 pl-4 text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(r.created_at).toLocaleDateString()}
                      <br />
                      <span className="text-[10px] opacity-70">
                        {new Date(r.created_at).toLocaleTimeString()}
                      </span>
                    </td>
                    <td className="text-xs pr-4 py-2">
                      <div className="flex flex-col gap-0.5 min-w-[120px]">
                        <span
                          className="font-semibold text-foreground truncate max-w-[180px]"
                          title={customerMap[r.user_id]?.email}
                        >
                          {customerMap[r.user_id]?.email || "Unknown Email"}
                        </span>
                        <code
                          className="text-[9px] text-muted-foreground bg-muted/30 px-1.5 py-0.5 mt-1 rounded border border-white/10 break-all max-w-[180px]"
                          title="User ID"
                        >
                          {r.user_id}
                        </code>
                      </div>
                    </td>
                    <td className="font-bold text-foreground pr-4">
                      ${Number(r.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                    </td>
                    <td className="text-xs pr-4 py-2">
                      {tab === "deposits" && (
                        <div className="flex flex-col gap-1">
                          <span className="font-medium text-foreground">
                            {r.network || "BEP20"} · {r.method === "crypto_auto_bep20" ? "Auto-Deposit" : r.method}
                          </span>
                          <div className="flex flex-col gap-0.5 mt-0.5">
                            <span className="text-[10px] uppercase text-muted-foreground tracking-wider font-semibold">
                              Deposit Address:
                            </span>
                            <code className="text-[10px] bg-black/20 text-primary px-1.5 py-0.5 rounded border border-primary/20 break-all max-w-[220px]">
                              {r.from_address || "N/A"}
                            </code>
                          </div>
                          {r.tx_hash && (
                            <div className="flex flex-col gap-0.5">
                              <span className="text-[10px] uppercase text-muted-foreground tracking-wider font-semibold">
                                Reference:
                              </span>
                              <code className="text-[10px] bg-black/20 text-muted-foreground px-1.5 py-0.5 rounded border border-white/5 break-all max-w-[220px]">
                                {r.tx_hash}
                              </code>
                            </div>
                          )}
                          {r.provider_ref && /^0x[a-fA-F0-9]{64}$/.test(r.provider_ref) && (
                            <a
                              href={`https://bscscan.com/tx/${r.provider_ref}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[10px] text-emerald-400 hover:underline mt-0.5"
                            >
                              Sweep TX on BscScan <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      )}
                      {tab === "withdrawals" && (
                        <div className="flex flex-col gap-1">
                          <span className="font-medium text-foreground">
                            {r.destination_type === "wallet_address" ? "USDT (BEP-20)" : r.destination_type}
                          </span>
                          <code className="text-[10px] bg-black/20 text-muted-foreground px-1.5 py-0.5 rounded border border-white/5 break-all max-w-[200px]">
                            {r.destination}
                          </code>
                          {(r.status === "paid" || r.status === "approved") &&
                            (r.tx_hash || r.admin_notes) && (
                              <div className="mt-2 flex flex-col gap-1 pt-2 border-t border-white/10">
                                {r.tx_hash && (
                                  <div className="flex flex-col gap-0.5">
                                    <span className="text-[10px] uppercase text-muted-foreground tracking-wider font-semibold">
                                      Tx Hash:
                                    </span>
                                    <code className="text-[10px] bg-black/20 text-success px-1.5 py-0.5 rounded border border-success/20 break-all max-w-[200px]">
                                      {r.tx_hash}
                                    </code>
                                  </div>
                                )}
                                {r.admin_notes && (
                                  <div className="flex flex-col gap-0.5">
                                    <span className="text-[10px] uppercase text-muted-foreground tracking-wider font-semibold">
                                      Note:
                                    </span>
                                    <span className="text-[10px] text-muted-foreground">
                                      {r.admin_notes}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                        </div>
                      )}
                      {tab === "investments" && (
                        <div className="flex flex-col gap-1">
                          <span className="font-medium text-foreground">{r.service}</span>
                          <span className="text-muted-foreground">{r.plan_name}</span>
                          {r.external_ref && (
                            <span className="text-[10px] opacity-50 mt-1">
                              Ref: {r.external_ref}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="pr-4">
                      <span
                        className={`text-[10px] uppercase tracking-wider font-bold px-2.5 py-1 rounded-full ${getStatusColor(r.status)}`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="pr-4">
                      <div className="flex flex-wrap gap-2 items-center justify-end md:justify-start">
                        {tab === "deposits" && r.status === "pending" && (
                          <>
                            <button
                              disabled={busy === r.id}
                              onClick={() => handleApproveDeposit(r.id)}
                              className="px-3 py-1.5 rounded-lg bg-success/20 hover:bg-success/30 text-success text-xs font-semibold transition inline-flex items-center gap-1.5"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Approve
                            </button>
                            <button
                              disabled={busy === r.id}
                              onClick={() => handleRejectDeposit(r.id)}
                              className="px-3 py-1.5 rounded-lg bg-destructive/20 hover:bg-destructive/30 text-destructive text-xs font-semibold transition inline-flex items-center gap-1.5"
                            >
                              <X className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </>
                        )}
                        {tab === "withdrawals" && r.status === "pending" && (
                          <>
                            <button
                              disabled={busy === r.id}
                              onClick={() => {
                                setSelectedWithdrawRow(r);
                                setModalTxHash("");
                                setModalAdminNotes("");
                                setIsWithdrawModalOpen(true);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-success/20 hover:bg-success/30 text-success text-xs font-semibold transition inline-flex items-center gap-1.5"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Mark Paid
                            </button>
                            <button
                              disabled={busy === r.id}
                              onClick={() =>
                                update(r.id, {
                                  status: "rejected",
                                  admin_notes: prompt("Reason?") ?? "",
                                })
                              }
                              className="px-3 py-1.5 rounded-lg bg-destructive/20 hover:bg-destructive/30 text-destructive text-xs font-semibold transition inline-flex items-center gap-1.5"
                            >
                              <X className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </>
                        )}
                        {tab === "investments" && (
                          <>
                            {r.status === "pending" && (
                              <button
                                disabled={busy === r.id}
                                onClick={() =>
                                  update(r.id, {
                                    status: "active",
                                    external_provider: prompt("External provider:") ?? "",
                                    external_ref: prompt("External ref:") ?? "",
                                  })
                                }
                                className="px-3 py-1.5 rounded-lg bg-success/20 hover:bg-success/30 text-success text-xs font-semibold transition inline-flex items-center gap-1.5"
                              >
                                <Play className="w-3.5 h-3.5" />
                                Activate
                              </button>
                            )}
                            {r.status === "active" && (
                              <>
                                <button
                                  onClick={() => creditEarning(r)}
                                  className="px-3 py-1.5 rounded-lg bg-gold/20 hover:bg-gold/30 text-gold text-xs font-semibold transition inline-flex items-center gap-1.5"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                  Credit Earning
                                </button>
                                <button
                                  disabled={busy === r.id}
                                  onClick={() => update(r.id, { status: "completed" })}
                                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-foreground text-xs font-semibold transition"
                                >
                                  Complete
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>

      {isWithdrawModalOpen && selectedWithdrawRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
          <div className="w-full max-w-md bg-card border border-border/50 rounded-2xl shadow-2xl p-6">
            <h3 className="text-xl font-bold mb-4">Approve Withdrawal</h3>

            <div className="bg-white/5 rounded-xl p-4 mb-5 space-y-3">
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wider font-semibold mb-1">
                  User Info
                </p>
                <p className="font-medium text-sm">
                  {customerMap[selectedWithdrawRow.user_id]?.email || "Unknown Email"}
                </p>
                <p className="text-[10px] text-muted-foreground truncate">
                  {selectedWithdrawRow.user_id}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wider font-semibold mb-1">
                  Amount
                </p>
                <p className="font-bold text-lg text-gold">
                  ${Number(selectedWithdrawRow.amount).toLocaleString()}{" "}
                  {selectedWithdrawRow.currency || "USDT"}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground uppercase tracking-wider font-semibold mb-1">
                  Destination ({selectedWithdrawRow.destination_type === "wallet_address" ? "USDT (BEP-20)" : selectedWithdrawRow.destination_type})
                </p>
                <code className="text-[10px] bg-black/20 text-primary px-2 py-1 rounded border border-primary/20 break-all w-full block">
                  {selectedWithdrawRow.destination}
                </code>
              </div>
            </div>

            <div className="space-y-4 mb-6">
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                  Transaction Hash / Number
                </label>
                <input
                  type="text"
                  value={modalTxHash}
                  onChange={(e) => setModalTxHash(e.target.value)}
                  placeholder="e.g. 0x123..."
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-primary/50 transition-colors"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                  Admin Note
                </label>
                <input
                  type="text"
                  value={modalAdminNotes}
                  onChange={(e) => setModalAdminNotes(e.target.value)}
                  placeholder="Internal note for this payout..."
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-sm outline-none focus:border-primary/50 transition-colors"
                />
              </div>
            </div>

            <div className="flex items-center gap-3 justify-end">
              <button
                onClick={() => setIsWithdrawModalOpen(false)}
                className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-white/5 transition"
              >
                Cancel
              </button>
              <button
                onClick={confirmWithdrawal}
                disabled={busy === selectedWithdrawRow.id}
                className="px-4 py-2 rounded-xl text-sm font-bold bg-success text-success-foreground hover:bg-success/90 transition flex items-center gap-2 disabled:opacity-50"
              >
                {busy === selectedWithdrawRow.id ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                Confirm Payment
              </button>
            </div>
          </div>
        </div>
      )}
    </Section>
  );
}
