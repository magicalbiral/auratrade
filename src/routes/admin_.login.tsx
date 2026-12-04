import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Hexagon, Loader2, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/admin_/login")({
  component: AdminLoginPage,
  head: () => ({
    meta: [
      { title: "Admin Sign In — AuraTrade Ai" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
});

function AdminLoginPage() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSubmitting = useRef(false);

  const verifyAdminAndEnter = async (userId: string, silentIfUser = false) => {
    const { data: role, error: roleErr } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .eq("role", "admin")
      .maybeSingle();

    if (roleErr) {
      if (!silentIfUser) {
        setError("Unable to verify administrator role right now. Please try again.");
      }
      return false;
    }

    if (role) {
      await navigate({ to: "/admin" });
      return true;
    }

    if (!silentIfUser) {
      await supabase.auth.signOut({ scope: "local" });
      setError("Access denied. Administrator privileges are required.");
    }
    return false;
  };

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active || !data.session || isSubmitting.current) return;
      await verifyAdminAndEnter(data.session.user.id, true);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setError("Enter your administrator email and password.");
      return;
    }

    isSubmitting.current = true;
    setLoading(true);
    try {
      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (authErr) throw authErr;
      if (!data.user) throw new Error("Authentication failed.");

      await verifyAdminAndEnter(data.user.id, false);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Invalid administrator credentials.";
      setError(
        msg.toLowerCase().includes("invalid login credentials")
          ? "Invalid administrator email or password."
          : msg,
      );
    } finally {
      isSubmitting.current = false;
      setLoading(false);
    }
  };

  return (
    <section className="relative min-h-screen flex items-center justify-center px-5 py-16">
      <div className="absolute inset-0 grid-bg opacity-50" />
      <div className="absolute inset-0 bg-[image:var(--gradient-aurora)]" />

      <div className="relative w-full max-w-md glass-strong rounded-3xl p-8 glow-primary border border-primary/25">
        <div className="flex items-center gap-2.5 justify-center mb-4">
          <Hexagon className="w-8 h-8 text-primary fill-primary/20" strokeWidth={1.5} />
          <span className="text-lg font-bold">
            Aura<span className="gradient-text">Trade Ai</span>
          </span>
        </div>

        <div className="flex justify-center mb-3">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full glass text-[11px] uppercase tracking-widest text-primary border border-primary/30">
            <ShieldCheck className="w-3.5 h-3.5" /> Admin Console
          </span>
        </div>

        <h1 className="text-2xl font-bold text-center">Administrator Sign In</h1>
        <p className="text-sm text-muted-foreground text-center mt-1.5">
          Authorized operators only. Separate from investor accounts.
        </p>

        <form className="mt-6 space-y-3" onSubmit={handleSubmit}>
          <input
            required
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Admin email"
            className="w-full px-4 py-3 rounded-xl bg-input/50 border border-border focus:border-primary outline-none"
          />

          <div className="relative">
            <input
              required
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Admin password"
              className="w-full px-4 py-3 rounded-xl bg-input/50 border border-border focus:border-primary outline-none pr-10"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground focus:outline-none"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full px-4 py-3 rounded-xl bg-primary text-primary-foreground font-medium glow-primary inline-flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            Sign in to Admin Console
          </button>
        </form>
      </div>
    </section>
  );
}
