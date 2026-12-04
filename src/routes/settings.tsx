import { createFileRoute, redirect, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ArrowLeft, Loader2, User, Phone, Globe, Wallet, CheckCircle2, ShieldCheck, Camera, AlertCircle } from "lucide-react";
import { GlassCard, Section } from "@/components/ui-bits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { getMyProfile, updateMyProfile, getMyDeposits } from "@/lib/wallet.functions";
import { validateBep20Address } from "@/lib/web3/address-validator";

export const Route = createFileRoute("/settings")({
  component: SettingsPage,
  head: () => ({ meta: [{ title: "Account Settings — AuraTrade Ai" }] }),
  beforeLoad: async () => {
    if (typeof window === 'undefined') return;
    const { data } = await supabase.auth.getSession();
    if (!data.session) throw redirect({ to: "/login" });
  },
});

type Profile = {
  full_name: string | null;
  email: string | null;
  phone: string | null;
  country: string | null;
  binance_wallet_address: string | null;
  preferred_coin: string | null;
  account_type: string | null;
  status: string | null;
  avatar_url: string | null;
};

type Deposit = {
  id: string;
  amount: number;
  currency: string;
  network: string;
  tx_hash: string | null;
  status: string;
  created_at: string;
  admin_notes: string | null;
};

function SettingsPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [p, setP] = useState<Profile | null>(null);
  const [form, setForm] = useState({
    full_name: "",
    phone: "",
    country: "",
    binance_wallet_address: "",
    avatar_url: "",
  });
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [deposits, setDeposits] = useState<Deposit[]>([]);

  const load = async () => {
    setLoading(true);
    try {
      const data = (await getMyProfile()) as Profile | null;
      setP(data);
      if (data) {
        setForm({
          full_name: data.full_name ?? "",
          phone: data.phone ?? "",
          country: data.country ?? "",
          binance_wallet_address: data.binance_wallet_address ?? "",
          avatar_url: data.avatar_url ?? "",
        });
      }
    } finally { setLoading(false); }
  };

  const loadDeposits = async () => {
    try {
      const data = await getMyDeposits();
      setDeposits((data as Deposit[]) ?? []);
    } catch { /* ignore */ }
  };

  useEffect(() => { load(); loadDeposits(); }, []);

  const uploadAvatar = async (e: React.ChangeEvent<HTMLInputElement>) => {
    try {
      setUploadingAvatar(true);
      if (!e.target.files || e.target.files.length === 0) return;
      const file = e.target.files[0];
      const fileExt = file.name.split('.').pop();
      const fileName = `${Math.random().toString(36).substring(2)}.${fileExt}`;
      
      const { error: uploadError } = await supabase.storage.from('avatars').upload(fileName, file);
      if (uploadError) throw uploadError;
      
      const { data } = supabase.storage.from('avatars').getPublicUrl(fileName);
      setForm(f => ({ ...f, avatar_url: data.publicUrl }));
      setMsg({ ok: true, text: "Avatar uploaded. Click 'Save changes' to apply." });
    } catch (err) {
      setMsg({ ok: false, text: "Error uploading avatar." });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true); setMsg(null);
    try {
      const trimmedWallet = form.binance_wallet_address.trim();
      let normalizedWallet = "";
      if (trimmedWallet) {
        const check = validateBep20Address(trimmedWallet);
        if (!check.valid) throw new Error(check.message || "Invalid BEP-20 wallet address.");
        normalizedWallet = check.normalized || trimmedWallet;
      }
      await updateMyProfile({
        data: {
          full_name: form.full_name,
          phone: form.phone,
          country: form.country,
          binance_wallet_address: normalizedWallet,
          preferred_coin: "USDT",
          avatar_url: form.avatar_url,
        },
      });
      setMsg({ ok: true, text: "Profile updated successfully." });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed to save" });
    } finally { setSaving(false); }
  };

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <Section className="!py-10 max-w-4xl">
      <Link to="/dashboard" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-primary mb-4">
        <ArrowLeft className="w-4 h-4" /> Back to dashboard
      </Link>

      <div className="flex items-center gap-3 mb-6">
        <div className="w-11 h-11 rounded-xl bg-[image:var(--gradient-primary)] text-primary-foreground flex items-center justify-center shadow-[var(--shadow-glow)]">
          <ShieldCheck className="w-5 h-5" />
        </div>
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Account Settings</h1>
          <p className="text-sm text-muted-foreground">Manage your profile and payout details.</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-6 mb-6">
        <GlassCard className="flex-1 flex items-center gap-4">
          <div className="relative group shrink-0">
            <div className="w-20 h-20 rounded-2xl bg-primary/10 overflow-hidden flex items-center justify-center border border-border">
              {form.avatar_url ? (
                <img src={form.avatar_url} alt="Avatar" width={128} height={128} className="w-full h-full object-cover" />
              ) : (
                <User className="w-8 h-8 text-muted-foreground" />
              )}
            </div>
            <label className="absolute inset-0 bg-background/80 opacity-0 group-hover:opacity-100 transition flex items-center justify-center cursor-pointer rounded-2xl backdrop-blur-sm">
              {uploadingAvatar ? <Loader2 className="w-5 h-5 animate-spin" /> : <Camera className="w-5 h-5" />}
              <input type="file" accept="image/*" className="hidden" onChange={uploadAvatar} disabled={uploadingAvatar} />
            </label>
          </div>
          <div>
            <h3 className="font-bold text-lg">{form.full_name || "Your Profile"}</h3>
            <p className="text-sm text-muted-foreground">Click the image to upload a new avatar.</p>
          </div>
        </GlassCard>
      </div>

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <GlassCard>
          <p className="text-xs uppercase tracking-widest text-muted-foreground">Email</p>
          <p className="text-sm font-mono mt-1 truncate">{p?.email ?? "—"}</p>
        </GlassCard>
        <GlassCard>
          <p className="text-xs uppercase tracking-widest text-muted-foreground">Account Type</p>
          <p className="text-sm font-bold mt-1 capitalize">{p?.account_type ?? "demo"}</p>
        </GlassCard>
        <GlassCard>
          <p className="text-xs uppercase tracking-widest text-muted-foreground">Status</p>
          <p className="text-sm font-bold mt-1 capitalize text-success inline-flex items-center gap-1">
            <CheckCircle2 className="w-4 h-4" /> {p?.status ?? "active"}
          </p>
        </GlassCard>
      </div>

      <GlassCard>
        <form onSubmit={submit} className="space-y-5">
          <div>
            <h3 className="text-sm font-bold mb-3 inline-flex items-center gap-2">
              <User className="w-4 h-4 text-primary" /> Personal Information
            </h3>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="full_name">Full name</Label>
                <Input id="full_name" maxLength={120} value={form.full_name}
                  onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
                  placeholder="Jane Doe" className="mt-1.5" />
              </div>
              <div>
                <Label htmlFor="phone" className="inline-flex items-center gap-1"><Phone className="w-3 h-3" /> Phone</Label>
                <Input id="phone" maxLength={32} value={form.phone}
                  onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="+1 555 123 4567" className="mt-1.5" />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="country" className="inline-flex items-center gap-1"><Globe className="w-3 h-3" /> Country</Label>
                <Input id="country" maxLength={80} value={form.country}
                  onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}
                  placeholder="United States" className="mt-1.5" />
              </div>
            </div>
          </div>

          <div className="border-t border-border/40 pt-5">
            <h3 className="text-sm font-bold mb-1 inline-flex items-center gap-2">
              <Wallet className="w-4 h-4 text-primary" /> Withdrawal Wallet (BEP-20)
            </h3>
            <p className="text-xs text-muted-foreground mb-3">
              Default USDT (Binance Smart Chain BEP-20) wallet address used to pre-fill withdrawals. Make sure it&apos;s correct — blockchain transfers cannot be reversed.
            </p>
            <div className="space-y-3">
              <div>
                <Label className="text-xs text-muted-foreground">Network</Label>
                <div className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-sm font-medium">
                  USDT · Binance Smart Chain (BEP-20)
                </div>
              </div>
              <div>
                <Label htmlFor="wallet">Default USDT BEP-20 Wallet Address (optional)</Label>
                <Input
                  id="wallet"
                  maxLength={120}
                  value={form.binance_wallet_address}
                  onChange={(e) => setForm((f) => ({ ...f, binance_wallet_address: e.target.value }))}
                  placeholder="0x... (42-character BEP-20 address)"
                  className="mt-1.5 font-mono"
                />
                {form.binance_wallet_address.trim() && (() => {
                  const chk = validateBep20Address(form.binance_wallet_address);
                  return (
                    <p className={`text-xs mt-1.5 inline-flex items-center gap-1 ${chk.valid ? "text-emerald-400" : "text-destructive"}`}>
                      {chk.valid ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                      {chk.message}
                    </p>
                  );
                })()}
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
            {msg && (
              <p className={`text-sm ${msg.ok ? "text-success" : "text-destructive"}`}>{msg.text}</p>
            )}
            <button type="submit" disabled={saving}
              className="ml-auto rounded-xl px-6 py-3 text-sm font-bold bg-[image:var(--gradient-gold)] text-gold-foreground glow-gold disabled:opacity-60 inline-flex items-center gap-2 hover:opacity-90 transition">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Save changes
            </button>
          </div>
        </form>
      </GlassCard>

      {/* Deposit History */}
      <GlassCard className="mt-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-bold inline-flex items-center gap-2">
            <Wallet className="w-4 h-4 text-primary" /> Deposit History
          </h3>
          <button onClick={loadDeposits} className="text-xs text-primary hover:underline">Refresh</button>
        </div>
        {deposits.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">No deposits yet.</p>
        ) : (
          <ul className="divide-y divide-border/40 text-sm">
            {deposits.map((d) => (
              <li key={d.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <p className="font-medium">${Number(d.amount).toLocaleString()} {d.currency} <span className="text-xs text-muted-foreground">· {d.network}</span></p>
                  <p className="text-xs text-muted-foreground">{new Date(d.created_at).toLocaleString()} · {d.tx_hash?.slice(0, 16)}{d.tx_hash && d.tx_hash.length > 16 ? '…' : ''}</p>
                  {d.admin_notes && <p className="text-xs text-muted-foreground mt-0.5">Note: {d.admin_notes}</p>}
                </div>
                <span className={`shrink-0 text-xs px-2 py-1 rounded-full font-semibold ${
                  d.status === "approved" ? "bg-success/15 text-success" :
                  d.status === "rejected" ? "bg-destructive/15 text-destructive" :
                  "bg-gold/15 text-gold"
                }`}>{d.status}</span>
              </li>
            ))}
          </ul>
        )}
      </GlassCard>
    </Section>
  );
}
