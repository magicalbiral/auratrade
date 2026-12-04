import { supabaseAdmin } from "@/integrations/supabase/client.server";

let seededOnce = false;

/**
 * Ensures the dedicated admin account from server environment variables
 * (ADMIN_EMAIL / ADMIN_PASSWORD) exists in Supabase Auth with exclusive 'admin' role.
 * Credentials are read strictly from process.env and never exposed to client bundles.
 */
export async function ensureSeededAdminAccount(attempt = 1): Promise<void> {
  if (seededOnce) return;

  const rawEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const rawPassword = process.env.ADMIN_PASSWORD;
  if (!rawEmail || !rawPassword) {
    seededOnce = true;
    return;
  }

  try {
    let adminUserId: string | null = null;

    // Fast lookup via profiles table first
    const { data: prof } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .ilike("email", rawEmail)
      .maybeSingle();

    if (prof?.id) {
      adminUserId = prof.id;
    } else {
      // Fallback lookup via GoTrue Admin API
      const { data: listed } = await supabaseAdmin.auth.admin.listUsers({
        page: 1,
        perPage: 200,
      });
      const match = listed?.users?.find(
        (u) => (u.email || "").trim().toLowerCase() === rawEmail,
      );
      if (match?.id) adminUserId = match.id;
    }

    if (!adminUserId) {
      const { data: created, error: createErr } =
        await supabaseAdmin.auth.admin.createUser({
          email: rawEmail,
          password: rawPassword,
          email_confirm: true,
          user_metadata: {
            full_name: "System Administrator",
          },
        });
      if (createErr || !created?.user?.id) {
        throw new Error(createErr?.message || "Admin user creation returned empty");
      }
      adminUserId = created.user.id;
      console.log(`[AdminSeed] Provisioned dedicated admin account: ${rawEmail}`);
    }

    // Ensure exclusive 'admin' role (remove 'user' role so admin & investor roles stay separated)
    await supabaseAdmin
      .from("user_roles")
      .delete()
      .eq("user_id", adminUserId)
      .eq("role", "user");

    await supabaseAdmin
      .from("user_roles")
      .upsert(
        { user_id: adminUserId, role: "admin" },
        { onConflict: "user_id,role" },
      );

    seededOnce = true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (attempt < 4) {
      setTimeout(() => {
        void ensureSeededAdminAccount(attempt + 1);
      }, 3000);
      return;
    }
    console.error("[AdminSeed] Error seeding admin account:", msg);
  }
}
