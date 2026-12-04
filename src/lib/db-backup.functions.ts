import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  listDatabaseBackups,
  runDatabaseBackupSnapshot,
} from "./db-backup.server";

async function requireAdmin(userId: string) {
  const { data: role } = await supabaseAdmin
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (!role) throw new Error("Admin access required.");
}

export const getAdminDbBackupStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    return {
      backups: listDatabaseBackups(),
    };
  });

export const createAndDownloadAdminDbBackup = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context.userId);
    const snapshot = await runDatabaseBackupSnapshot();
    return {
      filename: snapshot.filename,
      createdAt: snapshot.createdAt,
      sizeBytes: snapshot.sizeBytes,
      tableCounts: snapshot.tableCounts,
      jsonPayload: snapshot.jsonPayload,
      backups: listDatabaseBackups(),
    };
  });
