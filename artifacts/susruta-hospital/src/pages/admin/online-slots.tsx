import React, { useState, useEffect, useRef } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { useAdminNotifications } from "@/hooks/useAdminNotifications";
import { AdminToastContainer } from "@/components/admin/AdminToast";
import {
  Video, Plus, Trash2, ChevronDown, ChevronUp, AlertCircle, CheckCircle2,
  Calendar, Clock, Loader2, Eye, Ticket, Check, AlertTriangle
} from "lucide-react";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = `${BASE}/api/online-slots`;

function apiFetch(path: string, opts: RequestInit = {}) {
  return fetch(`${API}${path}`, { credentials: "include", ...opts });
}

type SlotPreview = { startTime: string; endTime: string };
type Slot = { id: number; date: string; startTime: string; endTime: string; isBooked: boolean; bookingCount: number };
type Session = {
  id: number;
  date: string;
  startTime: string;
  endTime: string;
  intervalMinutes: number;
  maxBookings: number;
  schedulingType?: "TIME_BASED" | "TOKEN_BASED";
  sessionName?: "morning" | "evening" | null;
  maxTokens?: number;
  bookedCount?: number;
  availableCount?: number;
  slots: Slot[];
};

type OnlineConfig = {
  schedulingType: "TIME_BASED" | "TOKEN_BASED";
  onlineSchedulingType?: "TIME_BASED" | "TOKEN_BASED";
  tokenMorningEnabled?: boolean;
  tokenMorningStart?: string;
  tokenMorningEnd?: string;
  tokenMorningMaxTokens?: number;
  tokenEveningEnabled?: boolean;
  tokenEveningStart?: string;
  tokenEveningEnd?: string;
  tokenEveningMaxTokens?: number;
  onlineTokenMorningEnabled?: boolean;
  onlineTokenMorningStart?: string;
  onlineTokenMorningEnd?: string;
  onlineTokenMorningMaxTokens?: number;
  onlineTokenEveningEnabled?: boolean;
  onlineTokenEveningStart?: string;
  onlineTokenEveningEnd?: string;
  onlineTokenEveningMaxTokens?: number;
};

function fmtDate(d: string) {
  if (!d) return "";
  return new Date(d + "T00:00:00+05:30").toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}

function fmtTime(t: string) {
  if (!t || !t.includes(":")) return t;
  const parts = t.split(":");
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (isNaN(h) || isNaN(m)) return t;
  const ampm = h >= 12 ? "PM" : "AM";
  const hour = h % 12 || 12;
  return `${hour}:${m.toString().padStart(2, "0")} ${ampm}`;
}

function normalizeTimeTo24H(timeStr: string): string {
  if (!timeStr) return "10:00";
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!match) return timeStr;
  let [_, h, m, ampm] = match;
  let hour = parseInt(h, 10);
  if (ampm) {
    const isPM = ampm.toUpperCase() === "PM";
    if (isPM && hour < 12) hour += 12;
    if (!isPM && hour === 12) hour = 0;
  }
  return `${String(hour).padStart(2, "0")}:${m}`;
}

function normalizeTimeTo12H(timeStr: string): string {
  if (!timeStr) return "10:00 AM";
  const [h, m] = timeStr.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return timeStr;
  const ampm = h >= 12 ? "PM" : "AM";
  const hour = h % 12 || 12;
  return `${String(hour).padStart(2, "0")}:${String(m).padStart(2, "0")} ${ampm}`;
}

function generatePreview(startTime: string, endTime: string, interval: number): SlotPreview[] {
  if (!startTime || !endTime || !interval) return [];
  if (!startTime.includes(":") || !endTime.includes(":")) return [];
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return [];
  const slots: SlotPreview[] = [];
  const startMins = sh * 60 + sm;
  const endMins = eh * 60 + em;
  let i = 0;
  while (startMins + (i + 1) * interval <= endMins) {
    const slotStartMins = i === 0 ? startMins : startMins + i * interval + 1;
    const slotEndMins = startMins + (i + 1) * interval;
    const s = `${String(Math.floor(slotStartMins / 60)).padStart(2, "0")}:${String(slotStartMins % 60).padStart(2, "0")}`;
    const e = `${String(Math.floor(slotEndMins / 60)).padStart(2, "0")}:${String(slotEndMins % 60).padStart(2, "0")}`;
    slots.push({ startTime: s, endTime: e });
    i++;
  }
  return slots;
}

function timeToMinutes(t: string): number {
  if (!t || !t.includes(":")) return 0;
  const [h, m] = t.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getNowIST() {
  const now = new Date();
  const dateStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const timeParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(timeParts.find((p) => p.type === "hour")?.value || 0);
  const minute = Number(timeParts.find((p) => p.type === "minute")?.value || 0);
  return { dateStr, currentMinutes: hour * 60 + minute };
}

const inputCls = "w-full px-3.5 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all bg-white";
const timeInputCls = "w-full pl-3.5 pr-9 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all bg-white";
const labelCls = "block text-sm font-medium text-foreground mb-1.5";

export default function AdminOnlineSlots() {
  const { notify, toasts, dismissToast } = useAdminNotifications();
  const [now, setNow] = useState(() => getNowIST());

  useEffect(() => {
    const interval = setInterval(() => setNow(getNowIST()), 30000);
    return () => clearInterval(interval);
  }, []);

  // ── Online Configuration State ──
  const [config, setConfig] = useState<OnlineConfig | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);

  // ── Mode Switching & Confirmation Dialog ──
  const [pendingModeSwitch, setPendingModeSwitch] = useState<"TIME_BASED" | "TOKEN_BASED" | null>(null);
  const [isSwitchModalOpen, setIsSwitchModalOpen] = useState(false);
  const [futureAppointmentsCount, setFutureAppointmentsCount] = useState(0);

  // Active scheduling type: derived safely with fallback
  const activeSchedulingType: "TIME_BASED" | "TOKEN_BASED" =
    config?.onlineSchedulingType || config?.schedulingType || "TIME_BASED";
  const isTimeBased = activeSchedulingType === "TIME_BASED";
  const isTokenBased = activeSchedulingType === "TOKEN_BASED";

  // ── Sessions & Creation State ──
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [sessionToDelete, setSessionToDelete] = useState<Session | null>(null);
  const [extending, setExtending] = useState<number | null>(null);
  const [extensionSessionId, setExtensionSessionId] = useState<number | null>(null);
  const [extensionEndTime, setExtensionEndTime] = useState("");
  const [creating, setCreating] = useState(false);
  const [err, setErr] = useState("");

  // Time-Based Session Form State
  const [timeForm, setTimeForm] = useState({
    date: "",
    startTime: "10:00",
    endTime: "13:00",
    intervalMinutes: 15 as 15 | 30,
  });
  const [preview, setPreview] = useState<SlotPreview[]>([]);
  const [showPreview, setShowPreview] = useState(false);
  const startTimeRef = useRef<HTMLInputElement>(null);
  const endTimeRef = useRef<HTMLInputElement>(null);

  // Token-Based Session Form State (Direct start/end time and max tokens)
  const [tokenForm, setTokenForm] = useState({
    date: "",
    startTime: "10:00",
    endTime: "13:00",
    maxTokens: 30,
  });
  const tokenStartTimeRef = useRef<HTMLInputElement>(null);
  const tokenEndTimeRef = useRef<HTMLInputElement>(null);

  // ── Load Online Configuration ──
  async function loadConfig() {
    try {
      setLoadingConfig(true);
      const res = await fetch(`${BASE}/api/availability/online-config`, { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        const effectiveType: "TIME_BASED" | "TOKEN_BASED" =
          data.onlineSchedulingType || data.schedulingType || "TIME_BASED";
        setConfig({
          ...data,
          schedulingType: effectiveType,
          onlineSchedulingType: effectiveType,
        });
      }
    } catch (e) {
      console.error("Failed to load online config:", e);
    } finally {
      setLoadingConfig(false);
    }
  }

  // ── Load Sessions ──
  async function loadSessions() {
    try {
      setLoadingSessions(true);
      const r = await apiFetch("/sessions");
      const data = await r.json();
      if (r.ok && Array.isArray(data)) setSessions(data);
    } catch {
      notify("Error", "Failed to load sessions — please refresh.");
    } finally {
      setLoadingSessions(false);
    }
  }

  useEffect(() => {
    loadConfig();
    loadSessions();
  }, []);

  useEffect(() => {
    if (timeForm.startTime && timeForm.endTime && timeForm.intervalMinutes) {
      setPreview(generatePreview(timeForm.startTime, timeForm.endTime, timeForm.intervalMinutes));
    }
  }, [timeForm.startTime, timeForm.endTime, timeForm.intervalMinutes]);

  // ── Mode Switch Selection Handlers ──
  async function handleSelectMode(targetMode: "TIME_BASED" | "TOKEN_BASED") {
    if (targetMode === activeSchedulingType) return;
    setPendingModeSwitch(targetMode);
    setIsSwitchModalOpen(true);

    try {
      const res = await fetch(`${BASE}/api/availability/online-config/active-appointments-check`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        const count = data.futureCount ?? data.futureAppointmentsCount ?? 0;
        setFutureAppointmentsCount(count);
      }
    } catch {
      setFutureAppointmentsCount(0);
    }
  }

  async function handleConfirmModeSwitch() {
    if (!pendingModeSwitch) return;
    const targetMode = pendingModeSwitch;
    try {
      setSavingConfig(true);
      const res = await fetch(`${BASE}/api/availability/online-config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          schedulingType: targetMode,
          onlineSchedulingType: targetMode,
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        const effectiveMode: "TIME_BASED" | "TOKEN_BASED" =
          updated.onlineSchedulingType || updated.schedulingType || targetMode;
        setConfig({
          ...updated,
          schedulingType: effectiveMode,
          onlineSchedulingType: effectiveMode,
        });
        setIsSwitchModalOpen(false);
        setPendingModeSwitch(null);
        notify(
          "Consultation Mode Switched",
          `Active online consultation scheduling mode is now ${effectiveMode === "TOKEN_BASED" ? "Token-Based" : "Time-Based"}.`
        );
        loadSessions();
      } else {
        const errData = await res.json().catch(() => ({}));
        notify("Error", errData?.message || errData?.error || "Failed to switch consultation mode. Please try again.");
      }
    } catch (err: any) {
      console.error("Failed to update scheduling type:", err);
      notify("Error", err?.message || "Failed to switch consultation mode. Please try again.");
    } finally {
      setSavingConfig(false);
    }
  }

  // ── Time-Based Session Creation ──
  async function createTimeSession(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (!timeForm.date) { setErr("Please select a date."); return; }
    if (preview.length === 0) { setErr("No slots generated. Check start/end time and interval."); return; }
    setCreating(true);
    try {
      const r = await apiFetch("/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...timeForm,
          schedulingType: "TIME_BASED",
        }),
      });
      let data: Record<string, unknown> = {};
      try { data = await r.json(); } catch {}
      if (!r.ok) {
        setErr((data?.message as string) || `Server error (${r.status}). Please try again.`);
        return;
      }
      notify("Session Created", `Created ${(data.slots as unknown[])?.length ?? 0} slots for ${fmtDate(timeForm.date)}`);
      setTimeForm(f => ({ ...f, date: "" }));
      setShowPreview(false);
      await loadSessions();
    } catch (err) {
      setErr(err instanceof Error ? `Error: ${err.message}` : "Network error. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  // ── Token-Based Session Creation ──
  async function createTokenSession(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (!tokenForm.date) { setErr("Please select a session date."); return; }
    if (!tokenForm.startTime || !tokenForm.endTime) { setErr("Please select session start and end time."); return; }
    if (!tokenForm.maxTokens || tokenForm.maxTokens < 1) { setErr("Please enter a valid maximum token number."); return; }

    setCreating(true);
    try {
      const payload = {
        date: tokenForm.date,
        schedulingType: "TOKEN_BASED",
        startTime: tokenForm.startTime,
        endTime: tokenForm.endTime,
        maxTokens: Number(tokenForm.maxTokens),
      };

      const r = await apiFetch("/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      let data: Record<string, unknown> = {};
      try { data = await r.json(); } catch {}

      if (!r.ok) {
        setErr((data?.message as string) || `Server error (${r.status}). Please try again.`);
        return;
      }

      notify("Token Session Created", `Token consultation session created for ${fmtDate(tokenForm.date)} (${fmtTime(tokenForm.startTime)} – ${fmtTime(tokenForm.endTime)}).`);
      setTokenForm(f => ({ ...f, date: "" }));
      await loadSessions();
    } catch (err) {
      setErr(err instanceof Error ? `Error: ${err.message}` : "Network error. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  // ── Session Delete & Extension ──
  async function deleteSession(id: number) {
    setDeleting(id);
    try {
      await apiFetch(`/sessions/${id}`, { method: "DELETE" });
      setSessions(s => s.filter(x => x.id !== id));
      notify("Deleted", "Session has been removed.");
      setSessionToDelete(null);
    } catch {
      notify("Error", "Failed to delete session. Please try again.");
    } finally {
      setDeleting(null);
    }
  }

  async function extendSession(e: React.FormEvent, session: Session) {
    e.preventDefault();
    setErr("");
    if (!extensionEndTime || extensionEndTime <= session.endTime) {
      setErr(`Choose an end time later than ${fmtTime(session.endTime)}.`);
      return;
    }

    setExtending(session.id);
    try {
      const r = await apiFetch(`/sessions/${session.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endTime: extensionEndTime }),
      });
      let data: Record<string, unknown> = {};
      try { data = await r.json(); } catch {}
      if (!r.ok) {
        setErr((data?.message as string) || `Server error (${r.status}). Please try again.`);
        return;
      }
      notify("Session Extended", `Added ${(data.addedSlots as number) ?? 0} new slots to ${fmtDate(session.date)}.`);
      setExtensionSessionId(null);
      setExtensionEndTime("");
      await loadSessions();
    } catch (error) {
      setErr(error instanceof Error ? `Error: ${error.message}` : "Network error. Please try again.");
    } finally {
      setExtending(null);
    }
  }

  const activeSessions = sessions.filter(sess => {
    const isPast = sess.date < now.dateStr || (sess.date === now.dateStr && timeToMinutes(sess.endTime) <= now.currentMinutes);
    return !isPast;
  });

  const timeBasedSessions = activeSessions.filter(
    s => s.schedulingType === "TIME_BASED" || (s.intervalMinutes && s.intervalMinutes > 0)
  );
  const tokenBasedSessions = activeSessions.filter(
    s => s.schedulingType === "TOKEN_BASED" || (!s.intervalMinutes || s.intervalMinutes === 0)
  );
  const displayedSessions = isTimeBased ? timeBasedSessions : tokenBasedSessions;

  return (
    <AdminLayout>
      <AdminToastContainer toasts={toasts} onDismiss={dismissToast} />
      <div className="w-full space-y-8">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-2">
          <div>
            <h1 className="text-3xl font-sans font-bold text-foreground flex items-center gap-2">
              Online Consultation Slots
            </h1>
            <p className="text-muted-foreground text-sm mt-1">
              Configure online video consultation scheduling, dual Time-Based or Token-Based modes, and manage the live queue.
            </p>
          </div>
        </div>

        {/* ══════════════════════════════════════════════════════════════
            1. ONLINE CONSULTATION TYPE SELECTION (Option A vs Option B)
        ══════════════════════════════════════════════════════════════ */}
        <div className="mb-8">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-base font-bold text-[#1E293B] tracking-wide">
                Online Consultation Scheduling System
              </h2>
              <p className="text-xs text-[#64748B]">
                Select the active consultation scheduling method for Susruta Hospital online video appointments.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Option A: Time-Based Online Consultation */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => handleSelectMode("TIME_BASED")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleSelectMode("TIME_BASED");
                }
              }}
              className={`relative rounded-2xl p-5 border-2 transition-all cursor-pointer select-none pointer-events-auto ${
                isTimeBased
                  ? "border-[#1a3d2b] bg-white shadow-lg ring-2 ring-[#1a3d2b]/15"
                  : "border-[#EDEFEB] bg-white hover:border-gray-300 hover:shadow-sm"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                      isTimeBased
                        ? "bg-[#1a3d2b] text-white shadow-sm"
                        : "bg-gray-100 text-gray-500"
                    }`}
                  >
                    <Clock size={22} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base text-[#1E293B]">Time-Based Consultation</h3>
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                        Existing
                      </span>
                    </div>
                    <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                      Manage appointments using fixed time slots and consultation durations.
                    </p>
                  </div>
                </div>

                {isTimeBased && (
                  <div className="w-6 h-6 rounded-full bg-[#1a3d2b] text-white flex items-center justify-center shrink-0 shadow-xs">
                    <Check size={14} strokeWidth={3} />
                  </div>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs">
                <span className="font-medium text-[#64748B]">Fixed Slot Intervals (15 / 30 mins)</span>
                {isTimeBased ? (
                  <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-100">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    Active Mode
                  </span>
                ) : (
                  <span className="text-gray-400 font-semibold hover:text-gray-600">Click to Select</span>
                )}
              </div>
            </div>

            {/* Option B: Token-Based Online Consultation */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => handleSelectMode("TOKEN_BASED")}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleSelectMode("TOKEN_BASED");
                }
              }}
              className={`relative rounded-2xl p-5 border-2 transition-all cursor-pointer select-none pointer-events-auto ${
                isTokenBased
                  ? "border-[#D95B2F] bg-white shadow-lg ring-2 ring-[#D95B2F]/15"
                  : "border-[#EDEFEB] bg-white hover:border-gray-300 hover:shadow-sm"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                      isTokenBased
                        ? "bg-[#D95B2F] text-white shadow-sm"
                        : "bg-gray-100 text-gray-500"
                    }`}
                  >
                    <Ticket size={22} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base text-[#1E293B]">Token-Based Consultation</h3>
                      <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 border border-orange-200">
                        New
                      </span>
                    </div>
                    <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                      Manage appointments using a maximum number of patient tokens per session.
                    </p>
                  </div>
                </div>

                {isTokenBased && (
                  <div className="w-6 h-6 rounded-full bg-[#D95B2F] text-white flex items-center justify-center shrink-0 shadow-xs">
                    <Check size={14} strokeWidth={3} />
                  </div>
                )}
              </div>

              <div className="mt-4 pt-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs">
                <span className="font-medium text-[#64748B]">Capacity Sessions (No individual time slots)</span>
                {isTokenBased ? (
                  <span className="inline-flex items-center gap-1.5 font-bold text-[#D95B2F] bg-orange-50 px-2 py-0.5 rounded-md border border-orange-200">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#D95B2F]" />
                    Active Mode
                  </span>
                ) : (
                  <span className="text-gray-400 font-semibold hover:text-gray-600">Click to Select</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ══════════════════════════════════════════════════════════════
            2. CONFIGURATION INTERFACE (Time-Based vs Token-Based)
        ══════════════════════════════════════════════════════════════ */}
        {isTimeBased ? (
          /* OPTION A: Time-Based Session Creation */
          <div className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
            <div className="flex items-center gap-2.5 px-6 py-4 border-b border-border bg-muted/30">
              <Plus size={16} className="text-[#1a3d2b]" />
              <h2 className="font-bold text-base text-foreground">Create New Time-Based Slot Session</h2>
            </div>
            <form onSubmit={createTimeSession} className="p-6 space-y-5">
              {err && (
                <div className="flex items-center gap-2 text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm">
                  <AlertCircle size={14} /> {err}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className={labelCls}>Session Date *</label>
                  <input
                    type="date"
                    min={now.dateStr}
                    value={timeForm.date}
                    onChange={(e) => setTimeForm(f => ({ ...f, date: e.target.value }))}
                    className={inputCls}
                    required
                  />
                  <p className="text-xs text-muted-foreground mt-1">Typically a Sunday for weekly sessions</p>
                </div>
                <div>
                  <label className={labelCls}>Slot Interval</label>
                  <select
                    value={timeForm.intervalMinutes}
                    onChange={(e) => setTimeForm(f => ({ ...f, intervalMinutes: parseInt(e.target.value) as 15 | 30 }))}
                    className={inputCls}
                  >
                    <option value={15}>15 minutes (shorter consults)</option>
                    <option value={30}>30 minutes (standard consult)</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Session Start Time</label>
                  <div className="relative w-full">
                    <input
                      ref={startTimeRef}
                      type="time"
                      value={timeForm.startTime}
                      onChange={(e) => setTimeForm(f => ({ ...f, startTime: e.target.value }))}
                      className={timeInputCls}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => { try { (startTimeRef.current as any)?.showPicker?.(); } catch { startTimeRef.current?.focus(); } }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-[#1a3d2b] transition-colors"
                    >
                      <Clock size={15} />
                    </button>
                  </div>
                </div>
                <div>
                  <label className={labelCls}>Session End Time</label>
                  <div className="relative w-full">
                    <input
                      ref={endTimeRef}
                      type="time"
                      value={timeForm.endTime}
                      onChange={(e) => setTimeForm(f => ({ ...f, endTime: e.target.value }))}
                      className={timeInputCls}
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => { try { (endTimeRef.current as any)?.showPicker?.(); } catch { endTimeRef.current?.focus(); } }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-[#1a3d2b] transition-colors"
                    >
                      <Clock size={15} />
                    </button>
                  </div>
                </div>
              </div>

              {timeForm.date && sessions.some((session) => session.date === timeForm.date) && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  <Calendar size={15} className="mt-0.5 shrink-0" />
                  <span>
                    This date already has {sessions.filter((session) => session.date === timeForm.date).length} session(s).
                    You can add another one by choosing a time range that does not overlap existing sessions.
                  </span>
                </div>
              )}

              {/* Slot Count Preview */}
              <div className={cn(
                "flex items-center gap-3 rounded-xl px-4 py-3 text-sm",
                preview.length > 0
                  ? "bg-green-50 border border-green-200 text-green-800"
                  : "bg-muted/60 border border-border text-muted-foreground"
              )}>
                <Clock size={15} className="shrink-0" />
                {preview.length > 0
                  ? <><strong>{preview.length} slots</strong> will be generated ({fmtTime(timeForm.startTime)} – {fmtTime(timeForm.endTime)}, every {timeForm.intervalMinutes} min)</>
                  : "Adjust start/end time and interval to see slot preview"
                }
                {preview.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowPreview(v => !v)}
                    className="ml-auto flex items-center gap-1 text-xs font-semibold text-green-700 hover:text-green-900 transition-colors"
                  >
                    <Eye size={13} /> {showPreview ? "Hide" : "Preview"}
                  </button>
                )}
              </div>

              {showPreview && preview.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-2">
                  {preview.map((s, i) => (
                    <div key={i} className="bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-2 text-center">
                      <p className="text-xs font-bold text-blue-700">Slot {i + 1}</p>
                      <p className="text-[10px] text-blue-500">{fmtTime(s.startTime)} to {fmtTime(s.endTime)}</p>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={creating || preview.length === 0}
                  className="flex items-center gap-2 px-5 py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold text-sm hover:bg-[#c44e25] transition-colors disabled:opacity-60 shadow-sm cursor-pointer"
                >
                  {creating ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                  {creating ? "Creating…" : `Create Session (${preview.length} slots)`}
                </button>
              </div>
            </form>
          </div>
        ) : (
          /* OPTION B: Token-Based Session Configuration */
          <div className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
            <div className="flex items-center gap-2.5 px-6 py-4 border-b border-border bg-orange-50/40">
              <Ticket size={18} className="text-[#D95B2F]" />
              <div>
                <h2 className="font-bold text-base text-foreground">Create New Token-Based Session</h2>
                <p className="text-xs text-muted-foreground">
                  Create capacity-based consultation sessions. Tokens are issued sequentially without individual slot intervals.
                </p>
              </div>
            </div>

            <form onSubmit={createTokenSession} className="p-6 space-y-5">
              {err && (
                <div className="flex items-center gap-2 text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm">
                  <AlertCircle size={14} /> {err}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label className={labelCls}>Session Date *</label>
                  <input
                    type="date"
                    min={now.dateStr}
                    value={tokenForm.date}
                    onChange={(e) => setTokenForm(f => ({ ...f, date: e.target.value }))}
                    className={inputCls}
                    required
                  />
                  <p className="text-xs text-muted-foreground mt-1">Select date for token session</p>
                </div>

                <div>
                  <label className={labelCls}>Session Start Time</label>
                  <div className="relative w-full">
                    <input
                      ref={tokenStartTimeRef}
                      type="time"
                      value={tokenForm.startTime}
                      onChange={(e) => setTokenForm(f => ({ ...f, startTime: e.target.value }))}
                      className={timeInputCls}
                      required
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => { try { (tokenStartTimeRef.current as any)?.showPicker?.(); } catch { tokenStartTimeRef.current?.focus(); } }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-[#D95B2F] transition-colors"
                    >
                      <Clock size={15} />
                    </button>
                  </div>
                </div>

                <div>
                  <label className={labelCls}>Session End Time</label>
                  <div className="relative w-full">
                    <input
                      ref={tokenEndTimeRef}
                      type="time"
                      value={tokenForm.endTime}
                      onChange={(e) => setTokenForm(f => ({ ...f, endTime: e.target.value }))}
                      className={timeInputCls}
                      required
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => { try { (tokenEndTimeRef.current as any)?.showPicker?.(); } catch { tokenEndTimeRef.current?.focus(); } }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-[#D95B2F] transition-colors"
                    >
                      <Clock size={15} />
                    </button>
                  </div>
                </div>

                <div>
                  <label className={labelCls}>Maximum Tokens *</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={tokenForm.maxTokens}
                    onChange={(e) => setTokenForm(f => ({ ...f, maxTokens: parseInt(e.target.value) || 1 }))}
                    className={inputCls}
                    required
                  />
                  <p className="text-xs text-muted-foreground mt-1">Maximum patients allowed in this session</p>
                </div>
              </div>

              {tokenForm.date && sessions.some((session) => session.date === tokenForm.date) && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                  <Calendar size={15} className="mt-0.5 shrink-0" />
                  <span>
                    This date already has {sessions.filter((session) => session.date === tokenForm.date).length} session(s).
                    You can add another one by choosing a non-overlapping time range.
                  </span>
                </div>
              )}

              {/* Dynamic Token Session Preview */}
              <div className="flex items-center gap-3 rounded-xl px-4 py-3 text-sm bg-orange-50 border border-orange-200 text-orange-950">
                <Ticket size={16} className="text-[#D95B2F] shrink-0" />
                <div>
                  <strong>{fmtTime(tokenForm.startTime)} – {fmtTime(tokenForm.endTime)}</strong> | Maximum {tokenForm.maxTokens} Tokens
                </div>
                <span className="ml-auto text-xs font-semibold text-orange-700 hidden sm:inline">
                  Sequential tokens 1, 2, 3... per session
                </span>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={creating || !tokenForm.date || !tokenForm.startTime || !tokenForm.endTime || tokenForm.maxTokens < 1}
                  className="flex items-center gap-2 px-6 py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold text-sm hover:bg-[#c44e25] transition-colors disabled:opacity-60 shadow-sm cursor-pointer"
                >
                  {creating ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                  {creating ? "Creating…" : "+ Create Session"}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════
            3. ALL SESSIONS SECTION (Filtered by Active Mode)
        ══════════════════════════════════════════════════════════════ */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-lg text-foreground flex items-center gap-2">
              {isTimeBased ? (
                <>
                  <Clock size={20} className="text-[#1a3d2b]" />
                  <span>All Time-Based Slot Sessions</span>
                </>
              ) : (
                <>
                  <Ticket size={20} className="text-[#D95B2F]" />
                  <span>All Token-Based Sessions</span>
                </>
              )}
            </h2>
            <span className="text-xs text-muted-foreground font-semibold">
              {displayedSessions.length} active / upcoming session(s)
            </span>
          </div>

          {loadingSessions ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm py-8 justify-center">
              <Loader2 size={16} className="animate-spin" /> Loading sessions…
            </div>
          ) : displayedSessions.length === 0 ? (
            <div className="text-center py-16 bg-white rounded-2xl border border-border">
              {isTimeBased ? (
                <Clock size={40} className="mx-auto mb-3 text-muted-foreground/30" />
              ) : (
                <Ticket size={40} className="mx-auto mb-3 text-muted-foreground/30" />
              )}
              <p className="text-muted-foreground text-sm">
                {isTimeBased
                  ? "No active or upcoming time-based slot sessions."
                  : "No active or upcoming token-based sessions."}
              </p>
              <p className="text-muted-foreground text-xs mt-1">Create a session above to get started.</p>
            </div>
          ) : (
            displayedSessions.map(sess => {
              const isSessionTokenBased = sess.schedulingType === "TOKEN_BASED";
              const isExpanded = expanded === sess.id;
              const bookedCount = sess.bookedCount ?? sess.slots.filter(s => s.isBooked || s.bookingCount > 0).length;
              const totalCount = isSessionTokenBased ? (sess.maxTokens || sess.maxBookings || 0) : sess.slots.length;
              const sortedAllSlots = [...sess.slots].sort((a, b) => a.startTime.localeCompare(b.startTime));

              return (
                <div key={sess.id} className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
                  <div className="flex items-center gap-4 p-5">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-bold text-foreground">{fmtDate(sess.date)}</p>
                        {isSessionTokenBased ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-orange-50 text-orange-700 border border-orange-200">
                            <Ticket size={11} />
                            Token Session ({sess.maxTokens || totalCount} Tokens)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            <Clock size={11} />
                            Time-Based ({sess.intervalMinutes} min slots)
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-muted-foreground mt-0.5">
                        {fmtTime(sess.startTime)} – {fmtTime(sess.endTime)}
                        {isSessionTokenBased ? ` · Max ${totalCount} tokens` : ` · ${sess.intervalMinutes} min intervals`}
                      </p>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {/* Booking progress */}
                      <div className="text-right">
                        <p className="text-sm font-bold text-foreground">{bookedCount}/{totalCount}</p>
                        <p className="text-[10px] text-muted-foreground">{isSessionTokenBased ? "tokens issued" : "booked"}</p>
                      </div>
                      <div className="w-16 bg-muted rounded-full h-2">
                        <div
                          className="bg-[#D95B2F] h-2 rounded-full transition-all"
                          style={{ width: `${totalCount ? Math.min(100, (bookedCount / totalCount) * 100) : 0}%` }}
                        />
                      </div>

                      {!isSessionTokenBased && (
                        <>
                          <button
                            onClick={() => setExpanded(isExpanded ? null : sess.id)}
                            type="button"
                            className="p-2 rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          >
                            {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                          </button>
                          <button
                            type="button"
                            title="Extend this session"
                            aria-label={`Extend session ending ${fmtTime(sess.endTime)}`}
                            onClick={() => {
                              setExpanded(sess.id);
                              setExtensionSessionId(sess.id);
                              setExtensionEndTime(sess.endTime);
                              setErr("");
                            }}
                            className="p-2 rounded-xl text-[#1a3d2b] hover:bg-green-50 transition-colors"
                          >
                            <Plus size={18} />
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => setSessionToDelete(sess)}
                        disabled={deleting === sess.id}
                        className="p-2 rounded-xl text-red-400 hover:bg-red-50 hover:text-red-600 transition-colors disabled:opacity-40 cursor-pointer"
                        title="Delete this session"
                      >
                        {deleting === sess.id ? <Loader2 size={18} className="animate-spin" /> : <Trash2 size={18} />}
                      </button>
                    </div>
                  </div>

                  {/* Individual Slots Expansion for Time-Based sessions */}
                  {!isSessionTokenBased && isExpanded && (
                    <div className="border-t border-border px-5 pb-5 pt-4">
                      {extensionSessionId === sess.id && (
                        <form onSubmit={(e) => extendSession(e, sess)} className="mb-5 rounded-xl border border-green-200 bg-green-50/70 p-4">
                          <div className="flex items-start justify-between gap-3 mb-3">
                            <div>
                              <p className="text-sm font-bold text-green-900">Extend this session</p>
                              <p className="text-xs text-green-700 mt-0.5">
                                Existing slots stay unchanged. New {sess.intervalMinutes}-minute slots will be added after {fmtTime(sess.endTime)}.
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setExtensionSessionId(null)}
                              className="text-xs font-semibold text-green-700 hover:text-green-950"
                            >
                              Cancel
                            </button>
                          </div>
                          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                            <label className="text-xs font-semibold text-green-900">
                              New session end time
                              <input
                                type="time"
                                min={sess.endTime}
                                value={extensionEndTime}
                                onChange={(e) => setExtensionEndTime(e.target.value)}
                                className={`${inputCls} mt-1 min-w-0 sm:w-[180px]`}
                                required
                              />
                            </label>
                            <button
                              type="submit"
                              disabled={extending === sess.id}
                              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold text-sm hover:bg-[#c44e25] transition-colors disabled:opacity-60 shadow-sm"
                            >
                              {extending === sess.id ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                              {extending === sess.id ? "Adding slots…" : "Add slots"}
                            </button>
                          </div>
                        </form>
                      )}
                      <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-3">Individual Slots</p>
                      {sortedAllSlots.length === 0 ? (
                        <p className="text-xs text-muted-foreground italic py-2">
                          No slots available for this session.
                        </p>
                      ) : (
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-2.5">
                          {sortedAllSlots.map((sl, idx) => {
                            const booked = sl.isBooked || sl.bookingCount > 0;
                            return (
                              <div
                                key={sl.id}
                                title={`${fmtTime(sl.startTime)} – ${fmtTime(sl.endTime)}`}
                                className={cn(
                                  "rounded-xl border px-3 py-2.5",
                                  booked
                                    ? "bg-green-50 border-green-200"
                                    : "bg-muted/40 border-border"
                                )}
                              >
                                <p className={cn("text-xs font-bold", booked ? "text-green-700" : "text-foreground")}>
                                  Slot {idx + 1}
                                </p>
                                <p className={cn("text-[10px] font-semibold mt-0.5", booked ? "text-green-700/80" : "text-muted-foreground")}>
                                  {fmtTime(sl.startTime)} to {fmtTime(sl.endTime)}
                                </p>
                                <p className={cn("text-[10px] font-semibold mt-1", booked ? "text-green-600" : "text-muted-foreground/50")}>
                                  {booked ? "● Booked" : "○ Available"}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Mode Switch Warning Modal */}
      {isSwitchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-gray-100">
            <div className="flex items-center gap-3 text-amber-600 mb-4">
              <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center shrink-0">
                <AlertTriangle size={20} />
              </div>
              <h3 className="font-bold text-base text-gray-900">
                Switch Online Consultation Mode?
              </h3>
            </div>

            <p className="text-sm text-gray-600 leading-relaxed mb-4">
              You are switching the active online scheduling mode to{" "}
              <strong className="text-gray-900">
                {pendingModeSwitch === "TOKEN_BASED" ? "Token-Based Consultation" : "Time-Based Consultation"}
              </strong>.
            </p>

            {futureAppointmentsCount > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-semibold mb-4 space-y-1">
                <p className="flex items-center gap-1.5 font-bold">
                  <AlertCircle size={14} className="text-amber-700" />
                  {futureAppointmentsCount} Active or Upcoming Appointment(s) Found
                </p>
                <p className="text-[11px] font-normal leading-relaxed text-amber-800">
                  Switching modes applies to future bookings only. Existing appointments will retain their original scheduling mode and will not be altered or deleted.
                </p>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setIsSwitchModalOpen(false);
                  setPendingModeSwitch(null);
                }}
                disabled={savingConfig}
                className="px-4 py-2 rounded-xl border border-gray-300 text-xs font-bold text-gray-700 hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmModeSwitch}
                disabled={savingConfig}
                className="px-5 py-2 rounded-xl bg-[#D95B2F] hover:bg-[#c44e25] text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1.5"
              >
                {savingConfig ? <Loader2 size={13} className="animate-spin" /> : null}
                Confirm Switch
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Session Deletion Modal */}
      <ConfirmDeleteDialog
        isOpen={!!sessionToDelete}
        title="Delete Slot Session?"
        description={
          sessionToDelete ? (
            <p>
              Are you sure you want to delete the consultation session on{" "}
              <strong className="text-gray-900">{fmtDate(sessionToDelete.date)}</strong> ({fmtTime(sessionToDelete.startTime)} – {fmtTime(sessionToDelete.endTime)})?
            </p>
          ) : null
        }
        warningText="This will permanently remove this session and its slots. This action cannot be undone."
        isLoading={deleting !== null}
        onConfirm={() => {
          if (sessionToDelete) deleteSession(sessionToDelete.id);
        }}
        onClose={() => {
          if (!deleting) setSessionToDelete(null);
        }}
      />
    </AdminLayout>
  );
}
