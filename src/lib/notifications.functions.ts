import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json } from "@/integrations/supabase/types";

export type UserNotificationRow = {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  is_read: boolean;
  meta: Json | null;
  created_at: string;
};

export type AdminNotificationRow = {
  id: string;
  type: string;
  title: string;
  message: string;
  user_id: string | null;
  user_email: string | null;
  link: string;
  is_read: boolean;
  meta: Json | null;
  created_at: string;
};

export async function createUserNotification(params: {
  userId: string;
  type?: string;
  title: string;
  message: string;
  link?: string | null;
  meta?: Json | null;
}) {
  try {
    const { data, error } = await supabaseAdmin
      .from("user_notifications")
      .insert({
        user_id: params.userId,
        type: params.type ?? "info",
        title: params.title,
        message: params.message,
        link: params.link ?? null,
        is_read: false,
        meta: params.meta ?? null,
      })
      .select()
      .single();
    if (error) {
      console.error("[USER_NOTIFICATION] Insert failed:", error.message);
      return null;
    }
    return data as UserNotificationRow;
  } catch (err) {
    console.error("[USER_NOTIFICATION] Unexpected error:", err);
    return null;
  }
}

export async function createAdminNotification(params: {
  type?: string;
  title: string;
  message: string;
  userId?: string | null;
  userEmail?: string | null;
  link?: string;
  meta?: Json | null;
}) {
  try {
    const { data, error } = await supabaseAdmin
      .from("admin_notifications")
      .insert({
        type: params.type ?? "info",
        title: params.title,
        message: params.message,
        user_id: params.userId ?? null,
        user_email: params.userEmail ?? null,
        link: params.link ?? "/admin/operations",
        is_read: false,
        meta: params.meta ?? null,
      })
      .select()
      .single();
    if (error) {
      console.error("[ADMIN_NOTIFICATION] Insert failed:", error.message);
      return null;
    }
    return data as AdminNotificationRow;
  } catch (err) {
    console.error("[ADMIN_NOTIFICATION] Unexpected error:", err);
    return null;
  }
}

export const getMyNotifications = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    const { data, error } = await supabaseAdmin
      .from("user_notifications")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      // Gracefully handle if migration hasn't run yet
      return { notifications: [] as UserNotificationRow[], unreadCount: 0 };
    }
    const rows = (data ?? []) as UserNotificationRow[];
    const unreadCount = rows.filter((r) => !r.is_read).length;
    return { notifications: rows, unreadCount };
  });

export const markMyNotificationsRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { ids?: string[] } | void) =>
    z.object({ ids: z.array(z.string().uuid()).optional() }).optional().parse(input),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    let query = supabaseAdmin
      .from("user_notifications")
      .update({ is_read: true })
      .eq("user_id", userId)
      .eq("is_read", false);

    if (data?.ids && data.ids.length > 0) {
      query = query.in("id", data.ids);
    }
    await query;
    return { ok: true };
  });

export const getAdminNotifications = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    const { data: role } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .eq("role", "admin")
      .maybeSingle();
    if (!role) throw new Error("Unauthorized");

    const { data, error } = await supabaseAdmin
      .from("admin_notifications")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      return { notifications: [] as AdminNotificationRow[], unreadCount: 0 };
    }
    const rows = (data ?? []) as AdminNotificationRow[];
    const unreadCount = rows.filter((r) => !r.is_read).length;
    return { notifications: rows, unreadCount };
  });

export const markAdminNotificationsRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { ids?: string[] } | void) =>
    z.object({ ids: z.array(z.string().uuid()).optional() }).optional().parse(input),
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

    let query = supabaseAdmin
      .from("admin_notifications")
      .update({ is_read: true })
      .eq("is_read", false);

    if (data?.ids && data.ids.length > 0) {
      query = query.in("id", data.ids);
    }
    await query;
    return { ok: true };
  });
