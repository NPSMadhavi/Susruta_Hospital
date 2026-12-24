import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { subscribeSse } from "@/lib/sse-manager";
import {
  AlertCircle,
  Banknote,
  Calendar,
  CalendarClock,
  Check,
  Clock,
  Loader2,
  Moon,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Send,
  Smartphone,
  Sun,
  Trash2,
  UserCheck,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { InHouseAdminLayout } from "@/components/inhouseadmin/InHouseAdminLayout";
import { RescheduleCalendar } from "@/components/RescheduleCalendar";
import { normalizeAppointmentStatus } from "@/lib/appointment-status";
import {
  OfflineReceiptModal,
  type ReceiptAppointment,
} from "@/components/appointments/OfflineReceiptModal";
import { cn } from "@/lib/utils";
import { todayIST, fmtTimeIST, getDefaultOfflineSession } from "@/lib/ist";
import { formatToken } from "@/lib/token-utils";
import { compareAppointmentsByStatusAndDate, compareRescheduledPriority } from "@/lib/appointment-sort";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = `${BASE}/api/inhouse-admin`;

interface TodayAppointment extends ReceiptAppointment {
  patientId?: number | null;
  reason?: string | null;
  status: string;
  arrivedAt?: string | null;
  schedulingType?: string | null;
  sessionName?: string | null;
  tokenStatus?: string | null;
  queueEnteredAt?: string | null;
  queuePosition?: number | null;
  rescheduleChosen?: string | null;
  sentToDoctorAt?: string | null;
  completedAt?: string | null;
  paidAt?: string | null;
  paymentAmount?: number | null;
  followUpDate?: string | null;
  followUpConfirmed?: boolean;
  isCompanion?: boolean;
  parentAppointmentId?: number | null;
  parentOnlineAppointmentId?: number | null;
  createdAt?: string | null;
}

type SessionFilter = "all" | "morning" | "evening";
type StatusFilter =
  | "all"
  | "pending"
  | "in_queue"
  | "in_progress"
  | "completed"
  | "cancelled";

const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  confirmed: "Pending",
  booked: "Booked",
  rescheduled: "Rescheduled",
  reschedule_proposed: "Rescheduled",
  in_queue: "In Queue",
  in_progress: "In Progress",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No-Show",
  expired: "Expired",
};

const STATUS_FILTER_TABS: Array<{ key: StatusFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "pending", label: "Pending" },
  { key: "completed", label: "Completed" },
  { key: "cancelled", label: "Cancelled" },
];

const STATUS_PILL_STYLES: Record<string, { bg: string }> = {
  pending: {
    bg: "bg-amber-50 text-amber-800 border-amber-200",
  },
  confirmed: {
    bg: "bg-amber-50 text-amber-800 border-amber-200",
  },
  booked: {
    bg: "bg-amber-50 text-amber-800 border-amber-200",
  },
  rescheduled: {
    bg: "bg-orange-50 text-orange-800 border-orange-200",
  },
  reschedule_proposed: {
    bg: "bg-orange-50 text-orange-800 border-orange-200",
  },
  in_queue: {
    bg: "bg-indigo-50 text-indigo-800 border-indigo-200",
  },
  in_progress: {
    bg: "bg-orange-50 text-orange-800 border-orange-200",
  },
  completed: {
    bg: "bg-emerald-50 text-emerald-700 border-emerald-200",
  },
  cancelled: {
    bg: "bg-red-50 text-red-700 border-red-200",
  },
};

function getSessionForAppointment(appt: TodayAppointment): "morning" | "evening" | null {
  const sess = appt.sessionName?.toLowerCase();
  if (sess === "morning" || sess === "evening") return sess;
  if (appt.notes) {
    try {
      const parsed = JSON.parse(appt.notes);
      if (parsed.sessionName === "morning" || parsed.sessionName === "evening") {
        return parsed.sessionName;
      }
    } catch {}
  }
  if (appt.timeSlot) {
    const ts = appt.timeSlot.toLowerCase();
    if (
      ts.includes("10 am") ||
      ts.includes("morning") ||
      ts.includes("1:30 pm") ||
      ts.includes("1 pm") ||
      ts.includes("10:00") ||
      ts.includes("11:") ||
      ts.includes("12:") ||
      ts.includes("13:")
    ) {
      return "morning";
    }
    if (
      ts.includes("6 pm") ||
      ts.includes("evening") ||
      ts.includes("4 pm") ||
      ts.includes("10 pm") ||
      ts.includes("18:") ||
      ts.includes("19:") ||
      ts.includes("20:") ||
      ts.includes("21:")
    ) {
      return "evening";
    }
  }
  return null;
}

function getDisplayToken(appt: TodayAppointment): string | null {
  if (appt.paymentStatus !== "paid" && appt.rescheduleChosen !== "priority" && !appt.isCompanion) return null;
  let raw: string | number | null | undefined = appt.tokenNumber ?? appt.token;
  if ((raw === null || raw === undefined || raw === "") && appt.notes) {
    try {
      const parsed = JSON.parse(appt.notes);
      raw = parsed.token ?? parsed.tokenNumber ?? null;
    } catch {}
  }
  if (raw === null || raw === undefined || raw === "") return null;
  return formatToken(raw);
}

function formatLongISTDate(dateStr: string): string {
  try {
    return new Date(`${dateStr}T00:00:00+05:30`).toLocaleDateString("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

export default function InHouseAdminDashboard() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [todayDate, setTodayDate] = useState<string>(() => todayIST());
  const [selectedDate, setSelectedDate] = useState<string>(() => todayIST());
  const [eveningQueueActive, setEveningQueueActive] = useState<boolean>(false);
  const [sessionCapacity, setSessionCapacity] = useState<{ morning: number; evening: number } | null>(null);
  const [appointments, setAppointments] = useState<TodayAppointment[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [sessionFilter, setSessionFilter] = useState<SessionFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [payModalAppt, setPayModalAppt] = useState<TodayAppointment | null>(null);
  const [selectedPayMode, setSelectedPayMode] = useState<"cash" | "upi">("cash");
  const [receiptAppt, setReceiptAppt] = useState<TodayAppointment | null>(null);
  const [detailAppt, setDetailAppt] = useState<TodayAppointment | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TodayAppointment | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Bulk Reschedule Modal state (In-House Admin only)
  const [bulkRescheduleOpen, setBulkRescheduleOpen] = useState(false);
  const [selectedRescheduleIds, setSelectedRescheduleIds] = useState<number[]>([]);
  const [rescheduleTargetDate, setRescheduleTargetDate] = useState<string>("");
  const [rescheduleTargetSession, setRescheduleTargetSession] = useState<"morning" | "evening" | null>(null);
  const [rescheduleSlots, setRescheduleSlots] = useState<{
    morning: { label: string; isAvailable: boolean; remaining?: number; schedulingType?: "TIME_BASED" | "TOKEN_BASED" };
    evening: { label: string; isAvailable: boolean; remaining?: number; schedulingType?: "TIME_BASED" | "TOKEN_BASED" };
  } | null>(null);
  const [rescheduleSearch, setRescheduleSearch] = useState("");
  const [loadingRescheduleSlots, setLoadingRescheduleSlots] = useState(false);
  const [reschedulingBulk, setReschedulingBulk] = useState(false);
  const [rescheduleError, setRescheduleError] = useState("");

  const [cancelTarget, setCancelTarget] = useState<TodayAppointment | null>(null);

  const fetchAbortRef = useRef<AbortController | null>(null);

  const fetchAppointments = useCallback(async (isBackground = false, dateParam: string = selectedDate) => {
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
    }
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    if (isBackground) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [apptRes, slotsRes] = await Promise.all([
        fetch(`${API}/appointments?date=${encodeURIComponent(dateParam)}`, {
          credentials: "include",
          signal: controller.signal,
        }),
        fetch(`${BASE}/api/appointments/offline/slots-status?date=${encodeURIComponent(dateParam)}`, {
          credentials: "include",
          signal: controller.signal,
        }).catch(() => null),
      ]);
      const data = await apptRes.json().catch(() => ({}));
      if (!apptRes.ok) {
        throw new Error(data?.message || "Failed to load appointments.");
      }
      if (slotsRes && slotsRes.ok) {
        const slotsData = await slotsRes.json().catch(() => null);
        if (slotsData) {
          const mTotal = Number(slotsData.morning?.total ?? slotsData.morning?.maxTokens ?? 0) || 0;
          const eTotal = Number(slotsData.evening?.total ?? slotsData.evening?.maxTokens ?? 0) || 0;
          setSessionCapacity({ morning: mTotal, evening: eTotal });
        }
      }
      if (data?.today) setTodayDate(data.today);
      if (typeof data?.eveningQueueActive === "boolean") {
        setEveningQueueActive(data.eveningQueueActive);
      }
      const list = Array.isArray(data?.appointments) ? data.appointments : [];
      setAppointments(
        list.map((a: TodayAppointment) => ({
          ...a,
          status: a.status === "confirmed" ? "pending" : a.status,
        }))
      );
    } catch (err: any) {
      if (err?.name === "AbortError") return;
      setError(
        err?.name === "TimeoutError"
          ? "Request timed out while loading appointments. Please retry."
          : err?.message || "Failed to load appointments."
      );
    } finally {
      if (fetchAbortRef.current === controller) {
        fetchAbortRef.current = null;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [selectedDate]);

  useEffect(() => {
    fetchAppointments(false, selectedDate);
    return () => {
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
        fetchAbortRef.current = null;
      }
    };
  }, [fetchAppointments, selectedDate]);

  // Real-time SSE sync with Doctor Portal & other admin tabs
  const selectedDateRef = useRef(selectedDate);
  selectedDateRef.current = selectedDate;
  const fetchAppointmentsRef = useRef(fetchAppointments);
  fetchAppointmentsRef.current = fetchAppointments;

  useEffect(() => {
    return subscribeSse(`${API}/appointments/stream`, {
      queue_updated: () => {
        fetchAppointmentsRef.current(true, selectedDateRef.current);
      },
    });
  }, []);

  // Keyboard shortcut: `/` to focus search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/") return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const matchesSearch = useCallback(
    (appt: TodayAppointment) => {
      const q = searchQuery.trim().toLowerCase();
      if (!q) return true;
      const name = (appt.patientName || "").toLowerCase();
      const pid = (appt.patientCode || "").toLowerCase();
      const tok = (getDisplayToken(appt) || "").toLowerCase();
      const rawTok = appt.tokenNumber != null ? String(appt.tokenNumber) : "";
      const phone = (appt.patientPhone || "").toLowerCase();
      return (
        name.includes(q) ||
        pid.includes(q) ||
        tok.includes(q) ||
        rawTok.includes(q) ||
        phone.includes(q)
      );
    },
    [searchQuery]
  );

  // Appointments matching search (used for session counts)
  const searchMatched = useMemo(
    () => appointments.filter(matchesSearch),
    [appointments, matchesSearch]
  );

  const sessionCounts = useMemo(() => {
    let morning = 0;
    let evening = 0;
    for (const a of appointments) {
      if (a.status === "cancelled") continue;
      const s = getSessionForAppointment(a);
      if (s === "morning") morning += 1;
      else if (s === "evening") evening += 1;
    }
    return {
      all: morning + evening,
      morning,
      evening,
    };
  }, [appointments]);

  // Appointments matching search + session (used for status counts)
  const sessionAndSearchMatched = useMemo(() => {
    if (sessionFilter === "all") return searchMatched;
    return searchMatched.filter((a) => getSessionForAppointment(a) === sessionFilter);
  }, [searchMatched, sessionFilter]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      all: sessionAndSearchMatched.length,
      pending: 0,
      in_queue: 0,
      in_progress: 0,
      completed: 0,
      cancelled: 0,
    };
    for (const a of sessionAndSearchMatched) {
      const st = normalizeAppointmentStatus(a.status) as StatusFilter;
      if (st in counts && st !== "all") {
        counts[st] += 1;
      }
    }
    return counts;
  }, [sessionAndSearchMatched]);

  // Auto-check every 60s when viewing today before Evening queue activates (e.g. crossing Morning end time)
  useEffect(() => {
    if (selectedDate !== todayDate || eveningQueueActive) return;
    const timer = setInterval(() => {
      fetchAppointments(true, selectedDate);
    }, 60_000);
    return () => clearInterval(timer);
  }, [selectedDate, todayDate, eveningQueueActive, fetchAppointments]);

  const filteredAppointments = useMemo(() => {
    const base =
      statusFilter === "all"
        ? sessionAndSearchMatched
        : sessionAndSearchMatched.filter((a) => {
            const norm = normalizeAppointmentStatus(a.status);
            const lifecycleStatus =
              norm === "confirmed" ||
              norm === "rescheduled" ||
              norm === "reschedule_proposed" ||
              norm === "reschedule_accepted"
                ? "pending"
                : norm;
            return lifecycleStatus === statusFilter;
          });
    return [...base].sort((a, b) => {
      const reschedTop = compareRescheduledPriority(a, b);
      if (reschedTop !== 0) return reschedTop;
      const primary = compareAppointmentsByStatusAndDate(a.status, a.date, b.status, b.date);
      if (primary !== 0) return primary;
      if (sessionFilter === "all") {
        const sessA = getSessionForAppointment(a) === "evening" ? 1 : 0;
        const sessB = getSessionForAppointment(b) === "evening" ? 1 : 0;
        if (sessA !== sessB) return sessA - sessB;
      }
      const priority = Number(b.rescheduleChosen === "priority") - Number(a.rescheduleChosen === "priority");
      if (priority) return priority;
      const tokA = a.tokenNumber ?? (getDisplayToken(a) ? parseInt(getDisplayToken(a)!, 10) : 999999);
      const tokB = b.tokenNumber ?? (getDisplayToken(b) ? parseInt(getDisplayToken(b)!, 10) : 999999);
      if (!isNaN(tokA) && !isNaN(tokB) && tokA !== tokB) return tokA - tokB;
      return a.id - b.id;
    });
  }, [sessionAndSearchMatched, statusFilter, sessionFilter]);

  const pendingAppointments = useMemo(
    () => appointments.filter((a) => a.status === "pending"),
    [appointments]
  );

  const getISTMinutes = useCallback(() => {
    const [hh, mm] = new Date()
      .toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour12: false, hour: "2-digit", minute: "2-digit" })
      .split(":")
      .map(Number);
    return (hh || 0) * 60 + (mm || 0);
  }, []);

  const isMorningEndedForDate = useCallback(
    (dateStr: string) => dateStr === todayDate && getISTMinutes() >= 13 * 60 + 30,
    [todayDate, getISTMinutes]
  );

  const isEveningEndedForDate = useCallback(
    (dateStr: string) => dateStr === todayDate && getISTMinutes() >= 22 * 60,
    [todayDate, getISTMinutes]
  );

  const loadRescheduleSlots = useCallback(async (dateStr: string) => {
    if (!dateStr) return;
    setLoadingRescheduleSlots(true);
    const morningEnded = isMorningEndedForDate(dateStr);
    const eveningEnded = isEveningEndedForDate(dateStr);
    try {
      const res = await fetch(`${BASE}/api/appointments/offline/slots-status?date=${encodeURIComponent(dateStr)}`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        const isSunday = new Date(dateStr + "T12:00:00+05:30").getDay() === 0;
        const sundayHasSlots = !isSunday || Boolean(data.hasCreatedSundaySlots);
        const defM = getDefaultOfflineSession(dateStr, "morning");
        const defE = getDefaultOfflineSession(dateStr, "evening");
        const m = data.morning ?? defM;
        const e = data.evening ?? defE;
        const morningAvailable = sundayHasSlots && !morningEnded && Boolean(m.isAvailable && !m.isExceeded && (m.remaining ?? 0) > 0 && m.label !== "Closed" && m.label !== "Closed on Sunday" && m.label !== "Blocked");
        const eveningAvailable = sundayHasSlots && !eveningEnded && Boolean(e.isAvailable && !e.isExceeded && (e.remaining ?? 0) > 0 && e.label !== "Closed" && e.label !== "Closed on Sunday" && e.label !== "Blocked");
        setRescheduleSlots({
          morning: {
            label: (m.label || defM.label).replace(/\s*-\s*/g, " – "),
            isAvailable: morningAvailable,
            remaining: sundayHasSlots && typeof m.remaining === "number" ? m.remaining : 0,
            schedulingType: m.schedulingType || data.schedulingType,
          },
          evening: {
            label: (e.label || defE.label).replace(/\s*-\s*/g, " – "),
            isAvailable: eveningAvailable,
            remaining: sundayHasSlots && typeof e.remaining === "number" ? e.remaining : 0,
            schedulingType: e.schedulingType || data.schedulingType,
          },
        });
      } else {
        setRescheduleSlots(null);
      }
    } catch {
      setRescheduleSlots(null);
    } finally {
      setLoadingRescheduleSlots(false);
    }
  }, [isMorningEndedForDate, isEveningEndedForDate]);

  const openBulkRescheduleModal = () => {
    setSelectedRescheduleIds(pendingAppointments.map((a) => a.id));
    setRescheduleTargetDate("");
    setRescheduleTargetSession(null);
    setRescheduleSlots(null);
    setRescheduleSearch("");
    setRescheduleError("");
    setBulkRescheduleOpen(true);
  };

  const toggleRescheduleId = (id: number) => {
    setSelectedRescheduleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleBulkRescheduleSave = async () => {
    if (reschedulingBulk) return;
    if (selectedRescheduleIds.length === 0) {
      setRescheduleError("Please select at least one pending patient.");
      return;
    }
    if (!rescheduleTargetDate || rescheduleTargetDate < todayDate) {
      setRescheduleError("Please select today or an upcoming date.");
      return;
    }
    if (
      rescheduleSlots &&
      !rescheduleSlots.morning.isAvailable &&
      !rescheduleSlots.evening.isAvailable
    ) {
      setRescheduleError("No consultation sessions available for this date.");
      return;
    }
    if (!rescheduleTargetSession) {
      setRescheduleError("Please select a consultation session.");
      return;
    }
    if (rescheduleTargetSession === "morning" && isMorningEndedForDate(rescheduleTargetDate)) {
      setRescheduleError("Morning session (10:00 AM – 1:30 PM) has already ended for today. Please select Evening or a future date.");
      return;
    }
    if (rescheduleTargetSession === "evening" && isEveningEndedForDate(rescheduleTargetDate)) {
      setRescheduleError("Evening session (6:00 PM – 10:00 PM) has already ended for today. Please select a future date.");
      return;
    }

    setRescheduleError("");
    setReschedulingBulk(true);
    try {
      const slotLabel =
        rescheduleTargetSession === "morning"
          ? rescheduleSlots?.morning.label || "10:00 AM – 01:30 PM"
          : rescheduleSlots?.evening.label || "06:00 PM – 10:00 PM";

      const res = await fetch(`${API}/appointments/bulk-reschedule`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appointmentIds: selectedRescheduleIds,
          date: rescheduleTargetDate,
          sessionName: rescheduleTargetSession,
          timeSlot: slotLabel,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to reschedule appointments.");
      setBulkRescheduleOpen(false);
      await fetchAppointments(true, selectedDate);
      toast({
        title: "Appointments rescheduled",
        description: `${data.count || selectedRescheduleIds.length} appointment(s) moved to ${rescheduleTargetDate} (${rescheduleTargetSession}) and prioritized first.`,
      });
    } catch (err: any) {
      setRescheduleError(err?.message || "Failed to reschedule appointments.");
    } finally {
      setReschedulingBulk(false);
    }
  };

  const showErrorToast = useCallback(
    (title: string, description: string) => {
      toast({
        variant: "default",
        className:
          "bg-[#FFFFFF] text-[#222222] border border-[#E5E7EB] rounded-[11px] shadow-[0_6px_20px_rgba(15,23,42,0.08)] p-4 pr-8",
        title,
        description: (
          <span className="inline-flex items-start gap-2 text-xs text-[#222222]/85">
            <AlertCircle size={14} className="text-black shrink-0 mt-0.5" />
            <span>{description}</span>
          </span>
        ),
      });
    },
    [toast]
  );

  const handleCancelConfirm = async () => {
    if (!cancelTarget || updatingId === cancelTarget.id) return;
    setUpdatingId(cancelTarget.id);
    try {
      const res = await fetch(`${API}/appointments/${cancelTarget.id}/cancel`, {
        method: "PATCH",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to cancel appointment.");
      setCancelTarget(null);
      await fetchAppointments(true, selectedDate);
      toast({
        title: "Appointment cancelled",
        description: `${cancelTarget.patientName}'s appointment has been cancelled.`,
      });
    } catch (err: any) {
      showErrorToast("Cancel failed", err?.message || "Could not cancel appointment.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleMarkPaid = async (apptId: number, mode: "cash" | "upi") => {
    if (updatingId === apptId) return;
    setUpdatingId(apptId);
    try {
      const res = await fetch(`${API}/appointments/${apptId}/pay`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to record payment.");
      setPayModalAppt(null);
      await fetchAppointments(true, selectedDate);
      toast({
        title: "Payment recorded",
        description: `Marked as Paid via ${mode.toUpperCase()}. Queue entry happens automatically when a slot is available.`,
      });
    } catch (err: any) {
      showErrorToast("Payment failed", err?.message || "Could not record payment.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleSendToDoctor = async (apptId: number) => {
    if (updatingId === apptId) return;
    setUpdatingId(apptId);
    try {
      const res = await fetch(`${API}/appointments/${apptId}/send-to-doctor`, {
        method: "PATCH",
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || "Failed to send patient to doctor.");
      await fetchAppointments(true, selectedDate);
      toast({
        title: "Sent to Doctor",
        description: "Patient is now In Progress in the Doctor Portal.",
      });
    } catch (err: any) {
      showErrorToast("Action failed", err?.message || "Could not send patient to doctor.");
    } finally {
      setUpdatingId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await fetch(`${API}/appointments/${deleteTarget.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.message || "Failed to delete appointment.");
      }
      setDeleteTarget(null);
      await fetchAppointments(true, selectedDate);
      toast({ title: "Appointment deleted" });
    } catch (err: any) {
      showErrorToast("Delete failed", err?.message || "Could not delete appointment.");
    } finally {
      setDeleting(false);
    }
  };

  const hasActiveFilters =
    searchQuery.trim() !== "" || sessionFilter !== "all" || statusFilter !== "all";

  return (
    <InHouseAdminLayout>
      <div className="space-y-5">
        {/* Breadcrumb + Header Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-[28px] font-bold text-[#1E293B] tracking-tight leading-tight">
              {selectedDate === todayDate ? "Today's Appointments" : "Appointments"}
            </h1>
            <p className="text-xs sm:text-sm text-[#64748B] mt-1">
              {formatLongISTDate(selectedDate)} &bull; {appointments.length}{" "}
              {appointments.length === 1 ? "appointment" : "appointments"}
            </p>
          </div>

          <div className="flex items-center gap-2.5 self-start sm:self-auto flex-wrap">
            {/* Date Selection before Refresh */}
            <div className="inline-flex items-center gap-1.5 bg-white px-3 h-10 rounded-full border border-[#E5E2DC]">
              <Calendar size={14} className="text-[#64748B] shrink-0" />
              <input
                type="date"
                aria-label="Select appointment date"
                value={selectedDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedDate(val || todayDate);
                  setStatusFilter("all");
                }}
                className="text-xs font-semibold text-[#1E293B] bg-transparent border-0 outline-none cursor-pointer"
              />
              {selectedDate !== todayDate && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDate(todayDate);
                    setStatusFilter("all");
                  }}
                  className="text-[11px] font-bold text-[#D95B2F] hover:underline pl-1 cursor-pointer"
                >
                  Today
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => fetchAppointments(true, selectedDate)}
              disabled={refreshing}
              title="Refresh appointments"
              className="w-10 h-10 rounded-full bg-white border border-[#E5E2DC] text-[#475569] hover:text-[#1E293B] hover:bg-[#FAF9F6] flex items-center justify-center transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw size={15} className={cn(refreshing && "animate-spin")} />
            </button>

            <button
              type="button"
              onClick={() => navigate("/inhouseadmin/offline-register")}
              className="inline-flex items-center gap-2 bg-[#D95B2F] hover:bg-[#c04e26] text-white text-sm font-semibold px-5 py-2.5 rounded-full shadow-[0_6px_18px_rgba(217,91,47,0.28)] transition-all cursor-pointer"
            >
              <Plus size={16} />
              Create New Token
            </button>
          </div>
        </div>

        {/* Search & Session Filter Row */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search
              size={15}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-[#94A3B8] pointer-events-none"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name, patient ID, token or phone"
              className="w-full h-11 pl-10 pr-12 rounded-full bg-white border border-[#E5E2DC] text-sm text-[#1E293B] placeholder:text-[#94A3B8] outline-none focus:border-[#D95B2F]/60 focus:ring-2 focus:ring-[#D95B2F]/10 transition-all"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#334155] p-1 cursor-pointer"
              >
                <X size={14} />
              </button>
            ) : (
              <kbd className="absolute right-3.5 top-1/2 -translate-y-1/2 bg-[#F8F7F4] border border-[#E5E2DC] text-[#64748B] text-[11px] font-mono px-2 py-0.5 rounded-md pointer-events-none">
                /
              </kbd>
            )}
          </div>

          {/* Session Segmented Filter */}
          <div className="inline-flex flex-wrap items-center gap-1 bg-[#EFECE6]/80 p-1 rounded-full border border-[#E5E2DC] self-start lg:self-auto">
            <button
              type="button"
              onClick={() => setSessionFilter("all")}
              className={cn(
                "inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer",
                sessionFilter === "all"
                  ? "bg-white text-[#1E293B] font-semibold shadow-xs"
                  : "text-[#475569] hover:text-[#1E293B]"
              )}
            >
              <span>All</span>
              <span
                className={cn(
                  "text-[11px] px-1.5 py-0.5 rounded-full font-bold",
                  sessionFilter === "all"
                    ? "bg-[#FDF2EE] text-[#D95B2F]"
                    : "bg-white/70 text-[#64748B]"
                )}
              >
                {sessionCapacity ? `${sessionCounts.all}/${sessionCapacity.morning + sessionCapacity.evening}` : sessionCounts.all}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSessionFilter("morning")}
              className={cn(
                "inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer",
                sessionFilter === "morning"
                  ? "bg-white text-[#1E293B] font-semibold shadow-xs"
                  : "text-[#475569] hover:text-[#1E293B]"
              )}
            >
              <Sun size={13} className="text-[#64748B]" />
              <span>Morning session</span>
              <span
                className={cn(
                  "text-[11px] px-1.5 py-0.5 rounded-full font-bold",
                  sessionFilter === "morning"
                    ? "bg-[#FDF2EE] text-[#D95B2F]"
                    : "bg-white/70 text-[#64748B]"
                )}
              >
                {sessionCapacity ? `${sessionCounts.morning}/${sessionCapacity.morning}` : sessionCounts.morning}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSessionFilter("evening")}
              className={cn(
                "inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer",
                sessionFilter === "evening"
                  ? "bg-white text-[#1E293B] font-semibold shadow-xs"
                  : "text-[#475569] hover:text-[#1E293B]"
              )}
            >
              <Moon size={13} className="text-[#64748B]" />
              <span>Evening session</span>
              <span
                className={cn(
                  "text-[11px] px-1.5 py-0.5 rounded-full font-bold",
                  sessionFilter === "evening"
                    ? "bg-[#FDF2EE] text-[#D95B2F]"
                    : "bg-white/70 text-[#64748B]"
                )}
              >
                {sessionCapacity ? `${sessionCounts.evening}/${sessionCapacity.evening}` : sessionCounts.evening}
              </span>
            </button>
          </div>
        </div>

        {/* Status Filter Pills + Right-Side Reschedule Button */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {STATUS_FILTER_TABS.map((tab) => {
              const active = statusFilter === tab.key;
              const count = statusCounts[tab.key];
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusFilter(tab.key)}
                  className={cn(
                    "inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer",
                    active
                      ? "bg-[#D95B2F] text-white shadow-[0_4px_12px_rgba(217,91,47,0.28)]"
                      : "bg-white text-[#334155] border border-[#E5E2DC] hover:bg-[#FAF9F6]"
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      "text-[11px] px-1.5 py-0.5 rounded-full font-bold leading-none",
                      active
                        ? "bg-white/20 text-white"
                        : "bg-[#F3F0EA] text-[#64748B]"
                    )}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={openBulkRescheduleModal}
            className="inline-flex items-center gap-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold px-4 py-2 rounded-full shadow-xs transition-colors cursor-pointer"
          >
            <CalendarClock size={13} />
            <span>Reschedule</span>
            {pendingAppointments.length > 0 && (
              <span className="bg-white/25 text-white text-[11px] px-1.5 py-0.5 rounded-full leading-none">
                {pendingAppointments.length}
              </span>
            )}
          </button>
        </div>

        {/* Error State */}
        {error && (
          <div className="bg-[#FFFFFF] border border-[#E5E7EB] rounded-[11px] shadow-[0_6px_20px_rgba(15,23,42,0.06)] p-4 flex items-center justify-between gap-4 text-sm text-[#222222]">
            <div className="flex items-center gap-2.5">
              <AlertCircle size={16} className="text-[#DC2626] shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              disabled={loading || refreshing}
              onClick={() => fetchAppointments(false, selectedDate)}
              className="px-3.5 py-1.5 rounded-lg bg-[#1E293B] hover:bg-[#0F172A] text-white text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
            >
              {(loading || refreshing) && <Loader2 size={12} className="animate-spin" />}
              Retry
            </button>
          </div>
        )}

        {/* Table Card */}
        {!error && (
        <div className="bg-white rounded-2xl border border-[#EAE6DF] shadow-xs overflow-hidden">
          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center gap-3 text-[#64748B]">
              <Loader2 className="w-7 h-7 animate-spin text-[#D95B2F]" />
              <p className="text-sm font-medium">
                Loading appointments...
              </p>
            </div>
          ) : filteredAppointments.length === 0 ? (
            <div className="py-16 px-4 text-center">
              <p className="text-base font-semibold text-[#1E293B]">
                {appointments.length === 0
                  ? `No appointments scheduled for ${selectedDate === todayDate ? "today" : selectedDate}`
                  : "No appointments match your filters"}
              </p>
              <p className="text-xs text-[#64748B] mt-1">
                {appointments.length === 0
                  ? "Use Create New Token to book a walk-in or advance appointment."
                  : "Try clearing the search query or switching session/status filters."}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setSessionFilter("all");
                    setStatusFilter("all");
                  }}
                  className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#FDF2EE] text-[#D95B2F] text-xs font-semibold hover:bg-[#FAE4DC] transition-colors cursor-pointer"
                >
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#EFECE6] text-[12px] font-semibold text-[#64748B] bg-[#FCFBFA]">
                    <th className="py-3.5 px-5 whitespace-nowrap">Patient ID</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Token</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Name</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Session</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Phone</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Payment</th>
                    <th className="py-3.5 px-4 whitespace-nowrap">Status</th>
                    <th className="py-3.5 px-5 whitespace-nowrap text-left">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3F0EA] text-sm">
                  {filteredAppointments.map((appt) => {
                    const token = getDisplayToken(appt);
                    const session = getSessionForAppointment(appt);
                    const isPaid = appt.paymentStatus === "paid";
                    const normalizedStatus = normalizeAppointmentStatus(appt.status);
                    const displayStatus =
                      normalizedStatus === "confirmed" ||
                      normalizedStatus === "rescheduled" ||
                      normalizedStatus === "reschedule_proposed" ||
                      normalizedStatus === "reschedule_accepted"
                        ? "pending"
                        : normalizedStatus;
                    const stStyle = STATUS_PILL_STYLES[displayStatus] || {
                      bg: "bg-slate-100 text-slate-700 border-slate-200",
                    };
                    const statusLabel = STATUS_LABELS[displayStatus] || displayStatus;
                    const isRescheduled =
                      appt.rescheduleChosen === "priority" ||
                      appt.status === "rescheduled" ||
                      appt.status === "reschedule_proposed" ||
                      appt.status === "reschedule_accepted" ||
                      Boolean(appt.rescheduleChosen);
                    const isUpdating = updatingId === appt.id;
                    return (
                      <tr
                        key={appt.id}
                        className="hover:bg-[#FAF9F6]/70 transition-colors"
                      >
                        {/* Patient ID */}
                        <td className="py-3.5 px-5 whitespace-nowrap">
                          <span className="inline-block bg-[#FDF2EE] text-[#D95B2F] font-mono font-semibold text-xs px-2.5 py-1 rounded-full">
                            {appt.patientCode || "—"}
                          </span>
                        </td>

                        {/* Token */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          {token ? (
                            <span className="inline-block bg-[#FEF7E6] text-[#B45309] border border-[#FDE68A] font-mono font-semibold text-xs px-2.5 py-1 rounded-full">
                              {token}
                            </span>
                          ) : (
                            <span className="text-xs text-[#94A3B8]">—</span>
                          )}
                        </td>

                        {/* Name */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span className="font-semibold text-[#1E293B] text-sm">
                            {appt.patientName}
                          </span>
                          {isRescheduled && (
                            <span className="ml-2 inline-flex items-center rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-semibold text-orange-700 border border-orange-200">
                              Rescheduled
                            </span>
                          )}
                          {appt.isCompanion && (
                            <span className="ml-2 inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 border border-indigo-200">
                              Companion
                            </span>
                          )}
                        </td>

                        {/* Session */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <div>
                            <div className="text-xs font-medium text-[#1E293B]">
                              {session === "morning"
                                ? "Morning session"
                                : session === "evening"
                                ? "Evening session"
                                : "Consultation"}
                            </div>
                            <div className="text-[11px] text-[#64748B] mt-0.5">
                              {appt.timeSlot || ""}
                            </div>
                          </div>
                        </td>
                        {/* Phone */}
                        <td className="py-3.5 px-4 whitespace-nowrap text-xs font-mono text-[#475569]">
                          {appt.patientPhone || "N/A"}
                        </td>

                        {/* Payment */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border",
                              isPaid
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : "bg-amber-50 text-amber-800 border-amber-200"
                            )}
                          >
                            {isPaid ? "Paid" : "Unpaid"}
                          </span>
                        </td>

                        {/* Status Badge (Read-only, no colored dot) */}
                        <td className="py-3.5 px-4 whitespace-nowrap">
                          <span
                            className={cn(
                              "inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold border",
                              stStyle.bg
                            )}
                          >
                            {statusLabel}
                          </span>
                        </td>

                        {/* Actions (Dynamic workflow buttons) */}
                        <td className="py-3.5 px-5 whitespace-nowrap text-left">
                          <div className="inline-flex items-center justify-start gap-2">
                            {["pending", "confirmed", "booked", "rescheduled"].includes(displayStatus) && !isPaid && (
                              <>
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => {
                                    setSelectedPayMode("cash");
                                    setPayModalAppt(appt);
                                  }}
                                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-xs font-bold px-3 py-1.5 rounded-full transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  <Banknote size={12} />
                                  Mark as Paid
                                </button>
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => setCancelTarget(appt)}
                                  className="inline-flex items-center gap-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-full transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  <XCircle size={12} />
                                  Cancel
                                </button>
                              </>
                            )}

                            {displayStatus === "pending" && isPaid && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setReceiptAppt(appt)}
                                  className="inline-flex items-center gap-1.5 bg-[#16382B] hover:bg-[#10291F] text-white text-xs font-semibold px-3 py-1.5 rounded-full transition-colors cursor-pointer"
                                >
                                  <Printer size={13} />
                                  Print Receipt
                                </button>
                              </>
                            )}

                            {appt.status === "in_queue" && isPaid && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setReceiptAppt(appt)}
                                  className="inline-flex items-center gap-1.5 bg-[#16382B] hover:bg-[#10291F] text-white text-xs font-semibold px-3 py-1.5 rounded-full transition-colors cursor-pointer"
                                >
                                  <Printer size={13} />
                                  Print Receipt
                                </button>
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => handleSendToDoctor(appt.id)}
                                  className="inline-flex items-center gap-1.5 bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-semibold px-3.5 py-1.5 rounded-full transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {isUpdating ? (
                                    <Loader2 size={13} className="animate-spin" />
                                  ) : (
                                    <Send size={13} />
                                  )}
                                  Consult Doctor
                                </button>
                              </>
                            )}

                            {appt.status === "in_progress" && (
                              <>
                                {appt.isCompanion && !isPaid && (
                                  <button
                                    type="button"
                                    disabled={isUpdating}
                                    onClick={() => {
                                      setSelectedPayMode("cash");
                                      setPayModalAppt(appt);
                                    }}
                                    className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-xs font-bold px-3 py-1.5 rounded-full transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                                  >
                                    <Banknote size={12} />
                                    Mark as Paid
                                  </button>
                                )}
                                {appt.isCompanion && isPaid && (
                                  <button
                                    type="button"
                                    onClick={() => setReceiptAppt(appt)}
                                    className="inline-flex items-center gap-1.5 bg-[#16382B] hover:bg-[#10291F] text-white text-xs font-semibold px-3 py-1.5 rounded-full transition-colors cursor-pointer"
                                  >
                                    <Printer size={13} />
                                    Print Receipt
                                  </button>
                                )}
                                <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-orange-50 text-[#D95B2F] border border-orange-200">
                                  With Doctor
                                </span>
                              </>
                            )}

                            {appt.status === "completed" && isPaid && (
                              <button
                                type="button"
                                onClick={() => setReceiptAppt(appt)}
                                className="inline-flex items-center gap-1.5 bg-[#16382B] hover:bg-[#10291F] text-white text-xs font-semibold px-3.5 py-1.5 rounded-full transition-colors cursor-pointer"
                              >
                                <Printer size={13} />
                                Print Receipt
                              </button>
                            )}

                            {appt.status === "completed" && !isPaid && (
                              appt.isCompanion ? (
                                <button
                                  type="button"
                                  disabled={isUpdating}
                                  onClick={() => {
                                    setSelectedPayMode("cash");
                                    setPayModalAppt(appt);
                                  }}
                                  className="inline-flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-xs font-bold px-3 py-1.5 rounded-full transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  <Banknote size={12} />
                                  Mark as Paid
                                </button>
                              ) : (
                                <span className="text-xs text-[#64748B] font-medium">Completed</span>
                              )
                            )}

                            {appt.status === "cancelled" && (
                              <span className="text-xs text-[#94A3B8]">—</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Table Footer */}
          {!loading && (
            <div className="px-5 py-3 border-t border-[#EFECE6] bg-[#FCFBFA] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#64748B]">
              <span>
                Showing {filteredAppointments.length} of {appointments.length} appointments
              </span>
              <span>
                Tip: press <kbd className="px-1.5 py-0.5 rounded bg-white border border-[#E5E2DC] font-mono text-[11px]">/</kbd> to search
              </span>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Record Payment Modal (Matches Admin Portal UI) */}
      {payModalAppt && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm p-6">
            <h3 className="font-sans font-bold text-lg text-[#1E293B] mb-1">Record Payment</h3>
            <p className="text-[#64748B] text-sm mb-6">
              {payModalAppt.patientName} &middot; {payModalAppt.date} {payModalAppt.timeSlot}
            </p>
            <div className="grid grid-cols-2 gap-3 mb-6">
              {(["cash", "upi"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={updatingId === payModalAppt.id}
                  onClick={() => setSelectedPayMode(m)}
                  className={cn(
                    "py-4 rounded-2xl border-2 font-semibold flex flex-col items-center gap-2 transition-all cursor-pointer",
                    selectedPayMode === m
                      ? "border-primary bg-primary/5 text-primary"
                      : "border-[#E5E2DC] text-[#64748B] hover:border-primary/30"
                  )}
                >
                  {m === "cash" ? <Banknote size={22} /> : <Smartphone size={22} />}
                  <span className="text-sm">{m === "cash" ? "Cash" : "UPI"}</span>
                </button>
              ))}
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setPayModalAppt(null)}
                disabled={updatingId === payModalAppt.id}
                className="flex-1 py-3 border border-[#E5E2DC] rounded-xl text-sm font-semibold text-[#64748B] hover:bg-[#FAF9F6] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={updatingId === payModalAppt.id}
                onClick={() => handleMarkPaid(payModalAppt.id, selectedPayMode)}
                className="flex-1 py-3 bg-[#D95B2F] hover:bg-[#D95B2F]/90 text-white rounded-xl text-sm font-bold disabled:opacity-60 cursor-pointer"
              >
                {updatingId === payModalAppt.id ? "..." : "Confirm Payment"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receipt Modal */}
      {receiptAppt && (
        <OfflineReceiptModal
          appt={receiptAppt}
          onClose={() => setReceiptAppt(null)}
          fetchAppointmentUrl={(id) => `${API}/appointments/${id}`}
        />
      )}

      {/* Details Modal */}
      {detailAppt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-[#EAE6DF] shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#F3F0EA] pb-3">
              <div>
                <h3 className="text-base font-bold text-[#1E293B]">Appointment Details</h3>
                <p className="text-xs text-[#64748B]">
                  {detailAppt.patientCode || "—"} &bull; Token {getDisplayToken(detailAppt) || "—"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailAppt(null)}
                className="text-[#94A3B8] hover:text-[#334155] p-1 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex justify-between gap-4">
                <span className="text-[#64748B] font-medium">Patient Name</span>
                <span className="font-semibold text-[#1E293B] text-right">{detailAppt.patientName}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#64748B] font-medium">Phone</span>
                <span className="font-mono text-[#1E293B]">{detailAppt.patientPhone}</span>
              </div>
              {detailAppt.patientEmail && (
                <div className="flex justify-between gap-4">
                  <span className="text-[#64748B] font-medium">Email</span>
                  <span className="text-[#1E293B] text-right break-all">{detailAppt.patientEmail}</span>
                </div>
              )}
              {detailAppt.age != null && (
                <div className="flex justify-between gap-4">
                  <span className="text-[#64748B] font-medium">Age / Gender</span>
                  <span className="text-[#1E293B]">
                    {detailAppt.age} yrs {detailAppt.gender ? `/ ${detailAppt.gender}` : ""}
                  </span>
                </div>
              )}
              {detailAppt.address && (
                <div className="flex justify-between gap-4">
                  <span className="text-[#64748B] font-medium">Address</span>
                  <span className="text-[#1E293B] text-right">{detailAppt.address}</span>
                </div>
              )}
              <div className="flex justify-between gap-4">
                <span className="text-[#64748B] font-medium">Slot</span>
                <span className="text-[#1E293B]">{detailAppt.timeSlot}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#64748B] font-medium">Payment</span>
                <span className="font-semibold text-[#1E293B]">
                  {detailAppt.paymentStatus === "paid"
                    ? `Paid (${detailAppt.paymentThrough || detailAppt.paymentMode?.toUpperCase() || "UPI"})`
                    : "Unpaid"}
                </span>
              </div>
              {detailAppt.reason && (
                <div className="pt-2 border-t border-[#F3F0EA]">
                  <span className="text-[#64748B] font-medium block mb-1">Reason</span>
                  <p className="text-[#1E293B]">{detailAppt.reason}</p>
                </div>
              )}
              {detailAppt.notes && (
                <div className="pt-2 border-t border-[#F3F0EA]">
                  <span className="text-[#64748B] font-medium block mb-1">Notes</span>
                  <p className="text-[#1E293B]">{detailAppt.notes}</p>
                </div>
              )}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setDetailAppt(null)}
                className="px-4 py-2 rounded-xl border border-[#E5E2DC] text-xs font-semibold text-[#475569] hover:bg-[#FAF9F6] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Reschedule Modal (In-House Admin only) */}
      {bulkRescheduleOpen && (() => {
        const filteredPending = pendingAppointments.filter((a) => {
          const q = rescheduleSearch.trim().toLowerCase();
          if (!q) return true;
          return (
            (a.patientName || "").toLowerCase().includes(q) ||
            (a.patientPhone || "").toLowerCase().includes(q)
          );
        });
        const allSelected =
          pendingAppointments.length > 0 && selectedRescheduleIds.length === pendingAppointments.length;
        const morningDisabled =
          isMorningEndedForDate(rescheduleTargetDate) ||
          (rescheduleSlots ? !rescheduleSlots.morning.isAvailable : false);
        const eveningDisabled =
          isEveningEndedForDate(rescheduleTargetDate) ||
          (rescheduleSlots ? !rescheduleSlots.evening.isAvailable : false);
        const morningTimeLabel = rescheduleSlots?.morning.label || "10:00 AM – 01:30 PM";
        const eveningTimeLabel = rescheduleSlots?.evening.label || "06:00 PM – 10:00 PM";
        const selectedSessionTimeLabel =
          rescheduleTargetSession === "morning" ? morningTimeLabel : eveningTimeLabel;
        const formattedTargetDate = rescheduleTargetDate
          ? new Date(rescheduleTargetDate + "T00:00:00+05:30").toLocaleDateString("en-GB", {
              day: "2-digit",
              month: "short",
              year: "numeric",
            })
          : "Select date";

        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4">
          <div className="relative bg-white rounded-3xl border border-[#EAE6DF] shadow-2xl w-full max-w-3xl p-6 max-h-[90vh] flex flex-col">
            <button
              type="button"
              onClick={() => setBulkRescheduleOpen(false)}
              disabled={reschedulingBulk}
              aria-label="Close reschedule dialog"
              className="absolute top-5 right-5 p-1.5 rounded-full text-[#64748B] hover:text-[#1E293B] hover:bg-gray-100 transition-colors cursor-pointer"
            >
              <X size={20} />
            </button>

            {/* Header */}
            <div className="flex items-start gap-3.5 pr-8 mb-5">
              <div className="w-10 h-10 rounded-full bg-[#FDF2EE] border border-[#F8D8CC] text-[#D95B2F] flex items-center justify-center shrink-0 mt-0.5">
                <CalendarClock size={20} />
              </div>
              <div>
                <h3 className="font-sans font-bold text-lg text-[#1E293B] leading-snug">
                  Reschedule Pending Appointments
                </h3>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Select patients and choose a new date and time.
                </p>
              </div>
            </div>

            {rescheduleError && (
              <div className="mb-3 p-2.5 rounded-xl bg-white border border-gray-200 text-black text-xs font-medium">
                {rescheduleError}
              </div>
            )}

            <div className="overflow-y-auto pr-1 space-y-5 flex-1">
              {/* Selected Patients Card (NO tokens, NO Deselect All) */}
              <div className="rounded-2xl border border-[#EFECE6] overflow-hidden bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[#FDF2EE] border-b border-[#F5E1D8]">
                  <div className="flex items-center gap-2 text-xs font-bold text-[#1E293B]">
                    <Users size={15} className="text-[#D95B2F]" />
                    <span>Selected Patients ({selectedRescheduleIds.length})</span>
                  </div>
                  {pendingAppointments.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (allSelected) setSelectedRescheduleIds([]);
                        else setSelectedRescheduleIds(pendingAppointments.map((a) => a.id));
                      }}
                      className="flex items-center gap-2 text-xs font-semibold cursor-pointer"
                    >
                      <span className={allSelected ? "text-[#D95B2F] font-bold" : "text-[#475569]"}>
                        Select All
                      </span>
                      <span
                        className={cn(
                          "w-4 h-4 rounded flex items-center justify-center border transition-colors",
                          allSelected
                            ? "bg-[#D95B2F] border-[#D95B2F] text-white"
                            : "bg-white border-gray-300 text-transparent"
                        )}
                      >
                        <Check size={11} strokeWidth={3} />
                      </span>
                    </button>
                  )}
                </div>

                {/* Search Input */}
                <div className="p-2.5 border-b border-[#F3F0EA] bg-white">
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-[#E5E2DC] bg-[#FAF9F6]/60 focus-within:border-[#D95B2F] focus-within:bg-white transition-colors">
                    <Search size={14} className="text-[#94A3B8] shrink-0" />
                    <input
                      type="text"
                      value={rescheduleSearch}
                      onChange={(e) => setRescheduleSearch(e.target.value)}
                      placeholder="Search patient by name..."
                      className="w-full bg-transparent text-xs text-[#1E293B] placeholder:text-[#94A3B8] outline-none"
                    />
                  </div>
                </div>

                {/* Patient List (Checkbox, Name, Date • Time — NO token) */}
                {filteredPending.length === 0 ? (
                  <div className="p-5 text-center text-xs text-[#64748B]">
                    {pendingAppointments.length === 0
                      ? `No pending appointments found for ${selectedDate}.`
                      : "No patients match your search."}
                  </div>
                ) : (
                  <div className="max-h-36 overflow-y-auto divide-y divide-[#F3F0EA]">
                    {filteredPending.map((appt) => {
                      const checked = selectedRescheduleIds.includes(appt.id);
                      const sess = getSessionForAppointment(appt);
                      const apptDateLabel = appt.date
                        ? new Date(appt.date + "T00:00:00+05:30").toLocaleDateString("en-GB", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                          })
                        : "—";
                      const apptTimeLabel =
                        appt.timeSlot ||
                        (sess === "morning" ? "10:00 AM" : sess === "evening" ? "06:00 PM" : "—");
                      return (
                        <label
                          key={appt.id}
                          className={cn(
                            "flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors text-xs",
                            checked ? "bg-[#FDF2EE]/40" : "hover:bg-[#FAF9F6]"
                          )}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRescheduleId(appt.id)}
                              className="w-4 h-4 accent-[#D95B2F] rounded cursor-pointer shrink-0"
                            />
                            <span className="font-semibold text-[#1E293B] truncate">
                              {appt.patientName}
                            </span>
                          </div>
                          <span className="text-[#475569] whitespace-nowrap shrink-0">
                            {apptDateLabel} &bull; {apptTimeLabel}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2-Column Date Calendar + Available Consultation Sessions */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
                <div>
                  <label className="flex items-center gap-2 text-xs font-bold text-[#1E293B] mb-2.5">
                    <Calendar size={14} className="text-[#D95B2F]" />
                    <span>Select New Appointment Date</span>
                  </label>
                  <RescheduleCalendar
                    value={rescheduleTargetDate}
                    minDate={todayDate}
                    onChange={(val) => {
                      setRescheduleTargetDate(val);
                      setRescheduleTargetSession(null);
                      if (val) loadRescheduleSlots(val);
                    }}
                  />
                </div>

                <div>
                  <div className="flex items-center gap-2 text-xs font-bold text-[#1E293B] mb-2.5">
                    <Clock size={14} className="text-[#1E293B]" />
                    <span>
                      Available Consultation Sessions{" "}
                      {loadingRescheduleSlots && (
                        <span className="text-[11px] font-normal text-[#64748B]">(checking...)</span>
                      )}
                    </span>
                  </div>
                  {!rescheduleTargetDate ? (
                    <div className="p-4 rounded-2xl border border-[#E5E2DC] bg-[#FAF9F6] text-xs text-[#64748B] text-center">
                      Select a date on the calendar to view available sessions.
                    </div>
                  ) : morningDisabled && eveningDisabled ? (
                    <div className="p-4 rounded-2xl border border-[#E5E2DC] bg-[#FAF9F6] text-xs text-[#64748B] text-center">
                      No consultation sessions available for this date.
                    </div>
                  ) : (
                  <div className="space-y-2.5">
                    {/* Morning Session Card */}
                    {!morningDisabled && (
                    <button
                      type="button"
                      onClick={() => setRescheduleTargetSession("morning")}
                      className={cn(
                        "w-full text-left p-4 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3",
                        rescheduleTargetSession === "morning"
                          ? "border-[#D95B2F] bg-[#D95B2F] text-white shadow-sm"
                          : "border-[#E5E2DC] bg-white text-[#1E293B] hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                      )}
                    >
                      <div>
                        <div className={cn("text-sm font-bold", rescheduleTargetSession === "morning" ? "text-white" : "text-[#1E293B]")}>
                          {morningTimeLabel}
                        </div>
                        <div className={cn("text-xs mt-0.5", rescheduleTargetSession === "morning" ? "text-white/90" : "text-[#64748B]")}>
                          Morning Consultation
                        </div>
                      </div>
                      <span
                        className={cn(
                          "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                          rescheduleTargetSession === "morning"
                            ? "bg-white text-[#D95B2F]"
                            : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        )}
                      >
                        {(() => {
                          const rem = rescheduleSlots?.morning.remaining ?? 0;
                          const isTok = rescheduleSlots?.morning.schedulingType === "TOKEN_BASED";
                          return `${rem} ${rem === 1 ? (isTok ? "Token" : "Slot") : (isTok ? "Tokens" : "Slots")} Available`;
                        })()}
                      </span>
                    </button>
                    )}

                    {/* Evening Session Card */}
                    {!eveningDisabled && (
                    <button
                      type="button"
                      onClick={() => setRescheduleTargetSession("evening")}
                      className={cn(
                        "w-full text-left p-4 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3",
                        rescheduleTargetSession === "evening"
                          ? "border-[#D95B2F] bg-[#D95B2F] text-white shadow-sm"
                          : "border-[#E5E2DC] bg-white text-[#1E293B] hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                      )}
                    >
                      <div>
                        <div className={cn("text-sm font-bold", rescheduleTargetSession === "evening" ? "text-white" : "text-[#1E293B]")}>
                          {eveningTimeLabel}
                        </div>
                        <div className={cn("text-xs mt-0.5", rescheduleTargetSession === "evening" ? "text-white/90" : "text-[#64748B]")}>
                          Evening Consultation
                        </div>
                      </div>
                      <span
                        className={cn(
                          "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                          rescheduleTargetSession === "evening"
                            ? "bg-white text-[#D95B2F]"
                            : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        )}
                      >
                        {(() => {
                          const rem = rescheduleSlots?.evening.remaining ?? 0;
                          const isTok = rescheduleSlots?.evening.schedulingType === "TOKEN_BASED";
                          return `${rem} ${rem === 1 ? (isTok ? "Token" : "Slot") : (isTok ? "Tokens" : "Slots")} Available`;
                        })()}
                      </span>
                    </button>
                    )}
                  </div>
                  )}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-3 pt-4 mt-4 border-t border-[#F3F0EA]">
              <button
                type="button"
                onClick={() => setBulkRescheduleOpen(false)}
                disabled={reschedulingBulk}
                className="px-6 py-2.5 border border-[#E5E2DC] rounded-full text-xs font-semibold text-[#1E293B] bg-white hover:bg-[#FAF9F6] transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleBulkRescheduleSave}
                disabled={
                  reschedulingBulk ||
                  selectedRescheduleIds.length === 0 ||
                  !rescheduleTargetDate ||
                  !rescheduleTargetSession ||
                  (morningDisabled && eveningDisabled)
                }
                className="px-7 py-2.5 bg-[#EA580C] hover:bg-[#D95B2F] text-white rounded-full text-xs font-bold disabled:opacity-60 transition-colors shadow-sm cursor-pointer inline-flex items-center gap-1.5"
              >
                {reschedulingBulk && <Loader2 size={13} className="animate-spin" />}
                Reschedule
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Cancel Appointment Confirmation Modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4">
          <div className="relative bg-white rounded-2xl border border-[#EAE6DF] shadow-2xl w-full max-w-sm p-6 space-y-4">
            <button
              type="button"
              onClick={() => setCancelTarget(null)}
              disabled={updatingId === cancelTarget.id}
              aria-label="Close cancel dialog"
              className="absolute top-4 right-4 p-1.5 rounded-full text-[#64748B] hover:text-[#1E293B] hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              <X size={18} />
            </button>
            <div className="flex items-center gap-3 pr-8">
              <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <XCircle size={18} />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#1E293B]">Confirm</h3>
                <p className="text-xs text-[#64748B]">
                  {cancelTarget.patientName} &bull; {cancelTarget.patientCode || "—"}
                </p>
              </div>
            </div>
            <p className="text-sm text-[#475569]">
              Are you sure you want to cancel this appointment for{" "}
              <span className="font-semibold text-[#1E293B]">{cancelTarget.date}</span>?
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                disabled={updatingId === cancelTarget.id}
                className="px-4 py-2 rounded-xl border border-[#E5E2DC] text-xs font-semibold text-[#475569] hover:bg-[#FAF9F6] cursor-pointer"
              >
                Keep
              </button>
              <button
                type="button"
                onClick={handleCancelConfirm}
                disabled={updatingId === cancelTarget.id}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D95B2F] hover:bg-[#D95B2F]/90 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {updatingId === cancelTarget.id && <Loader2 size={13} className="animate-spin" />}
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4">
          <div className="relative bg-white rounded-2xl border border-[#EAE6DF] shadow-2xl w-full max-w-sm p-6 space-y-4">
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
              aria-label="Close delete dialog"
              className="absolute top-4 right-4 p-1.5 rounded-full text-[#64748B] hover:text-[#1E293B] hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
            >
              <X size={18} />
            </button>
            <div className="flex items-center gap-3 pr-8">
              <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 size={18} />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#1E293B]">Delete Appointment</h3>
                <p className="text-xs text-[#64748B]">This action cannot be undone.</p>
              </div>
            </div>
            <p className="text-sm text-[#475569]">
              Are you sure you want to delete the appointment for{" "}
              <span className="font-semibold text-[#1E293B]">{deleteTarget.patientName}</span>?
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="px-4 py-2 rounded-xl border border-[#E5E2DC] text-xs font-semibold text-[#475569] hover:bg-[#FAF9F6] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteConfirm}
                disabled={deleting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {deleting && <Loader2 size={13} className="animate-spin" />}
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </InHouseAdminLayout>
  );
}
