import { notificationText } from '@/lib/patient-notifications';
import { patientLocale, patientLanguage, pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { subscribeSse } from "@/lib/sse-manager";
import {
  Bell,
  Calendar,
  Clock,
  CheckCircle2,
  XCircle,
  FileText,
  CreditCard,
  Video,
  Loader2,
  CheckCheck,
  AlertTriangle,
  CalendarX2,
  X,
} from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface PatientNotificationItem {
  id: number;
  patientId: number;
  appointmentId: number | null;
  appointmentType: string | null;
  notificationType: string;
  title: string;
  message: string;
  relatedEntity: string | null;
  navTarget: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

interface NotificationBellProps {
  onNavigate?: (navTarget: string | null, item: PatientNotificationItem) => void;
}

function getNotificationIcon(type: string) {
  const upper = type.toUpperCase();
  if (upper.includes("DATE_BLOCKED") || upper.includes("SESSION_BLOCKED")) {
    return <CalendarX2 size={16} className="text-[#D95B2F]" />;
  }
  if (upper.includes("TIMING_UPDATED")) {
    return <Clock size={16} className="text-[#D95B2F]" />;
  }
  if (upper.includes("REMINDER")) return <Clock size={16} className="text-[#D95B2F]" />;
  if (upper.includes("CANCEL") || upper.includes("REJECT")) return <XCircle size={16} className="text-gray-700" />;
  if (upper.includes("PRESCRIPTION") || upper.includes("DOCUMENT")) return <FileText size={16} className="text-emerald-600" />;
  if (upper.includes("PAYMENT_FAILED")) return <AlertTriangle size={16} className="text-[#D95B2F]" />;
  if (upper.includes("PAYMENT")) return <CreditCard size={16} className="text-emerald-600" />;
  if (upper.includes("CONSULTATION_STARTED")) return <Video size={16} className="text-[#D95B2F]" />;
  if (upper.includes("CONFIRMED") || upper.includes("COMPLETED")) {
    return <CheckCircle2 size={16} className="text-emerald-600" />;
  }
  return <Calendar size={16} className="text-[#D95B2F]" />;
}

function formatRelativeOrIst(iso: string): string {
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return "";
  const diffSec = Math.floor((Date.now() - dt.getTime()) / 1000);
  if (diffSec < 60) return patientText('Just now');
  if (diffSec < 3600) return patientText('{{v0}} minutes ago', { v0: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return patientText('{{v0}} hours ago', { v0: Math.floor(diffSec / 3600) });
  return dt.toLocaleString(patientLocale("en-IN"), {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: patientLanguage() === "te" ? "long" : "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

export function NotificationBell({ onNavigate }: NotificationBellProps) {
  usePatientLanguage();
  const [open, setOpen] = useState(false);
  const [showAllModal, setShowAllModal] = useState(false);
  const [allFilter, setAllFilter] = useState<"all" | "unread">("all");
  const [notifications, setNotifications] = useState<PatientNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [markingAll, setMarkingAll] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const fetchNotifications = useCallback(async () => {
    try {
      const res = await fetch(`${BASE}/api/patient/notifications?limit=30`, {
        credentials: "include",
      });
      if (!res.ok) return;
      const data = await res.json();
      setNotifications(Array.isArray(data.notifications) ? data.notifications : []);
      setUnreadCount(Number(data.unreadCount) || 0);
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  // Allow push notification clicks for general announcements to open notification details
  useEffect(() => {
    const handleOpenNotification = async (e: Event) => {
      const detail = (e as CustomEvent<{ notificationId?: number; open?: boolean }>).detail;
      setOpen(false);
      if (detail?.open !== false) {
        setAllFilter("all");
        setShowAllModal(true);
      }
      const notificationId = detail?.notificationId;
      if (notificationId !== undefined && Number.isSafeInteger(notificationId) && notificationId > 0) {
        await fetch(`${BASE}/api/patient/notifications/${notificationId}/read`, {
          method: "PATCH",
          credentials: "include",
        }).catch(() => {});
      }
      // Read counts come from the server after marking, including repeated push clicks.
      await fetchNotifications();
    };
    window.addEventListener("susruta:open-notification", handleOpenNotification);
    return () => window.removeEventListener("susruta:open-notification", handleOpenNotification);
  }, [fetchNotifications]);

  // Real-time SSE updates for unread count & new notifications (shared with /api/patient/sse)
  useEffect(() => {
    return subscribeSse(`${BASE}/api/patient/sse`, {
      patient_notification: (evt: MessageEvent) => {
        try {
          const payload = JSON.parse(evt.data);
          if (typeof payload.unreadCount === "number") {
            setUnreadCount(payload.unreadCount);
          }
          if (payload.type === "new_notification" && payload.notification) {
            setNotifications((prev) => {
              if (prev.some((n) => n.id === payload.notification.id)) return prev;
              return [payload.notification, ...prev];
            });
          } else if (payload.type === "notifications_read") {
            fetchNotifications();
          }
        } catch {}
      },
    });
  }, [fetchNotifications]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const handleMarkAllAsRead = async () => {
    if (unreadCount === 0 || markingAll) return;
    setMarkingAll(true);
    try {
      const res = await fetch(`${BASE}/api/patient/notifications/read-all`, {
        method: "PATCH",
        credentials: "include",
      });
      if (res.ok) {
        setNotifications((prev) =>
          prev.map((n) => ({ ...n, isRead: true, readAt: n.readAt || new Date().toISOString() }))
        );
        setUnreadCount(0);
      }
    } finally {
      setMarkingAll(false);
    }
  };

  const handleItemClick = async (item: PatientNotificationItem) => {
    if (!item.isRead) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, isRead: true, readAt: new Date().toISOString() } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      fetch(`${BASE}/api/patient/notifications/${item.id}/read`, {
        method: "PATCH",
        credentials: "include",
      }).catch(() => {});
    }
    setOpen(false);
    setShowAllModal(false);
    onNavigate?.(item.navTarget, item);
  };

  const filteredModalNotifications =
    allFilter === "unread" ? notifications.filter((n) => !n.isRead) : notifications;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) fetchNotifications();
        }}
        aria-label={pt("notifications.notifications")}
        aria-expanded={open}
        className="relative w-11 h-11 rounded-xl border border-gray-200 bg-white hover:bg-orange-50/60 text-gray-700 hover:text-[#D95B2F] shadow-sm transition-all flex items-center justify-center cursor-pointer active:scale-95"
      >
        <Bell size={19} />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-[#D95B2F] text-white text-[11px] font-bold flex items-center justify-center shadow-sm">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2.5 w-[calc(100vw-2rem)] sm:w-96 bg-white rounded-2xl border border-gray-200 shadow-xl z-50 overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3.5 border-b border-gray-100 flex items-center justify-between gap-2 bg-[#FAF8F4]">
            <h3 className="text-sm font-bold text-[#242424]">{pt("notifications.notifications")}</h3>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllAsRead}
                disabled={markingAll}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#D95B2F] hover:text-[#B84720] transition cursor-pointer disabled:opacity-50"
              >
                <CheckCheck size={14} />{pt("notifications.mark_all_as_read")}</button>
            )}
          </div>

          {/* List */}
          <div className="max-h-[380px] overflow-y-auto divide-y divide-gray-100">
            {loading ? (
              <div className="py-10 flex items-center justify-center text-xs text-gray-500">
                <Loader2 size={18} className="animate-spin mr-2" />{pt("notifications.loading_notifications")}</div>
            ) : notifications.length === 0 ? (
              <div className="py-12 px-4 text-center">
                <Bell size={28} className="mx-auto mb-2 text-gray-300" />
                <p className="text-sm font-semibold text-gray-600">{pt("notifications.no_notifications_yet")}</p>
                <p className="text-xs text-gray-400 mt-1">{pt("notifications.appointment_updates_and_reminders_will_appear_here")}</p>
              </div>
            ) : (
              notifications.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleItemClick(item)}
                  className={`w-full text-left px-4 py-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
                    item.isRead ? "bg-white hover:bg-gray-50" : "bg-orange-50/45 hover:bg-orange-50/75"
                  }`}
                >
                  <div className="w-8 h-8 rounded-xl bg-white border border-gray-100 shadow-xs flex items-center justify-center shrink-0 mt-0.5">
                    {getNotificationIcon(item.notificationType)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <p className={`text-xs font-bold leading-snug ${item.isRead ? "text-gray-800" : "text-[#242424]"}`}>
                        {notificationText(item, 'title')}
                      </p>
                      {!item.isRead && (
                        <span className="w-2 h-2 rounded-full bg-[#D95B2F] shrink-0 mt-1" />
                      )}
                    </div>
                    <p className="text-xs text-gray-600 mt-0.5 leading-relaxed line-clamp-3">
                      {notificationText(item, 'message')}
                    </p>
                    <span className="text-[11px] text-gray-400 mt-1.5 block">
                      {formatRelativeOrIst(item.createdAt)}
                    </span>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Footer: View All Notifications */}
          {notifications.length > 0 && (
            <div className="px-4 py-2.5 border-t border-gray-100 bg-[#FAF8F4] text-center">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setShowAllModal(true);
                  fetchNotifications();
                }}
                className="text-xs font-bold text-[#D95B2F] hover:text-[#B84720] transition cursor-pointer"
              >{pt("notifications.view_all_notifications")}</button>
            </div>
          )}
        </div>
      )}

      {/* View All Notifications Modal */}
      {showAllModal && (
        <div
          onClick={() => setShowAllModal(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl border border-gray-200 shadow-2xl w-full max-w-2xl h-[560px] max-h-[85vh] flex flex-col overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-gray-100 bg-[#FAF8F4] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-orange-50 text-[#D95B2F] flex items-center justify-center">
                  <Bell size={18} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-[#242424]">{pt("notifications.all_notifications")}</h3>
                  <p className="text-xs text-gray-500">
                    {unreadCount}{" "}{pt("notifications.unread_notification")}{unreadCount === 1 ? "" : "s"}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllAsRead}
                    disabled={markingAll}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-orange-50 text-xs font-semibold text-[#D95B2F] hover:bg-orange-100 transition cursor-pointer disabled:opacity-50"
                  >
                    <CheckCheck size={14} />{pt("notifications.mark_all_read")}</button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAllModal(false)}
                  aria-label={pt("notifications.close_notifications_modal")}
                  className="p-1.5 rounded-full text-gray-500 hover:bg-gray-100 hover:text-gray-800 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="px-5 py-2.5 border-b border-gray-100 flex items-center gap-2 bg-white">
              {(["all", "unread"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setAllFilter(tab)}
                  className={`px-3.5 py-1 rounded-full text-xs font-semibold capitalize transition cursor-pointer ${
                    allFilter === tab
                      ? "bg-[#D95B2F] text-white"
                      : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                  }`}
                >
                  {patientText(tab)}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto [scrollbar-gutter:stable] divide-y divide-gray-100">
              {filteredModalNotifications.length === 0 ? (
                <div className="py-12 text-center text-xs text-gray-500">{pt("notifications.no")}{" "}{allFilter === "unread" ? pt("notifications.unread") : ""}{pt("notifications.notifications_found")}</div>
              ) : (
                filteredModalNotifications.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleItemClick(item)}
                    className={`w-full text-left px-5 py-4 flex items-start gap-3.5 transition-colors cursor-pointer ${
                      item.isRead ? "bg-white hover:bg-gray-50" : "bg-orange-50/45 hover:bg-orange-50/75"
                    }`}
                  >
                    <div className="w-9 h-9 rounded-xl bg-white border border-gray-100 shadow-xs flex items-center justify-center shrink-0 mt-0.5">
                      {getNotificationIcon(item.notificationType)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-bold text-[#242424] leading-snug">{notificationText(item, 'title')}</p>
                        {!item.isRead && (
                          <span className="w-2.5 h-2.5 rounded-full bg-[#D95B2F] shrink-0 mt-1" />
                        )}
                      </div>
                      <p className="text-xs text-gray-600 mt-1 leading-relaxed">{notificationText(item, 'message')}</p>
                      <span className="text-[11px] text-gray-400 mt-1.5 block">
                        {formatRelativeOrIst(item.createdAt)}
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
