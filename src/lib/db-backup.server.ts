import fs from "node:fs";
import path from "node:path";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const BACKUP_TABLES = [
  "profiles",
  "user_roles",
  "customers",
  "user_deposit_wallets",
  "deposits",
  "withdrawals",
  "wallet_transactions",
  "investments",
  "investment_earnings",
  "investment_plans",
  "offers",
  "user_offers",
  "welcome_bonuses",
  "referrals",
  "referral_bonuses",
  "referral_earnings",
  "payout_config",
  "payout_runs",
  "tickets",
  "ticket_messages",
  "user_notifications",
  "admin_notifications",
  "site_settings",
  "support_conversations",
  "support_messages",
  "support_bot_replies",
  "blogs",
] as const;

const MAX_BACKUPS_TO_KEEP = 28; // 7 days at 6h intervals
const BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

let schedulerStarted = false;

export function getBackupDir(): string {
  const uploadsDir = path.resolve(
    process.env.UPLOADS_DIR || path.join(process.cwd(), "uploads"),
  );
  const dir = path.join(uploadsDir, "db-backups");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function fetchAllTableRows(table: string): Promise<unknown[]> {
  const pageSize = 1000;
  let offset = 0;
  const rows: unknown[] = [];
  while (true) {
    const { data, error } = await (supabaseAdmin.from(table as never) as any)
      .select("*")
      .range(offset, offset + pageSize - 1);
    if (error) {
      throw new Error(`${table}: ${error.message}`);
    }
    if (!Array.isArray(data) || data.length === 0) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

export type BackupFileSummary = {
  filename: string;
  createdAt: string;
  sizeBytes: number;
};

export async function runDatabaseBackupSnapshot(): Promise<{
  filename: string;
  createdAt: string;
  sizeBytes: number;
  tableCounts: Record<string, number>;
  jsonPayload: string;
}> {
  const backupDir = getBackupDir();
  const createdAt = new Date().toISOString();
  const safeStamp = createdAt.replace(/[:.]/g, "-");
  const filename = `auratrade-backup-${safeStamp}.json`;

  const tables: Record<string, unknown[]> = {};
  const tableCounts: Record<string, number> = {};

  for (const table of BACKUP_TABLES) {
    const rows = await fetchAllTableRows(table);
    tables[table] = rows;
    tableCounts[table] = rows.length;
  }

  // Export non-sensitive auth user references (never exports password hashes)
  const { data: authList } = await supabaseAdmin.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });
  const authUsers = (authList?.users ?? []).map((u) => ({
    id: u.id,
    email: u.email,
    phone: u.phone,
    email_confirmed_at: u.email_confirmed_at,
    created_at: u.created_at,
    user_metadata: u.user_metadata,
  }));

  const payload = {
    version: 1,
    createdAt,
    counts: { ...tableCounts, auth_users: authUsers.length },
    auth_users: authUsers,
    tables,
  };

  const jsonPayload = JSON.stringify(payload, null, 2);
  const finalPath = path.join(backupDir, filename);
  const tmpPath = `${finalPath}.tmp`;
  fs.writeFileSync(tmpPath, jsonPayload, "utf8");
  fs.renameSync(tmpPath, finalPath);

  // Rolling retention cleanup (only deletes backups older than MAX_BACKUPS_TO_KEEP)
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith("auratrade-backup-") && f.endsWith(".json"))
    .sort()
    .reverse();

  for (const stale of files.slice(MAX_BACKUPS_TO_KEEP)) {
    try {
      fs.unlinkSync(path.join(backupDir, stale));
    } catch {
      // ignore cleanup errors
    }
  }

  return {
    filename,
    createdAt,
    sizeBytes: Buffer.byteLength(jsonPayload, "utf8"),
    tableCounts,
    jsonPayload,
  };
}

export function listDatabaseBackups(): BackupFileSummary[] {
  const backupDir = getBackupDir();
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith("auratrade-backup-") && f.endsWith(".json"))
    .sort()
    .reverse();

  return files.slice(0, 15).map((filename) => {
    const stat = fs.statSync(path.join(backupDir, filename));
    return {
      filename,
      createdAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
    };
  });
}

export function startDatabaseBackupScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const tick = async () => {
    try {
      const res = await runDatabaseBackupSnapshot();
      console.log(
        `[DbBackup] Snapshot saved: ${res.filename} (${res.sizeBytes} bytes)`,
      );
    } catch (err) {
      console.error(
        "[DbBackup] Snapshot error:",
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  // Run initial snapshot shortly after server boots, then every 6 hours
  setTimeout(() => {
    void tick();
  }, 25_000);
  setInterval(() => {
    void tick();
  }, BACKUP_INTERVAL_MS);
}
