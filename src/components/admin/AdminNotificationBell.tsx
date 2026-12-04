import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Bell, BellRing, CheckCheck, Zap } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  getAdminNotifications,
  markAdminNotificationsRead,
  type AdminNotificationRow,
} from "@/lib/notifications.functions";
import { playNotificationChime } from "@/lib/notification-sound";

export function AdminNotificationBell({ onNewNotification }: { onNewNotification?: (n: AdminNotificationRow) => void }) {
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<AdminNotificationRow[]>([]);
  const [unread, setUnread] = useState(0);
  const [pushPerm, setPushPerm] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported",
  );
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);

  const announce = useCallback(
    (notif: AdminNotificationRow) => {
      playNotificationChime();
      toast.success(notif.title, {
        description: notif.message,
        duration: 7000,
      });

      if (
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          new Notification(notif.title, {
            body: notif.message,
            icon: "/favicon.png",
          });
        } catch {
          // ignore browser notification restrictions
        }
      }

      onNewNotification?.(notif);
    },
    [onNewNotification],
  );

  const loadNotifications = useCallback(async () => {
    try {
      const res = await getAdminNotifications();
      const rows = res.notifications ?? [];
      setNotifications(rows);
      setUnread(res.unreadCount ?? 0);

      if (!initializedRef.current) {
        rows.forEach((n) => seenIdsRef.current.add(n.id));
        initializedRef.current = true;
      } else {
        for (const n of rows) {
          if (!seenIdsRef.current.has(n.id)) {
            seenIdsRef.current.add(n.id);
            if (!n.is_read) {
              announce(n);
            }
          }
        }
      }
    } catch {
      // ignore transient errors
    }
  }, [announce]);

  useEffect(() => {
    void loadNotifications();

    const interval = setInterval(() => {
      void loadNotifications();
    }, 15_000);

    const channel = supabase
      .channel("admin-notifications-live")
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "admin_notifications",
        },
        (payload) => {
          const incoming = payload.new as AdminNotificationRow;
          if (!incoming?.id) return;
          const isNew = !seenIdsRef.current.has(incoming.id);
          seenIdsRef.current.add(incoming.id);
          setNotifications((prev) => {
            if (prev.some((p) => p.id === incoming.id)) return prev;
            return [incoming, ...prev].slice(0, 50);
          });
          if (!incoming.is_read) {
            setUnread((u) => u + 1);
            if (isNew) announce(incoming);
          }
        },
      )
      .subscribe();

    return () => {
      clearInterval(interval);
      supabase.removeChannel(channel);
    };
  }, [loadNotifications, announce]);

  const handleMarkAllRead = async () => {
    if (unread === 0) return;
    setUnread(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await markAdminNotificationsRead({ data: {} }).catch(() => {});
  };

  const requestPush = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setPushPerm(perm);
      if (perm === "granted") {
        new Notification("Admin Deposit Alerts Active", {
          body: "You will receive instant alerts whenever a BEP-20 USDT deposit is credited.",
          icon: "/favicon.png",
        });
      }
    } catch {
      // ignore
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && unread > 0) void handleMarkAllRead();
        }}
        className="relative px-3 py-2 rounded-xl glass hover:border-primary/30 text-xs inline-flex items-center gap-1.5"
        title="Admin Notifications"
        aria-label="Admin Notifications"
      >
        {unread > 0 ? <BellRing className="w-3.5 h-3.5 text-emerald-400" /> : <Bell className="w-3.5 h-3.5" />}
        <span className="hidden sm:inline">Alerts</span>
        {unread > 0 && (
          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-bold inline-flex items-center justify-center animate-pulse">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute top-full right-0 mt-2 w-[calc(100vw-2rem)] sm:w-96 max-w-[380px] origin-top-right glass-strong rounded-2xl border border-primary/30 shadow-2xl z-50 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-border/50 bg-primary/5">
              <div>
                <p className="text-sm font-semibold">Admin Notifications</p>
                <p className="text-[10px] text-muted-foreground">Live deposit & system alerts</p>
              </div>
              <div className="flex items-center gap-2">
                {pushPerm === "default" && (
                  <button
                    type="button"
                    onClick={requestPush}
                    className="text-[10px] px-2 py-1 rounded-lg bg-primary/15 text-primary hover:bg-primary/25 font-medium"
                  >
                    Enable Push
                  </button>
                )}
                {notifications.some((n) => !n.is_read) && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    className="text-[11px] text-primary hover:underline inline-flex items-center gap-1"
                  >
                    <CheckCheck className="w-3.5 h-3.5" /> Read all
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-96 overflow-y-auto divide-y divide-border/40">
              {notifications.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                  <Bell className="w-6 h-6 mx-auto mb-2 opacity-40" />
                  No admin alerts yet.
                </div>
              ) : (
                notifications.map((n) => (
                  <Link
                    key={n.id}
                    to={(n.link || "/admin/operations") as "/admin/operations"}
                    onClick={() => setOpen(false)}
                    className={`flex items-start gap-3 px-4 py-3 hover:bg-white/5 transition ${
                      !n.is_read ? "bg-emerald-500/5" : ""
                    }`}
                  >
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                      <Zap className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-foreground leading-tight">
                          {n.title}
                        </p>
                        {!n.is_read && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5 leading-snug break-words">
                        {n.message}
                      </p>
                      <div className="flex items-center justify-between gap-2 mt-1 text-[10px] text-muted-foreground/70">
                        <span className="truncate">{n.user_email || ""}</span>
                        <span className="shrink-0">{new Date(n.created_at).toLocaleString()}</span>
                      </div>
                    </div>
                  </Link>
                ))
              )}
            </div>

            <Link
              to="/admin/operations"
              onClick={() => setOpen(false)}
              className="block text-center text-xs font-semibold py-2.5 border-t border-border/50 bg-primary/5 hover:bg-primary/10 text-primary transition"
            >
              Open Deposits & Operations →
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
