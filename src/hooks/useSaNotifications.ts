import { useState, useEffect, useCallback, useRef } from "react";
import { useLocation } from "react-router-dom";
import { connectSocket } from "@/lib/socket";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";

export interface SaNotification {
  id: number;
  userId: number;
  type: string;
  title: string;
  body: string | null;
  refId: number | null;
  refType: string | null;
  isRead: boolean;
  createdAt: string;
}

// A notification always lands in the bell, on every page. It pops up as a toast only where people act on it: inside the
// CRM module and on the Admin Approval Inbox - not on whatever page (Finance, Material ...) happens to be open.
export const showsNotificationToast = (pathname: string) => /^\/crm(\/|$)/.test(pathname) || pathname.startsWith("/admin/approval/inbox");

export function useSaNotifications() {
  const { pathname } = useLocation();
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const [notifications, setNotifications] = useState<SaNotification[]>([]);
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  // Set once the server answers 401: the session is over, so the bell stops asking until the page is loaded again.
  // Without it a tab left open after its session ended asked every 30 s for ever (once a minute in a background tab),
  // a 401 each time in the server log.
  const sessionOver = useRef(false);

  const fetchNotifications = useCallback(async () => {
    if (sessionOver.current || !sessionStorage.getItem("token")) return;
    try {
      const res = await fetchWithAuth("/api/sa/notifications");
      if (res.ok) setNotifications(await res.json());
    } catch (e) {
      if ((e as { status?: number })?.status === 401) sessionOver.current = true;
    }
  }, []);

  // Initial fetch, then every 30 s while the tab is in front (the socket below brings new ones in between), and once
  // more when the person comes back to the tab.
  useEffect(() => {
    fetchNotifications();
    const timer = setInterval(() => { if (!document.hidden) fetchNotifications(); }, 30_000);
    const onVisible = () => { if (!document.hidden) fetchNotifications(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [fetchNotifications]);

  // Real-time socket updates
  useEffect(() => {
    const socket = connectSocket();
    if (!socket) return;

    function onSaNotification(notif: SaNotification) {
      // The top bar mounts the bell twice (desktop and phone layouts), so this runs twice per notification: one id,
      // one toast.
      if (showsNotificationToast(pathRef.current)) {
        toast.info(notif.title, { id: `sa-notification-${notif.id}`, description: notif.body ?? undefined });
      }
      setNotifications((prev) => [notif, ...prev]);
    }

    socket.on("sa:notification", onSaNotification);
    return () => { socket.off("sa:notification", onSaNotification); };
  }, []);

  const markRead = useCallback(async (id: number) => {
    try {
      await fetchWithAuth(`/api/sa/notifications/${id}/read`, { method: "PUT" });
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
      );
    } catch { /* best effort */ }
  }, []);

  const markAllRead = useCallback(async () => {
    try {
      await fetchWithAuth("/api/sa/notifications/read-all", { method: "PUT" });
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    } catch { /* best effort */ }
  }, []);

  return { notifications, unreadCount, markRead, markAllRead, refresh: fetchNotifications };
}
