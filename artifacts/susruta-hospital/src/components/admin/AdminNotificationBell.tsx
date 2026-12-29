import React, { useEffect, useState, useRef, useCallback } from "react";
import { useLocation } from "wouter";
import {
  Bell,
  Calendar,
  CreditCard,
  AlertCircle,
  Check,
  CheckCheck,
  Loader2,
  RefreshCw,
} from "lucide-react";

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

interface AdminBellNotification {
  id: number;
  title: string;
  description: string;
  category: string;
  referenceLabel: string | null;
  navTarget: string;
  isRead: boolean;
  createdAt: string;
}

export function AdminNotificationBell() {
  const [, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AdminBellNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API_BASE}/admin/notifications`, {
        credentials: "include",
      });
      if (!res.ok) {
        setError("Unable to load notifications.");
        return;
      }
      const data = await res.json();
      setItems(Array.isArray(data?.notifications) ? data.notifications : []);
      setUnreadCount(typeof data?.unreadCount === "number" ? data.unreadCount : 0);
    } catch {
      setError("Network error loading notifications.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    const onAdminEvent = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.type === "admin_notification_created" && detail.notification) {
        setItems((prev) => {
          if (prev.some((x) => x.id === detail.notification.id)) return prev;
          return [detail.notification, ...prev].slice(0, 30);
        });
        setUnreadCount((c) => c + 1);
      } else if (
        detail?.type === "new_appointment" ||
        detail?.type === "new_online_appointment" ||
        detail?.type === "new_donation" ||
        detail?.type === "appointment_updated" ||
        detail?.type === "call_ended" ||
        detail?.type === "new_deletion_request" ||
        detail?.type === "deletion_request_cancelled"
      ) {
        loadNotifications();
      }
    };
    window.addEventListener("susruta:admin_notification", onAdminEvent);
    return () => window.removeEventListener("susruta:admin_notification", onAdminEvent);
  }, [loadNotifications]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function markRead(id: number, e?: React.MouseEvent) {
    if (e) e.stopPropagation();
    const target = items.find((x) => x.id === id);
    if (target && !target.isRead) {
      setItems((prev) => prev.map((x) => (x.id === id ? { ...x, isRead: true } : x)));
      setUnreadCount((c) => Math.max(0, c - 1));
      fetch(`${API_BASE}/admin/notifications/${id}/read`, {
        method: "PATCH",
        credentials: "include",
      }).catch(() => {});
    }
  }

  async function handleItemClick(item: AdminBellNotification) {
    if (!item.isRead) {
      await markRead(item.id);
    }
    setOpen(false);
    navigate(item.navTarget || "/admin/appointments");
  }

  async function markAllRead() {
    setItems((prev) => prev.map((x) => ({ ...x, isRead: true })));
    setUnreadCount(0);
    fetch(`${API_BASE}/admin/notifications/read-all`, {
      method: "PATCH",
      credentials: "include",
    }).catch(() => {});
  }

  function renderIcon(category: string) {
    if (category === "appointment") return <Calendar size={15} className="text-[#14533C]" />;
    if (category === "payment") return <CreditCard size={15} className="text-emerald-700" />;
    return <AlertCircle size={15} className="text-[#D95B2F]" />;
  }

  function formatTitle(title: string) {
    return title
      .replace(/New In-Person Appointment/gi, "New Offline Appointment")
      .replace(/New Online Consultation/gi, "New Online Appointment");
  }

  function formatDescription(description: string) {
    return description
      .replace(/\bin-person visit\b/gi, "offline appointment")
      .replace(/\boffline visit\b/gi, "offline appointment")
      .replace(/\bonline consultation\b/gi, "online appointment");
  }

  function formatDateTime(iso: string) {
    try {
      return new Date(iso).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return "";
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Admin notifications"
        aria-expanded={open}
        className="relative p-2 rounded-xl hover:bg-[#F1F3F0] text-[#42493E] transition-colors cursor-pointer"
      >
        <Bell size={19} />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#D95B2F] text-white text-[10px] font-bold flex items-center justify-center leading-none shadow-sm">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notification Center"
          className="absolute right-0 top-full mt-2 w-[310px] sm:w-[370px] rounded-2xl border border-[#E6E8E3] bg-white shadow-xl z-50 overflow-hidden"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-[#EDEFEB] bg-[#FAFBF9]">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-[#1B3227]">Notifications</span>
              {unreadCount > 0 && (
                <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#D95B2F]/10 text-[#D95B2F]">
                  {unreadCount} unread
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#14533C] hover:underline cursor-pointer"
              >
                <CheckCheck size={13} />
                Mark all as read
              </button>
            )}
          </div>

          <div className="max-h-[360px] overflow-y-auto divide-y divide-[#F2F4F0]">
            {loading && items.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-[#6B7280] flex flex-col items-center gap-2">
                <Loader2 size={18} className="animate-spin text-[#14533C]" />
                <span>Loading notifications...</span>
              </div>
            ) : error ? (
              <div className="px-4 py-8 text-center text-xs text-red-600 space-y-2">
                <p>{error}</p>
                <button
                  type="button"
                  onClick={loadNotifications}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 font-semibold cursor-pointer"
                >
                  <RefreshCw size={12} /> Retry
                </button>
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-[#6B7280]">
                You&apos;re all caught up. No notifications yet.
              </div>
            ) : (
              items.map((item) => (
                <div
                  key={item.id}
                  onClick={() => handleItemClick(item)}
                  className={`px-4 py-3 flex items-start gap-3 hover:bg-[#F8FAF8] transition-colors cursor-pointer ${
                    !item.isRead ? "bg-[#F4F9F6]/70" : "bg-white"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 mt-2 ${
                      !item.isRead ? "bg-[#D95B2F]" : "bg-transparent"
                    }`}
                  />
                  <div className="w-8 h-8 rounded-lg bg-[#EEF6F1] flex items-center justify-center shrink-0 mt-0.5">
                    {renderIcon(item.category)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <p className={`text-xs leading-snug ${!item.isRead ? "font-bold text-[#1B3227]" : "font-semibold text-[#42493E]"}`}>
                        {formatTitle(item.title)}
                      </p>
                      {!item.isRead && (
                        <button
                          type="button"
                          title="Mark as read"
                          onClick={(e) => markRead(item.id, e)}
                          className="p-1 rounded-md text-[#14533C] hover:bg-[#E2EFE8] shrink-0 cursor-pointer"
                        >
                          <Check size={13} />
                        </button>
                      )}
                    </div>
                    <p className="text-[11px] text-[#5C6B63] mt-0.5 line-clamp-2">
                      {formatDescription(item.description)}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-[10.5px] text-[#6B7280]">
                      <span>{formatDateTime(item.createdAt)}</span>
                      {item.referenceLabel && !/^(Appt|Online)\s*#\d+/i.test(item.referenceLabel) && (
                        <span className="px-1.5 py-0.5 rounded bg-[#F1F3F0] text-[#42493E] font-mono font-semibold">
                          {item.referenceLabel}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
