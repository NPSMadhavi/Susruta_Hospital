import { useEffect, useState, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { OpenWaTestCard } from "@/components/admin/OpenWaTestCard";
import {
  MessageCircle,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Filter,
  Loader2,
  Send,
} from "lucide-react";

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

interface DashboardData {
  gateway: {
    configured: boolean;
    apiKeyConfigured: boolean;
    baseUrlConfigured: boolean;
    sessionIdConfigured: boolean;
  };
  settings: {
    enabled: boolean;
    otpEnabled: boolean;
    appointmentsEnabled: boolean;
    remindersEnabled: boolean;
    paymentsEnabled: boolean;
    consultationsEnabled: boolean;
  };
  stats: {
    total: number;
    sent: number;
    failed: number;
    pending: number;
    skipped: number;
  };
}

interface NotificationRow {
  id: number;
  patientId: number | null;
  patientName: string | null;
  patientCode: string | null;
  appointmentId: number | null;
  appointmentType: string | null;
  eventType: string;
  recipientPhone: string;
  chatId: string | null;
  messagePreview: string;
  status: string;
  httpStatus: number | null;
  messageId: string | null;
  errorMessage: string | null;
  retryCount: number;
  sentAt: string | null;
  createdAt: string;
}

const EVENT_TYPES = [
  "LOGIN_OTP",
  "APPOINTMENT_BOOKED",
  "APPOINTMENT_CONFIRMED",
  "APPOINTMENT_RESCHEDULED",
  "APPOINTMENT_CANCELLED",
  "APPOINTMENT_REMINDER_24H",
  "APPOINTMENT_REMINDER_2H",
  "TOKEN_ASSIGNED",
  "PAYMENT_SUCCESS",
  "PAYMENT_FAILED",
  "PAYMENT_PENDING",
  "REFUND_INITIATED",
  "REFUND_COMPLETED",
  "CONSULTATION_COMPLETED",
  "PRESCRIPTION_GENERATED",
  "PRESCRIPTION_AVAILABLE",
  "FOLLOWUP_RECOMMENDED",
  "FOLLOWUP_REMINDER",
  "TEST_CONNECTION",
];

export default function AdminWhatsApp() {
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [eventType, setEventType] = useState("");
  const [status, setStatus] = useState("");
  const [patient, setPatient] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (eventType) qs.set("eventType", eventType);
      if (status) qs.set("status", status);
      if (patient.trim()) qs.set("patient", patient.trim());
      if (fromDate) qs.set("fromDate", fromDate);
      if (toDate) qs.set("toDate", toDate);

      const [dashRes, listRes] = await Promise.all([
        fetch(`${API_BASE}/admin/whatsapp/dashboard`, { credentials: "include" }),
        fetch(`${API_BASE}/admin/whatsapp/notifications?${qs.toString()}`, { credentials: "include" }),
      ]);
      if (dashRes.ok) setDashboard(await dashRes.json());
      if (listRes.ok) {
        const listData = await listRes.json();
        setNotifications(Array.isArray(listData?.notifications) ? listData.notifications : []);
      }
    } finally {
      setLoading(false);
    }
  }, [eventType, status, patient, fromDate, toDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function toggleSetting(key: keyof DashboardData["settings"], value: boolean) {
    if (!dashboard || savingSettings) return;
    setSavingSettings(true);
    try {
      const res = await fetch(`${API_BASE}/admin/whatsapp/settings`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      });
      if (res.ok) {
        const updated = await res.json();
        setDashboard((prev) => (prev ? { ...prev, settings: updated } : prev));
      }
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleRetry(id: number) {
    setRetryingId(id);
    try {
      await fetch(`${API_BASE}/admin/whatsapp/notifications/${id}/retry`, {
        method: "POST",
        credentials: "include",
      });
      await loadData();
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <AdminLayout title="WhatsApp Notifications">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
              <MessageCircle className="text-[#1a3d2b]" size={24} />
              WhatsApp Notifications (OpenWA Gateway)
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              Monitor gateway submissions, manage notification categories, and retry failed deliveries.
            </p>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-border bg-white text-sm font-medium hover:bg-muted/30 cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>

        {/* Stats cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-2xl border border-border p-4 shadow-sm">
            <div className="text-xs font-semibold text-muted-foreground uppercase">Total Logged</div>
            <div className="text-2xl font-bold mt-1 flex items-center gap-2">
              <Send size={18} className="text-[#1a3d2b]" />
              {dashboard?.stats.total ?? 0}
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-border p-4 shadow-sm">
            <div className="text-xs font-semibold text-muted-foreground uppercase">Gateway Submitted</div>
            <div className="text-2xl font-bold mt-1 text-emerald-700 flex items-center gap-2">
              <CheckCircle2 size={18} />
              {dashboard?.stats.sent ?? 0}
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-border p-4 shadow-sm">
            <div className="text-xs font-semibold text-muted-foreground uppercase">Failed</div>
            <div className="text-2xl font-bold mt-1 text-red-600 flex items-center gap-2">
              <XCircle size={18} />
              {dashboard?.stats.failed ?? 0}
            </div>
          </div>
          <div className="bg-white rounded-2xl border border-border p-4 shadow-sm">
            <div className="text-xs font-semibold text-muted-foreground uppercase">Pending / Processing</div>
            <div className="text-2xl font-bold mt-1 text-amber-600 flex items-center gap-2">
              <Clock size={18} />
              {dashboard?.stats.pending ?? 0}
            </div>
          </div>
        </div>

        {/* Gateway test & status */}
        <OpenWaTestCard />

        {/* Notification Enable / Disable Settings */}
        {dashboard?.settings && (
          <div className="bg-white rounded-2xl border border-border p-6 shadow-sm space-y-4">
            <h3 className="font-bold text-base">Notification Category Controls</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(
                [
                  ["enabled", "Master WhatsApp Switch"],
                  ["otpEnabled", "Patient Login OTP"],
                  ["appointmentsEnabled", "Appointment Events"],
                  ["remindersEnabled", "24h / 2h / Follow-up Reminders"],
                  ["paymentsEnabled", "Payments & Refunds"],
                  ["consultationsEnabled", "Consultations & Prescriptions"],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center justify-between gap-3 p-3 rounded-xl border border-border bg-muted/10 cursor-pointer"
                >
                  <span className="text-sm font-medium">{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(dashboard.settings[key])}
                    disabled={savingSettings}
                    onChange={(e) => toggleSetting(key, e.target.checked)}
                    className="w-4 h-4 accent-[#1a3d2b] cursor-pointer"
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {/* History Filters & Table */}
        <div className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
          <div className="p-5 border-b border-border space-y-3">
            <div className="flex items-center gap-2 font-bold text-base">
              <Filter size={16} className="text-[#1a3d2b]" />
              Notification History
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <select
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
                className="px-3 py-2 border border-border rounded-xl text-sm bg-white"
              >
                <option value="">All Event Types</option>
                {EVENT_TYPES.map((ev) => (
                  <option key={ev} value={ev}>
                    {ev}
                  </option>
                ))}
              </select>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="px-3 py-2 border border-border rounded-xl text-sm bg-white"
              >
                <option value="">All Statuses</option>
                <option value="SENT">SENT</option>
                <option value="FAILED">FAILED</option>
                <option value="PENDING">PENDING</option>
                <option value="PROCESSING">PROCESSING</option>
                <option value="SKIPPED">SKIPPED</option>
              </select>
              <input
                type="text"
                value={patient}
                onChange={(e) => setPatient(e.target.value)}
                placeholder="Patient name, code, or phone"
                className="px-3 py-2 border border-border rounded-xl text-sm bg-white"
              />
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-3 py-2 border border-border rounded-xl text-sm bg-white"
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-3 py-2 border border-border rounded-xl text-sm bg-white"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="text-left px-4 py-3">Time</th>
                  <th className="text-left px-4 py-3">Event</th>
                  <th className="text-left px-4 py-3">Patient / Phone</th>
                  <th className="text-left px-4 py-3">Status</th>
                  <th className="text-left px-4 py-3">Message / Error</th>
                  <th className="text-right px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {loading && notifications.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                      Loading notifications...
                    </td>
                  </tr>
                ) : notifications.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                      No WhatsApp notifications match the selected filters.
                    </td>
                  </tr>
                ) : (
                  notifications.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/10">
                      <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">
                        {new Date(row.createdAt).toLocaleString("en-IN")}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs font-semibold">{row.eventType}</td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-foreground">
                          {row.patientName || "—"} {row.patientCode ? `(${row.patientCode})` : ""}
                        </div>
                        <div className="text-xs font-mono text-muted-foreground">{row.recipientPhone}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold ${
                            row.status === "SENT"
                              ? "bg-emerald-100 text-emerald-800"
                              : row.status === "FAILED"
                              ? "bg-red-100 text-red-800"
                              : row.status === "SKIPPED"
                              ? "bg-gray-100 text-gray-700"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {row.status}
                        </span>
                        {row.messageId && (
                          <div className="text-[11px] font-mono text-muted-foreground mt-0.5">
                            ID: {row.messageId}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 max-w-md">
                        <div className="text-xs text-foreground line-clamp-2">{row.messagePreview}</div>
                        {row.errorMessage && (
                          <div className="text-xs text-red-600 mt-0.5">{row.errorMessage}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {row.status === "FAILED" && row.eventType !== "LOGIN_OTP" && (
                          <button
                            type="button"
                            disabled={retryingId === row.id}
                            onClick={() => handleRetry(row.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1a3d2b] text-white text-xs font-semibold hover:bg-[#1a3d2b]/90 disabled:opacity-50 cursor-pointer"
                          >
                            {retryingId === row.id ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <RefreshCw size={12} />
                            )}
                            Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}
