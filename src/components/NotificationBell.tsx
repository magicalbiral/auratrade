import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Bell, CheckCheck, ArrowDownLeft, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  getMyNotifications,
  markMyNotificationsRead,
  type UserNotificationRow,
} from "@/lib/notifications.functions";
import { playNotificationChime } from "@/lib/notification-sound";

export function NotificationBell() {
  const [userId, setUserId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<UserNotificationRow[]>([]);
  const [unread, setUnread] = useState(0);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);

  const announceNotification = useCallback((notif: UserNotificationRow) => {
    playNotificationChime();
    toast.success(notif.title, {
      description: notif.message,
      duration: 6000,
    });
    if (notif.type === "deposit") {
      window.dispatchEvent(new CustomEvent("auratrade:deposit-credited", { detail: notif }));
    }
  }, []);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await getMyNotifications();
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
              announceNotification(n);
            }
          }
        }
      }
    } catch {
      // ignore transient network errors
    }
  }, [announceNotification]);

  useEffect(() => {
    let active = true;
    supabase.auth.getUser().then(({ data }) => {
      if (active) setUserId(data.user?.id ?? null);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => {
      if (active) {
        initializedRef.current = false;
        seenIdsRef.current.clear();
        setUserId(session?.user?.id ?? null);
      }
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!userId) return;
    void loadNotifications();

    const interval = setInterval(() => {
      void loadNotifications();
    }, 15_000);

    const channel = supabase
      .channel(`user-notifs-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "user_notifications",
          filter: `user_id=eq.${userId}`,
        },
        (payload) => {
          const incoming = payload.new as UserNotificationRow;
          if (!incoming?.id) return;
          const isNew = !seenIdsRef.current.has(incoming.id);
          seenIdsRef.current.add(incoming.id);
          setNotifications((prev) => {
            if (prev.some((p) => p.id === incoming.id)) return prev;
            return [incoming, ...prev].slice(0, 50);
          });
          if (!incoming.is_read) {
            setUnread((u) => u + 1);
            if (isNew) announceNotification(incoming);
          }
        },
      )
      .subscribe();

    return () => {
      clearInterval(interval);
      supabase.removeChannel(channel);
    };
  }, [userId, loadNotifications, announceNotification]);

  const handleMarkAllRead = async () => {
    if (unread === 0) return;
    setUnread(0);
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await markMyNotificationsRead({ data: {} }).catch(() => {});
  };

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && unread > 0) {
      void handleMarkAllRead();
    }
  };

  if (!userId) return null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={handleToggle}
        className="relative glass rounded-xl p-2 hover:bg-primary/10 transition flex items-center justify-center"
        title="Notifications"
        aria-label="Toggle notifications"
      >
        <Bell className="w-4 h-4" />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-bold flex items-center justify-center animate-pulse shadow">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute top-full right-0 mt-2 w-[calc(100vw-2rem)] sm:w-80 max-w-[340px] origin-top-right glass-strong rounded-2xl border border-primary/30 shadow-2xl z-50 overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-border/50 bg-primary/5">
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold">Notifications</p>
                <span className="text-[10px] text-muted-foreground">
                  {notifications.length} total
                </span>
              </div>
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

            <div className="max-h-80 overflow-y-auto divide-y divide-border/40">
              {notifications.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-muted-foreground">
                  <Bell className="w-6 h-6 mx-auto mb-2 opacity-40" />
                  No notifications yet.
                </div>
              ) : (
                notifications.map((n) => {
                  const content = (
                    <div
                      className={`flex items-start gap-3 px-4 py-3 hover:bg-white/5 transition ${
                        !n.is_read ? "bg-emerald-500/5" : ""
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                          n.type === "deposit"
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-primary/15 text-primary"
                        }`}
                      >
                        {n.type === "deposit" ? (
                          <ArrowDownLeft className="w-4 h-4" />
                        ) : (
                          <Sparkles className="w-4 h-4" />
                        )}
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
                        <p className="text-[10px] text-muted-foreground/70 mt-1">
                          {new Date(n.created_at).toLocaleString()}
                        </p>
                      </div>
                    </div>
                  );

                  return n.link ? (
                    <Link
                      key={n.id}
                      to={n.link as "/deposit"}
                      onClick={() => setOpen(false)}
                      className="block"
                    >
                      {content}
                    </Link>
                  ) : (
                    <div key={n.id}>{content}</div>
                  );
                })
              )}
            </div>

            <Link
              to="/deposit"
              onClick={() => setOpen(false)}
              className="block text-center text-xs font-semibold py-2.5 border-t border-border/50 bg-primary/5 hover:bg-primary/10 text-primary transition"
            >
              Go to Crypto Deposit →
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
