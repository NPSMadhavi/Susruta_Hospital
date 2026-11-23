import React, { useState, useEffect, useRef, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X, MapPin, Video, Calendar, Clock, ArrowRight, ArrowLeft,
  CheckCircle2, AlertCircle, Upload, FileText, Trash2,
  Loader2, Leaf, Phone, Ticket, ChevronDown,
} from "lucide-react";
import { formatToken } from "@/lib/token-utils";
import { patientApi } from "@/lib/patient-api";
import { dualSlotTime, isSlotExceeded, isOfflineSessionExceeded, getDefaultOfflineSession } from "@/lib/ist";
import { MedicalDocumentUploader } from "@/components/MedicalDocumentUploader";
import { useScrollLock } from "@/hooks/use-scroll-lock";
import {
  useListOpenMonths,
  useGetAvailability,
  useGetSlots,
  useGetSettings,
} from "@workspace/api-client-react";
import { getDaysInMonth, startOfMonth, getDay, format, parseISO } from "date-fns";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// ── Types ────────────────────────────────────────────────────────
type OnlineSlot = { id: number; date: string; startTime: string; endTime: string; intervalMinutes: number; slotNumber?: number; isBooked?: boolean; isExceeded?: boolean };
type DateGroup = { date: string; slots: OnlineSlot[] };
type UploadedDoc = { name: string; objectPath: string; contentType: string; size: number };

// ── Helpers ──────────────────────────────────────────────────────
function getConsultationTitle(label: string, defaultTitle: string): string {
  if (!label || label === "Closed" || label === "Closed on Sunday") return defaultTitle;
  const firstPart = label.split("-")[0]?.trim() || "";
  const match = firstPart.match(/(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])/);
  if (match) {
    let h = parseInt(match[1], 10);
    const ampm = match[3].toUpperCase();
    if (ampm === "PM" && h < 12) h += 12;
    if (ampm === "AM" && h === 12) h = 0;
    if (h >= 12) return "Evening Consultation";
    if (h < 12) return "Morning Consultation";
  }
  return defaultTitle;
}

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  const ampm = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
}

/** Render IST + local time range for a slot (start…end). Shows local only if timezone differs. */
function SlotTimeRange({ date, start, end, selected }: { date: string; start: string; end: string; selected?: boolean }) {
  const s = dualSlotTime(date, start);
  const e = dualSlotTime(date, end);
  const dim = selected ? "text-white/70" : "text-gray-500";
  const bold = selected ? "text-white" : "text-gray-900";
  return (
    <>
      <p className={`text-sm font-bold ${bold}`}>{s.ist} <span className={`text-[10px] font-normal ${dim}`}>IST</span></p>
      <p className={`text-xs mt-0.5 ${dim}`}>to {e.ist} IST</p>
      {s.local && (
        <p className={`text-[10px] mt-0.5 ${dim}`}>{s.local} – {e.local} <span className="opacity-70">local</span></p>
      )}
    </>
  );
}

/** Inline text label for a time range: "8:00 – 8:15 AM IST" (+ local if needed) */
function slotRangeText(date: string, start: string, end: string): { ist: string; local: string | null } {
  const s = dualSlotTime(date, start);
  const e = dualSlotTime(date, end);
  return { ist: `${s.ist} – ${e.ist} IST`, local: s.local ? `${s.local} – ${e.local} local` : null };
}
function fmtDate(d: string) {
  return new Date(d + "T00:00:00").toLocaleDateString("en-IN", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
}
function fmtBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}
function toYMD(d: Date) { return format(d, "yyyy-MM-dd"); }

// ── Calendar grid ────────────────────────────────────────────────
const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
function CalendarGrid({ month, openMonths, availability, selectedDate, onSelect }: {
  month: string; openMonths: string[]; availability: any;
  selectedDate: string | null; onSelect: (d: string) => void;
}) {
  const [year, mon] = month.split("-").map(Number);
  const firstDay = getDay(startOfMonth(new Date(year, mon - 1, 1)));
  const daysInMonth = getDaysInMonth(new Date(year, mon - 1));
  const today = toYMD(new Date());
  const isMonthOpen = openMonths.includes(month);
  const blockedDates: string[] = availability?.blockedDates ?? [];
  const blockedDays: number[] = availability?.blockedDays ?? [];

  const cells = Array.from({ length: firstDay + daysInMonth }, (_, i) =>
    i < firstDay ? null : i - firstDay + 1
  );

  return (
    <div className="grid grid-cols-7 gap-1">
      {DAYS.map(d => (
        <div key={d} className="text-center text-[11px] sm:text-xs font-semibold text-gray-400 py-0.5 sm:py-1">{d}</div>
      ))}
      {cells.map((day, i) => {
        if (!day) return <div key={`e${i}`} />;
        const dateStr = `${month}-${String(day).padStart(2, "0")}`;
        const isPast = dateStr < today;
        const isBlocked = !isMonthOpen || blockedDates.includes(dateStr) ||
          blockedDays.includes(getDay(new Date(dateStr + "T12:00:00")));
        const isDisabled = isPast || isBlocked;
        const isSelected = dateStr === selectedDate;
        const isToday = dateStr === today;
        return (
          <button key={dateStr} disabled={isDisabled} onClick={() => onSelect(dateStr)}
            className={[
              "w-full aspect-square rounded-xl text-xs sm:text-sm font-medium transition-all flex items-center justify-center",
              isSelected ? "bg-[#D95B2F] text-white shadow-md font-bold sm:scale-105"
                : isDisabled ? "text-gray-300 cursor-not-allowed"
                : isToday ? "bg-[#D95B2F]/10 text-[#D95B2F] font-bold ring-1 ring-[#D95B2F]/30 hover:bg-[#D95B2F]/20"
                : "hover:bg-[#D95B2F]/10 text-gray-800",
            ].join(" ")}
          >
            {day}
          </button>
        );
      })}
    </div>
  );
}

// ── Step progress bar ────────────────────────────────────────────
function StepBar({ steps, current }: { steps: string[]; current: number }) {
  return (
    <div className="flex items-center gap-1.5 mb-3.5 sm:mb-6">
      {steps.map((label, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <React.Fragment key={label}>
            <div className={`flex items-center gap-1.5 text-xs font-bold shrink-0 ${active ? "text-[#D95B2F]" : done ? "text-emerald-600" : "text-gray-300"}`}>
              <div className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full flex items-center justify-center text-[10px] font-black ${active ? "bg-[#D95B2F] text-white" : done ? "bg-emerald-500 text-white" : "bg-gray-100 text-gray-400"}`}>
                {done ? <CheckCircle2 size={11} /> : i + 1}
              </div>
              <span className="hidden sm:block">{label}</span>
            </div>
            {i < steps.length - 1 && (
              <div className={`flex-1 h-0.5 rounded-full ${done ? "bg-emerald-400" : "bg-gray-100"}`} />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}

// ── Error banner ─────────────────────────────────────────────────
function ErrorBanner({ msg }: { msg: string }) {
  return (
    <div className="flex items-center gap-2 text-red-700 bg-red-50 border border-red-200 rounded-2xl px-4 py-3 text-sm mb-4">
      <AlertCircle size={15} className="shrink-0" /> {msg}
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════
// MAIN WIZARD
// ══════════════════════════════════════════════════════════════════
type WizardType = "offline" | "online";
type OfflineStep = "date" | "slots" | "confirm" | "done";
type OnlineStep = "slots" | "docs" | "confirm" | "done";

interface Props {
  patient: { id: number; name: string; phone?: string; email?: string; emailVerified?: boolean } | null;
  onClose: () => void;
  onSuccess: () => void;
}

export function BookingWizard({ patient, onClose, onSuccess }: Props) {
  const { data: settings } = useGetSettings();

  // Centralized scroll lock: freezes background and prevents touch/wheel scroll
  useScrollLock(true);
  const [wizType, setWizType] = useState<WizardType | null>(null);
  const [wizardResending, setWizardResending] = useState(false);
  const [wizardResent, setWizardResent] = useState(false);

  const onlineBookingEnabled = settings?.appointmentBookingEnabled !== false;

  async function handleResendVerificationInWizard() {
    setWizardResending(true);
    try {
      const res = await fetch(`${BASE}/api/patient/auth/resend-verification`, {
        method: "POST",
        credentials: "include",
      });
      if (res.ok) {
        setWizardResent(true);
      } else {
        const d = await res.json();
        alert(d.message || "Failed to send verification email.");
      }
    } catch {
      alert("Network error. Please try again.");
    } finally {
      setWizardResending(false);
    }
  }

  // ── Offline state ────────────────────────────────────────────
  const [offlineStep, setOfflineStep] = useState<OfflineStep>("date");
  const [monthIdx, setMonthIdx] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [offlineError, setOfflineError] = useState("");

  const currentMonthStr = useMemo(() => format(new Date(), "yyyy-MM"), []);

  const { data: openMonthsRaw = [] } = useListOpenMonths();
  // Available months: strictly starting from current month onwards, excluding any closed by admin
  const openMonths = useMemo(() => {
    const rawMap = new Map<string, boolean>();
    for (const m of (openMonthsRaw as any[])) {
      rawMap.set(m.month, m.isOpen);
    }
    const months: string[] = [];
    const [currYear, currMon] = currentMonthStr.split("-").map(Number);
    for (let i = 0; i < 122; i++) {
      const d = new Date(currYear, currMon - 1 + i, 1);
      const mStr = format(d, "yyyy-MM");
      const isOpen = rawMap.has(mStr) ? rawMap.get(mStr)! : true;
      if (isOpen) {
        months.push(mStr);
      }
    }
    return months;
  }, [openMonthsRaw, currentMonthStr]);

  const currentMonth = openMonths[monthIdx] ?? currentMonthStr;
  const { data: availability } = useGetAvailability({ month: currentMonth }, { query: { enabled: !!currentMonth } });

  // Offline slot status and consultation type (Time-Based vs Token-Based)
  const [offlineSchedulingType, setOfflineSchedulingType] = useState<"TIME_BASED" | "TOKEN_BASED">("TIME_BASED");
  const [assignedBookingToken, setAssignedBookingToken] = useState<string | null>(null);
  const [offlineSlotStatus, setOfflineSlotStatus] = useState<{
    morning: { label: string; total: number; booked: number; remaining: number; isAvailable: boolean; isExceeded?: boolean; maxTokens?: number };
    evening: { label: string; total: number; booked: number; remaining: number; isAvailable: boolean; isExceeded?: boolean; maxTokens?: number };
  } | null>(null);
  const [loadingOfflineSlots, setLoadingOfflineSlots] = useState(false);

  useEffect(() => {
    if (!selectedDate) {
      setOfflineSlotStatus(null);
      return;
    }
    let cancelled = false;
    setLoadingOfflineSlots(true);
    fetch(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/appointments/offline/slots-status?date=${selectedDate}`, {
      credentials: "include",
    })
      .then(res => res.json())
      .then(data => {
        if (!cancelled) {
          if (data.schedulingType) {
            setOfflineSchedulingType(data.schedulingType);
          }
          const defMorning = getDefaultOfflineSession(selectedDate, "morning");
          const defEvening = getDefaultOfflineSession(selectedDate, "evening");
          setOfflineSlotStatus({
            morning: data.morning ?? defMorning,
            evening: data.evening ?? defEvening,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOfflineSlotStatus({
            morning: getDefaultOfflineSession(selectedDate, "morning"),
            evening: getDefaultOfflineSession(selectedDate, "evening"),
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingOfflineSlots(false);
      });

    return () => { cancelled = true; };
  }, [selectedDate]);

  async function submitOffline() {
    if (!selectedDate || !selectedSlot || !patient) return;
    setOfflineError("");
    setAssignedBookingToken(null);
    const effectivePhone = patient.phone ?? phone.trim();
    if (effectivePhone.length < 6) { setOfflineError("Please enter a valid phone number."); return; }
    setSubmitting(true);
    try {
      const res: any = await patientApi.bookAppointment({
        date: selectedDate,
        timeSlot: selectedSlot,
        reason: reason.trim() || undefined,
        patientName: patient.name,
        patientPhone: effectivePhone,
      });
      if (res?.token) {
        setAssignedBookingToken(res.token);
      }
      fetchOnlineSlots();
      setOfflineStep("done");
    } catch (err: any) {
      setOfflineError(err?.message ?? "Booking failed. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  // ── Online state ─────────────────────────────────────────────
  const [onlineStep, setOnlineStep] = useState<OnlineStep>("slots");
  const [onlineSchedulingType, setOnlineSchedulingType] = useState<"TIME_BASED" | "TOKEN_BASED">("TIME_BASED");
  const [dateGroups, setDateGroups] = useState<DateGroup[]>([]);
  const [availableTokenDates, setAvailableTokenDates] = useState<string[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [selectedSessionDate, setSelectedSessionDate] = useState<string | null>(null);
  const [selectedOnlineSession, setSelectedOnlineSession] = useState<"morning" | "evening" | null>(null);
  const [onlineSessionStatus, setOnlineSessionStatus] = useState<{
    morning?: any;
    evening?: any;
  } | null>(null);
  const [onlineSessionsList, setOnlineSessionsList] = useState<Array<{
    id: number;
    slotId?: number;
    label: string;
    total: number;
    maxTokens: number;
    booked: number;
    remaining: number;
    isAvailable: boolean;
    isExceeded?: boolean;
    nextToken?: number;
  }>>([]);
  const [selectedOnlineSessionRecord, setSelectedOnlineSessionRecord] = useState<any | null>(null);
  const [onlineTokenDatesMap, setOnlineTokenDatesMap] = useState<Record<string, any>>({});
  const [loadingOnlineStatus, setLoadingOnlineStatus] = useState(false);
  const [assignedOnlineToken, setAssignedOnlineToken] = useState<string | null>(null);
  const [assignedOnlineTokenNumber, setAssignedOnlineTokenNumber] = useState<number | null>(null);
  const [onlineSlot, setOnlineSlot] = useState<OnlineSlot | null>(null);
  const [docs, setDocs] = useState<UploadedDoc[]>([]);
  const [uploading, setUploading] = useState(false);
  const [onlineReason, setOnlineReason] = useState("");
  const [booking, setBooking] = useState(false);
  const [onlineError, setOnlineError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  function removeDoc(idx: number) {
    setDocs(prev => prev.filter((_, i) => i !== idx));
  }

  function resetWizard() {
    setWizType(null);
    setOfflineStep("date");
    setMonthIdx(0);
    setSelectedDate(null);
    setSelectedSlot(null);
    setReason("");
    setPhone("");
    setSubmitting(false);
    setOfflineError("");
    setOfflineSlotStatus(null);
    setLoadingOfflineSlots(false);
    setOnlineStep("slots");
    setOnlineSchedulingType("TIME_BASED");
    setDateGroups([]);
    setAvailableTokenDates([]);
    setOnlineLoading(false);
    setSelectedSessionDate(null);
    setSelectedOnlineSession(null);
    setSelectedOnlineSessionRecord(null);
    setOnlineTokenDatesMap({});
    setOnlineSessionsList([]);
    setOnlineSessionStatus(null);
    setLoadingOnlineStatus(false);
    setAssignedOnlineToken(null);
    setAssignedOnlineTokenNumber(null);
    setOnlineSlot(null);
    setDocs([]);
    setUploading(false);
    setOnlineReason("");
    setBooking(false);
    setOnlineError("");
    if (fileRef.current) fileRef.current.value = "";
  }

  function handleClose() {
    resetWizard();
    onClose();
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") handleClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function fetchOnlineSlots() {
    setOnlineLoading(true);
    setOnlineError("");

    const pConfig = fetch(`${BASE}/api/availability/online-config`, { credentials: "include" })
      .then(r => r.json())
      .catch(() => null);

    const pAvailable = fetch(`${BASE}/api/online-slots/available`, { credentials: "include" })
      .then(r => r.json())
      .catch(() => []);

    const pTokenDates = fetch(`${BASE}/api/online-slots/token-dates`, { credentials: "include" })
      .then(r => r.json())
      .catch(() => []);

    Promise.all([pConfig, pAvailable, pTokenDates])
      .then(([cfg, availData, tokenDatesData]) => {
        const mode: "TIME_BASED" | "TOKEN_BASED" = cfg?.onlineSchedulingType || "TIME_BASED";
        setOnlineSchedulingType(mode);

        const groups = Array.isArray(availData) ? availData : [];
        setDateGroups(groups);

        const tDates = Array.isArray(tokenDatesData) ? tokenDatesData : [];
        setAvailableTokenDates(tDates);

        if (mode === "TOKEN_BASED") {
          if (tDates.length > 0) {
            setSelectedSessionDate(tDates[0]);
          } else if (groups.length > 0) {
            setSelectedSessionDate(groups[0].date);
          }
        } else {
          if (groups.length > 0) {
            setSelectedSessionDate(groups[0].date);
          } else if (tDates.length > 0) {
            setSelectedSessionDate(tDates[0]);
          }
        }
      })
      .catch(() => setOnlineError("Failed to load slots."))
      .finally(() => setOnlineLoading(false));
  }

  const availableOnlineDates = useMemo(() => {
    if (onlineSchedulingType === "TOKEN_BASED") {
      return availableTokenDates;
    }
    const dates = new Set<string>();
    for (const g of dateGroups) {
      dates.add(g.date);
    }
    return Array.from(dates).sort();
  }, [onlineSchedulingType, availableTokenDates, dateGroups]);

  // Fetch token session statuses for all available dates in token-based mode
  useEffect(() => {
    if (wizType === "online" && onlineSchedulingType === "TOKEN_BASED" && availableOnlineDates.length > 0) {
      setLoadingOnlineStatus(true);
      Promise.all(
        availableOnlineDates.map(d =>
          fetch(`${BASE}/api/online-slots/slots-status?date=${d}`, { credentials: "include" })
            .then(r => r.json())
            .then(data => ({ date: d, data }))
            .catch(() => ({ date: d, data: null }))
        )
      )
        .then(results => {
          const map: Record<string, any> = {};
          for (const res of results) {
            if (res.data) {
              map[res.date] = res.data;
            }
          }
          setOnlineTokenDatesMap(map);
          if (selectedSessionDate && map[selectedSessionDate]) {
            const cur = map[selectedSessionDate];
            if (Array.isArray(cur.sessions)) setOnlineSessionsList(cur.sessions);
            if (cur.morning && cur.evening) setOnlineSessionStatus({ morning: cur.morning, evening: cur.evening });
          }
        })
        .catch(() => {})
        .finally(() => setLoadingOnlineStatus(false));
    }
  }, [wizType, onlineSchedulingType, availableOnlineDates]);

  useEffect(() => {
    if (wizType === "online" && selectedSessionDate) {
      const cached = onlineTokenDatesMap[selectedSessionDate];
      if (cached) {
        if (cached.schedulingType) setOnlineSchedulingType(cached.schedulingType);
        if (Array.isArray(cached.sessions)) setOnlineSessionsList(cached.sessions);
        if (cached.morning && cached.evening) setOnlineSessionStatus({ morning: cached.morning, evening: cached.evening });
        return;
      }
      setLoadingOnlineStatus(true);
      fetch(`${BASE}/api/online-slots/slots-status?date=${selectedSessionDate}`, { credentials: "include" })
        .then(r => r.json())
        .then(data => {
          if (data?.schedulingType) {
            setOnlineSchedulingType(data.schedulingType);
          }
          if (Array.isArray(data?.sessions)) {
            setOnlineSessionsList(data.sessions);
          }
          if (data?.morning && data?.evening) {
            setOnlineSessionStatus({ morning: data.morning, evening: data.evening });
          }
          setOnlineTokenDatesMap(prev => ({ ...prev, [selectedSessionDate]: data }));
        })
        .catch(() => {})
        .finally(() => setLoadingOnlineStatus(false));
    }
  }, [wizType, selectedSessionDate]);

  function handleTypeSelect(type: WizardType) {
    if (type === "online" && !onlineBookingEnabled) return;
    setWizType(type);
    if (type === "online") {
      fetchOnlineSlots();
    }
  }

  async function uploadFiles(files: FileList | File[]) {
    setUploading(true);
    setOnlineError("");
    for (const file of Array.from(files)) {
      try {
        const r = await fetch(`${BASE}/api/storage/uploads/request-url`, {
          method: "POST", credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, contentType: file.type, size: file.size }),
        });
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error((d as any)?.message || "Upload URL error"); }
        const { uploadURL, objectPath } = await r.json();
        const up = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
        if (!up.ok) throw new Error("Upload failed");
        // Add to this consultation's attached docs
        setDocs(prev => [...prev, {
          name: file.name,
          objectPath,
          contentType: file.type,
          size: file.size,
        }]);

      } catch {
        setOnlineError(`Failed to upload "${file.name}". Please try again.`);
      }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function submitOnline() {
    const isTokenBased = onlineSchedulingType === "TOKEN_BASED";
    if (isTokenBased) {
      if ((!selectedOnlineSessionRecord && !selectedOnlineSession) || !selectedSessionDate) return;
    } else {
      if (!onlineSlot) return;
    }

    setBooking(true);
    setOnlineError("");
    setAssignedOnlineToken(null);
    setAssignedOnlineTokenNumber(null);

    try {
      const payload: any = {
        reason: onlineReason.trim() || undefined,
        documents: docs.map(d => ({
          name: d.name,
          objectPath: d.objectPath,
          contentType: d.contentType,
          size: d.size,
        })),
      };

      if (isTokenBased) {
        payload.date = selectedSessionDate;
        if (selectedOnlineSessionRecord) {
          payload.sessionId = selectedOnlineSessionRecord.id;
          if (selectedOnlineSessionRecord.slotId) {
            payload.slotId = selectedOnlineSessionRecord.slotId;
          }
        } else if (selectedOnlineSession) {
          payload.sessionName = selectedOnlineSession;
        }
      } else {
        payload.slotId = onlineSlot!.id;
      }

      const r = await fetch(`${BASE}/api/online-appointments`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await r.json();
      if (!r.ok) throw data;

      if (isTokenBased) {
        setAssignedOnlineToken(data.token || (data.tokenNumber ? `#${String(data.tokenNumber).padStart(3, "0")}` : null));
        setAssignedOnlineTokenNumber(data.tokenNumber ?? null);
      } else {
        // Optimistically decrease slots available count by removing booked slot
        setDateGroups(prev => prev.map(g =>
          g.date === onlineSlot!.date
            ? { ...g, slots: g.slots.filter(s => s.id !== onlineSlot!.id) }
            : g
        ));
      }

      setOnlineStep("done");
    } catch (err: any) {
      if (err?.error === "tokens_exhausted") {
        setOnlineError("Maximum tokens reached for this session. Please select another session or date.");
      } else if (err?.error === "slot_taken") {
        setOnlineError("This slot was just booked. Please pick another.");
        fetchOnlineSlots();
      } else {
        setOnlineError(err?.message || "Booking failed. Please try again.");
      }
    } finally {
      setBooking(false);
    }
  }

  // ── Modal shell ──────────────────────────────────────────────
  const isDone = (wizType === "offline" && offlineStep === "done") || (wizType === "online" && onlineStep === "done");

  return (
    <div
      onClick={handleClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/60 backdrop-blur-sm font-sans font-['DM_Sans',sans-serif] overflow-y-auto overscroll-contain select-none"
      style={{ touchAction: "none" }}
      onTouchMove={e => { if (e.target === e.currentTarget) e.preventDefault(); }}
      onWheel={e => { if (e.target === e.currentTarget) e.preventDefault(); }}
    >
      <motion.div
        onClick={e => e.stopPropagation()}
        initial={{ scale: 0.95, opacity: 0, y: 15 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.95, opacity: 0, y: 15 }}
        transition={{ type: "spring", stiffness: 350, damping: 30 }}
        className={`bg-white w-full max-w-[420px] sm:max-w-2xl md:max-w-3xl rounded-3xl shadow-2xl overflow-hidden flex flex-col my-auto overscroll-contain select-text ${
                    wizType === null ? "h-auto" : "sm:h-[88vh] md:h-[90vh]"
                  }`}
        style={{ maxHeight: "90vh", touchAction: "auto" }}
      >
        {/* Modal header */}
        <div className="bg-[#D95B2F] px-5 py-3.5 sm:px-7 sm:py-5 flex items-center gap-3 sm:gap-4 shrink-0">
          <div className="flex-1">
            <p className="text-white/80 text-[11px] sm:text-xs font-semibold tracking-wide">
              {wizType === null ? "" : wizType === "offline" ? "Offline Consultation" : "Online Consultation"}
            </p>
            <p className="text-white font-extrabold text-base sm:text-lg md:text-xl leading-tight">
              {isDone ? "Booking Confirmed!" : "Book Appointment"}
            </p>
          </div>
          <button
            onClick={handleClose}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X size={16} className="sm:hidden" />
            <X size={18} className="hidden sm:block" />
          </button>
        </div>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 md:p-8">
          <AnimatePresence mode="wait">

            {/* ── STEP 0: Type selection ──────────────────────── */}
            {wizType === null && (
              <motion.div key="type" initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.15 }}>
                <p className="text-base sm:text-lg font-bold text-gray-900 leading-snug sm:mb-1">How would you like to consult?</p>
                <p className="text-xs sm:text-sm text-gray-500 mt-0.5 mb-3 sm:mb-6">Choose your preferred appointment type</p>

                <div className="space-y-2.5 sm:space-y-4">
                  {/* In-Person / Offline */}
                  <button
                    onClick={() => handleTypeSelect("offline")}
                    className="w-full bg-white border sm:border-2 border-gray-200 hover:border-[#1a3d2b] hover:bg-[#1a3d2b]/5 rounded-2xl p-3 sm:p-5 md:p-6 text-left transition-all group cursor-pointer shadow-xs sm:shadow-none"
                  >
                    <div className="flex items-center gap-3 sm:gap-5">
                      <div className="w-10 h-10 sm:w-14 sm:h-14 md:w-16 md:h-16 rounded-xl sm:rounded-2xl bg-green-50 sm:bg-green-100 flex items-center justify-center shrink-0 group-hover:bg-green-100 sm:group-hover:bg-green-200 transition-colors">
                        <MapPin size={20} className="text-green-600 sm:hidden" />
                        <MapPin size={28} className="text-[#1a3d2b] hidden sm:block" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-gray-900 text-sm sm:text-base md:text-lg leading-tight group-hover:text-[#1a3d2b] transition-colors">Offline Consultation</p>
                        <p className="text-gray-500 text-xs sm:text-sm mt-1 sm:mt-1.5 leading-snug sm:leading-relaxed">
                          Visit the clinic in Tirupati. Book a offline slot and get treatment.
                        </p>
                      
                      </div>
                    </div>
                  </button>

                  {/* Online */}
                  {onlineBookingEnabled && (
                    <button
                      onClick={() => handleTypeSelect("online")}
                      className="w-full bg-white border sm:border-2 border-gray-200 hover:border-[#D95B2F] hover:bg-red-50/50 rounded-2xl p-3 sm:p-5 md:p-6 text-left transition-all group cursor-pointer shadow-xs sm:shadow-none"
                    >
                      <div className="flex items-center gap-3 sm:gap-5">
                        <div className="w-10 h-10 sm:w-14 sm:h-14 md:w-16 md:h-16 rounded-xl sm:rounded-2xl bg-red-50 sm:bg-red-100 flex items-center justify-center shrink-0 group-hover:bg-red-100 sm:group-hover:bg-red-200 transition-colors">
                          {/* <Video size={20} className="text-[#D95B2F] sm:hidden" /> */}
                          <Video size={28} className="text-[#D95B2F] hidden sm:block" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-gray-900 text-sm sm:text-base md:text-lg leading-tight group-hover:text-[#D95B2F] transition-colors">Online Consultation</p>
                          <p className="text-gray-500 text-xs sm:text-sm mt-1 sm:mt-1.5 leading-snug sm:leading-relaxed">
                            Video call with Dr. Murali Krishna from the comfort of your home. Sunday slots only.
                          </p>
                        </div>
                      </div>
                    </button>
                  )}
                </div>
              </motion.div>
            )}

            {/* ══════════════════════════════════════════════════
                IN-PERSON FLOW
            ══════════════════════════════════════════════════ */}

            {/* OFFLINE: Date picker */}
            {wizType === "offline" && offlineStep === "date" && (
              <motion.div key="offline-date" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <StepBar steps={["Choose Date", offlineSchedulingType === "TOKEN_BASED" ? "Choose Session" : "Choose Time", "Confirm"]} current={0} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-2 sm:mb-2.5 flex items-center gap-2">
                  <Calendar size={18} className="text-[#D95B2F]" /> Choose a Date
                </p>

                {openMonths.length === 0 ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-center">
                    <AlertCircle size={22} className="mx-auto mb-1.5 text-amber-500" />
                    <p className="text-sm font-semibold text-amber-800">No months are open for booking yet.</p>
                    <p className="text-xs text-amber-700 mt-0.5">Please check back later or call the clinic directly.</p>
                  </div>
                ) : (
                  <>
                    {/* Month nav */}
                    <div className="bg-gray-50 rounded-2xl border border-gray-200 p-3 sm:p-4 mb-2 sm:mb-4">
                      <div className="flex items-center justify-between mb-2 sm:mb-4">
                        <button disabled={monthIdx <= 0}
                          onClick={() => { setMonthIdx(m => m - 1); setSelectedDate(null); }}
                          className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors font-bold text-base cursor-pointer"
                          title="Previous month"
                        >
                          ‹
                        </button>
                        <p className="font-bold text-gray-900 text-sm sm:text-base">
                          {currentMonth ? format(parseISO(currentMonth + "-01"), "MMMM yyyy") : ""}
                        </p>
                        <button disabled={monthIdx >= openMonths.length - 1}
                          onClick={() => { setMonthIdx(m => m + 1); setSelectedDate(null); }}
                          className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors font-bold text-base cursor-pointer"
                          title="Next month"
                        >
                          ›
                        </button>
                      </div>
                      {currentMonth && (
                        <CalendarGrid month={currentMonth} openMonths={openMonths} availability={availability}
                          selectedDate={selectedDate} onSelect={d => setSelectedDate(d)} />
                      )}
                    </div>
                  </>
                )}
              </motion.div>
            )}

            {/* OFFLINE: Time / Session slot picker */}
            {wizType === "offline" && offlineStep === "slots" && (
              <motion.div key="offline-slots" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <StepBar steps={["Choose Date", offlineSchedulingType === "TOKEN_BASED" ? "Choose Session" : "Choose Time", "Confirm"]} current={1} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-0.5 flex items-center gap-2">
                  {offlineSchedulingType === "TOKEN_BASED" ? (
                    <>
                      <Ticket size={18} className="text-[#D95B2F]" /> Choose a Session
                    </>
                  ) : (
                    <>
                      <Clock size={18} className="text-[#D95B2F]" /> Choose a Time
                    </>
                  )}
                </p>
                <p className="text-xs sm:text-sm text-gray-500 mb-3">{selectedDate && format(parseISO(selectedDate), "EEEE, d MMMM yyyy")}</p>

                {loadingOfflineSlots ? (
                  <div className="flex items-center justify-center py-8 text-gray-400 text-xs sm:text-sm gap-2">
                    <Loader2 size={16} className="animate-spin text-[#1a3d2b]" /> Loading available {offlineSchedulingType === "TOKEN_BASED" ? "sessions" : "slots"}…
                  </div>
                ) : (
                  <div className="space-y-2.5 sm:space-y-3 mb-3">
                    {selectedDate && (
                      isOfflineSessionExceeded(selectedDate, "morning") || (offlineSlotStatus?.morning?.remaining ?? 0) <= 0 || !offlineSlotStatus?.morning?.isAvailable
                    ) && (
                      isOfflineSessionExceeded(selectedDate, "evening") || (offlineSlotStatus?.evening?.remaining ?? 0) <= 0 || !offlineSlotStatus?.evening?.isAvailable
                    ) && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-600 flex items-center gap-2 mb-2.5">
                        <AlertCircle size={15} className="shrink-0 text-red-500" />
                        <span>No consultation {offlineSchedulingType === "TOKEN_BASED" ? "tokens" : "slots"} are available for this date. All sessions have either been booked or session timings have passed. Please select another date.</span>
                      </div>
                    )}
                    {[
                      {
                        id: "morning",
                        label: offlineSlotStatus?.morning?.label || getDefaultOfflineSession(selectedDate, "morning").label,
                        title: getConsultationTitle(offlineSlotStatus?.morning?.label || "", "Morning Consultation"),
                        status: offlineSlotStatus?.morning,
                      },
                      {
                        id: "evening",
                        label: offlineSlotStatus?.evening?.label || getDefaultOfflineSession(selectedDate, "evening").label,
                        title: getConsultationTitle(offlineSlotStatus?.evening?.label || "", "Evening Consultation"),
                        status: offlineSlotStatus?.evening,
                      },
                    ].map((session) => {
                      const isClosed = session.label === "Closed" || session.label === "Closed on Sunday" || session.status?.label === "Closed" || session.status?.label === "Closed on Sunday";
                      const isSelected = selectedSlot === session.label;
                      const isExceeded = session.status?.isExceeded ?? (isClosed || (selectedDate ? isOfflineSessionExceeded(selectedDate, session.id as "morning" | "evening") : false));
                      const remaining = isExceeded ? 0 : (session.status?.remaining ?? 0);
                      const isAvailable = !isClosed && !isExceeded && (session.status?.isAvailable ?? true) && remaining > 0;

                      return (
                        <button
                          key={session.id}
                          type="button"
                          disabled={!isAvailable}
                          onClick={() => {
                            if (isAvailable) setSelectedSlot(session.label);
                          }}
                          className={`w-full p-3 sm:p-4 rounded-2xl border text-left transition-all flex items-center justify-between gap-2.5 sm:gap-3.5 ${
                            !isAvailable
                              ? "bg-gray-50 border-gray-200 text-gray-400 cursor-not-allowed opacity-60"
                              : isSelected
                              ? "bg-[#1a3d2b] border-[#1a3d2b] text-white shadow-md ring-2 ring-[#1a3d2b]/20 cursor-pointer"
                              : "bg-white border-gray-200 hover:border-[#1a3d2b]/50 hover:bg-[#1a3d2b]/5 text-gray-800 cursor-pointer"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 sm:gap-3.5 min-w-0">
                            <div
                              className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                isSelected
                                  ? "bg-white/20 text-white"
                                  : !isAvailable
                                  ? "bg-gray-100 text-gray-400"
                                  : "bg-[#1a3d2b]/10 text-[#1a3d2b]"
                              }`}
                            >
                              {offlineSchedulingType === "TOKEN_BASED" ? <Ticket size={18} /> : <Clock size={18} />}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-bold text-sm sm:text-base leading-tight">{session.label}</span>
                                <span className={`text-[11px] sm:text-xs font-medium ${isSelected ? "text-white/80" : "text-gray-500"}`}>
                                  ({session.title})
                                </span>
                              </div>
                              {offlineSchedulingType !== "TOKEN_BASED" && (
                                <span className={`text-[10px] sm:text-[11px] block mt-0.5 ${isSelected ? "text-white/70" : "text-gray-400"}`}>
                                  15 mins duration per consultation
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span
                              className={`text-[10px] sm:text-xs px-2.5 py-1 rounded-full font-bold whitespace-nowrap ${
                                !isAvailable
                                  ? "bg-red-100 text-red-600 border border-red-200"
                                  : isSelected
                                  ? "bg-white text-[#1a3d2b]"
                                  : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              }`}
                            >
                              {isAvailable
                                ? offlineSchedulingType === "TOKEN_BASED"
                                  ? `${remaining} Tokens Left`
                                  : `${remaining} Slots Available`
                                : isClosed || session.label === "Closed on Sunday"
                                ? "Closed on Sunday"
                                : session.label === "Closed"
                                ? "Closed"
                                : offlineSchedulingType === "TOKEN_BASED"
                                ? "Tokens Full"
                                : "No slots available"}
                            </span>
                            {isSelected && <CheckCircle2 size={16} className="text-white shrink-0" />}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </motion.div>
            )}

            {/* OFFLINE: Confirm */}
            {wizType === "offline" && offlineStep === "confirm" && (
              <motion.div key="offline-confirm" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <StepBar steps={["Choose Date", offlineSchedulingType === "TOKEN_BASED" ? "Choose Session" : "Choose Time", "Confirm"]} current={2} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-2.5 flex items-center gap-2">
                  <CheckCircle2 size={18} className="text-[#D95B2F]" /> Confirm Booking
                </p>

                {/* Summary card */}
                <div className="bg-[#1a3d2b]/5 border border-[#1a3d2b]/10 rounded-2xl p-3 sm:p-3.5 mb-2.5 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <MapPin size={14} className="text-[#1a3d2b] shrink-0" />
                    <p className="text-xs sm:text-sm font-semibold text-gray-800">
                      Offline Visit · Tirupati Clinic {offlineSchedulingType === "TOKEN_BASED" && "· Token-Based"}
                    </p>
                  </div>
                  <p className="text-sm sm:text-base font-bold text-[#1a3d2b] ml-5">
                    {selectedDate && format(parseISO(selectedDate), "EEEE, d MMMM yyyy")}
                  </p>
                  <p className="text-xs sm:text-sm font-semibold text-gray-700 ml-5">
                    {offlineSchedulingType === "TOKEN_BASED" ? `Session: ${selectedSlot}` : `at ${selectedSlot}`}
                  </p>
                </div>

                {/* Patient info */}
                <div className="bg-gray-50 rounded-2xl border border-gray-200 p-3 sm:p-3.5 mb-2.5">
                  <p className="text-[10px] text-gray-400 font-bold tracking-wider mb-1">Booking as</p>
                  <p className="text-sm sm:text-base font-bold text-gray-900">{patient?.name}</p>
                  {patient?.phone && <p className="text-xs sm:text-sm text-gray-500">{patient.phone}</p>}
                </div>

                {!patient?.phone && (
                  <div className="mb-2.5">
                    <label className="text-xs sm:text-sm font-semibold text-gray-700 block mb-1">
                      Phone Number <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={e => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                      maxLength={10}
                      placeholder="10-digit mobile number"
                      inputMode="numeric"
                      className="w-full border border-gray-200 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/30 focus:border-[#1a3d2b] transition-all tracking-wider"
                    />
                  </div>
                )}

                <div className="mb-2.5">
                  <label className="text-xs sm:text-sm font-semibold text-gray-700 block mb-1">
                    Reason for Visit <span className="text-gray-400 font-normal">(optional)</span>
                  </label>
                  <textarea rows={2} value={reason} onChange={e => setReason(e.target.value)}
                    placeholder="e.g. Joint pain, digestive issues, general consultation…"
                    className="w-full border border-gray-200 rounded-xl px-3.5 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/30 focus:border-[#1a3d2b] transition-all" />
                </div>

                {offlineError && <ErrorBanner msg={offlineError} />}
              </motion.div>
            )}

            {/* OFFLINE: Done */}
            {wizType === "offline" && offlineStep === "done" && (
              <motion.div key="offline-done" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
                className="text-center py-4 sm:py-6">
                <div className="w-16 h-16 sm:w-20 sm:h-20 bg-emerald-100 rounded-full flex items-center justify-center mx-auto mb-3 sm:mb-4">
                  <CheckCircle2 size={32} className="text-emerald-600 sm:w-10 sm:h-10" />
                </div>
                <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900 mb-3">
                  Appointment Confirmed!
                </h2>

                <p className="text-gray-500 text-xs sm:text-sm mb-1">
                  Your appointment on <strong className="text-gray-800">{selectedDate && format(parseISO(selectedDate), "EEEE, d MMMM")}</strong>
                </p>
                <p className="text-gray-500 text-xs sm:text-sm mb-4">
                  {offlineSchedulingType === "TOKEN_BASED" ? (
                    <>for <strong className="text-gray-800">{selectedSlot}</strong> session has been confirmed.</>
                  ) : (
                    <>at <strong className="text-gray-800">{selectedSlot}</strong> has been confirmed.</>
                  )}
                </p>
                <p className="text-[11px] sm:text-xs text-gray-400 mb-6 max-w-xs mx-auto leading-relaxed">
                  The clinic will attend to your consultation in order. You can track your status in your dashboard.
                </p>
                <button onClick={() => { handleClose(); onSuccess(); }}
                  className="w-[180px] bg-[#D95B2F] text-white font-bold py-3 sm:py-3.5 rounded-xl hover:bg-[#D95B2F]/90 transition-colors text-sm sm:text-base cursor-pointer">
                  Back to Dashboard
                </button>
              </motion.div>
            )}

            {/* ══════════════════════════════════════════════════
                ONLINE FLOW
            ══════════════════════════════════════════════════ */}

            {/* ONLINE: Slot picker */}
            {wizType === "online" && onlineStep === "slots" && (
              <motion.div key="online-slots" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                {onlineSchedulingType === "TOKEN_BASED" ? (
                  <div>
                    <StepBar steps={["Choose Session", "Upload Docs", "Confirm"]} current={0} />
                    <p className="text-base sm:text-lg font-bold text-gray-900 mb-0.5 flex items-center gap-2">
                      <Ticket size={18} className="text-[#D95B2F]" /> Choose an Online Session
                    </p>
                    <p className="text-xs sm:text-sm text-gray-500 mb-3">Video consultation · Token-based scheduling</p>

                    {onlineError && <ErrorBanner msg={onlineError} />}

                    {loadingOnlineStatus && availableOnlineDates.length === 0 ? (
                      <div className="flex items-center gap-2 text-gray-500 py-8 justify-center text-xs sm:text-sm">
                        <Loader2 size={16} className="animate-spin text-[#D95B2F]" /> Loading online sessions…
                      </div>
                    ) : availableOnlineDates.length === 0 ? (
                      <div className="text-center py-8 bg-gray-50 rounded-2xl border border-gray-200">
                        <Ticket size={28} className="mx-auto mb-2 text-red-400" />
                        <p className="text-sm sm:text-base font-bold text-red-600">No token sessions available</p>
                        <p className="text-xs text-gray-400 mt-1">There are no online token sessions scheduled. Please check back later.</p>
                      </div>
                    ) : (
                      <div className="space-y-3 mb-3">
                        {availableOnlineDates.map((date) => {
                          const dateData = onlineTokenDatesMap[date];
                          const rawSessions = dateData?.sessions || (selectedSessionDate === date ? onlineSessionsList : []);
                          const sessions: any[] = rawSessions.length > 0 ? rawSessions : (dateData?.morning || dateData?.evening ? [
                            dateData?.morning && {
                              id: 1,
                              label: dateData.morning.label || "10:00 AM – 01:30 PM",
                              total: dateData.morning.total ?? 30,
                              maxTokens: dateData.morning.total ?? 30,
                              booked: dateData.morning.booked ?? 0,
                              remaining: dateData.morning.remaining ?? 30,
                              isAvailable: dateData.morning.isAvailable ?? true,
                              isExceeded: dateData.morning.isExceeded,
                            },
                            dateData?.evening && {
                              id: 2,
                              label: dateData.evening.label || "06:00 PM – 10:00 PM",
                              total: dateData.evening.total ?? 40,
                              maxTokens: dateData.evening.total ?? 40,
                              booked: dateData.evening.booked ?? 0,
                              remaining: dateData.evening.remaining ?? 40,
                              isAvailable: dateData.evening.isAvailable ?? true,
                              isExceeded: dateData.evening.isExceeded,
                            }
                          ].filter(Boolean) : [
                            {
                              id: 1,
                              label: "10:00 AM – 01:30 PM",
                              total: 30,
                              maxTokens: 30,
                              booked: 0,
                              remaining: 30,
                              isAvailable: true,
                            }
                          ]);

                          const totalRemaining = sessions.reduce((acc: number, s: any) => acc + (s.remaining ?? 0), 0);
                          const allUnavailable = sessions.length > 0 && sessions.every((s: any) => !s.isAvailable || (s.remaining ?? 0) <= 0 || s.isExceeded);
                          const isDateSelected = selectedSessionDate === date;

                          const sessionTimeRange = sessions.length > 0
                            ? sessions.map((s: any) => s.label).join(" · ")
                            : "Online Session";

                          return (
                            <div key={date} className="bg-gray-50 rounded-2xl border border-gray-200 overflow-hidden">
                              <div className="px-4 py-2.5 sm:px-5 sm:py-3.5 border-b border-gray-200 flex items-center justify-between bg-white">
                                <div>
                                  <p className="font-bold text-gray-900 text-xs sm:text-sm">{fmtDate(date)}</p>
                                  <p className={`text-[11px] sm:text-xs mt-0.5 font-medium ${allUnavailable ? "text-[#D95B2F] font-semibold" : "text-gray-500"}`}>
                                    {sessionTimeRange} <span className="ml-1">
                                      {allUnavailable ? "· 0 available tokens" : `· ${totalRemaining} available tokens`}
                                    </span>
                                  </p>
                                </div>
                                {allUnavailable ? (
                                  <span className="text-[10px] sm:text-[11px] font-bold text-[#D95B2F] bg-red-50 border border-red-200 px-2.5 py-0.5 rounded-full">
                                    Tokens Full
                                  </span>
                                ) : isDateSelected && selectedOnlineSessionRecord ? (
                                  <span className="text-[10px] sm:text-[11px] font-semibold text-[#D95B2F] bg-orange-50 px-2 py-0.5 rounded-full border border-orange-200">
                                    Selected
                                  </span>
                                ) : null}
                              </div>

                              <div className="p-3 sm:p-4">
                                <div className="flex items-center justify-between mb-2">
                                  <p className="text-[11px] sm:text-xs font-bold text-gray-700 flex items-center gap-1.5">
                                    <Clock size={13} className="text-[#D95B2F]" /> Select Online Session:
                                  </p>
                                </div>

                                {loadingOnlineStatus && !dateData && sessions.length === 0 ? (
                                  <div className="flex items-center gap-2 text-gray-500 py-4 justify-center text-xs">
                                    <Loader2 size={14} className="animate-spin text-[#D95B2F]" /> Loading sessions…
                                  </div>
                                ) : sessions.length === 0 ? (
                                  <div className="text-center py-4 bg-white rounded-xl border border-gray-200">
                                    <p className="text-xs font-bold text-gray-500">No sessions configured for this date</p>
                                  </div>
                                ) : (
                                  <div className="space-y-2.5">
                                    {sessions.map((session: any) => {
                                      const isAvailable = (session.isAvailable ?? true) && (session.remaining ?? 1) > 0 && !session.isExceeded;
                                      const isSelected = isDateSelected && (
                                        selectedOnlineSessionRecord?.id === session.id ||
                                        (selectedOnlineSessionRecord?.slotId && selectedOnlineSessionRecord.slotId === session.slotId)
                                      );
                                      const remaining = session.remaining ?? session.total ?? 30;

                                      return (
                                        <button
                                          key={session.id}
                                          type="button"
                                          disabled={!isAvailable}
                                          onClick={() => {
                                            if (isAvailable) {
                                              setSelectedSessionDate(date);
                                              setSelectedOnlineSessionRecord(session);
                                              setSelectedOnlineSession(null);
                                            }
                                          }}
                                          className={`w-full p-3.5 sm:p-4 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
                                            !isAvailable
                                              ? "bg-gray-100/70 border-gray-200 text-gray-400 cursor-not-allowed opacity-60"
                                              : isSelected
                                              ? "bg-[#D95B2F] border-[#D95B2F] text-white shadow-md ring-2 ring-[#D95B2F]/20 cursor-pointer"
                                              : "bg-white border-gray-200 hover:border-[#D95B2F]/50 hover:bg-orange-50/20 text-gray-800 cursor-pointer shadow-xs"
                                          }`}
                                        >
                                          <div className="flex items-center gap-3 min-w-0">
                                            <div
                                              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                                isSelected
                                                  ? "bg-white/20 text-white"
                                                  : !isAvailable
                                                  ? "bg-gray-100 text-gray-400"
                                                  : "bg-orange-100 text-[#D95B2F]"
                                              }`}
                                            >
                                              <Ticket size={18} />
                                            </div>
                                            <div className="min-w-0">
                                              <span className="font-bold text-sm sm:text-base leading-tight">
                                                {session.label}
                                              </span>
                                            </div>
                                          </div>

                                          <div className="flex items-center gap-2 shrink-0">
                                            <span
                                              className={`text-[10px] sm:text-xs px-2.5 py-1 rounded-full font-bold whitespace-nowrap ${
                                                !isAvailable
                                                  ? "bg-red-100 text-red-600 border border-red-200"
                                                  : isSelected
                                                  ? "bg-white text-[#D95B2F]"
                                                  : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                              }`}
                                            >
                                              {isAvailable ? `${remaining} Tokens Left` : "Tokens Full"}
                                            </span>
                                            {isSelected && <CheckCircle2 size={16} className="text-white shrink-0" />}
                                          </div>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <StepBar steps={["Choose Slot", "Upload Docs", "Confirm"]} current={0} />
                    <p className="text-base sm:text-lg font-bold text-gray-900 mb-0.5 flex items-center gap-2">
                      <Video size={18} className="text-[#D95B2F]" /> Choose a Slot
                    </p>
                    <p className="text-xs sm:text-sm text-gray-500 mb-3">Video consultation · Sunday slots only</p>

                    {onlineError && <ErrorBanner msg={onlineError} />}

                    {onlineLoading ? (
                      <div className="flex items-center gap-2 text-gray-500 py-8 justify-center text-xs sm:text-sm">
                        <Loader2 size={16} className="animate-spin" /> Loading available slots…
                      </div>
                    ) : (dateGroups.length === 0 || dateGroups.every(g => g.slots.filter(s => !s.isBooked && !isSlotExceeded(g.date, s.startTime) && !s.isExceeded).length === 0)) ? (
                      <div className="text-center py-8 bg-gray-50 rounded-2xl border border-gray-200">
                        <Video size={28} className="mx-auto mb-2 text-red-400" />
                        <p className="text-sm sm:text-base font-bold text-red-600">Slots are not available</p>
                        <p className="text-xs text-gray-400 mt-1">All online consultation slots are currently booked or have ended. Please check back later.</p>
                      </div>
                    ) : (
                      <div className="space-y-3 mb-3">
                        {dateGroups.map(group => {
                          const availableSlots = group.slots.filter(s => !s.isBooked && !isSlotExceeded(group.date, s.startTime) && !s.isExceeded);
                          const allUnavailable = availableSlots.length === 0;
                          const sessionTimeRange = group.slots.length > 0
                            ? `${fmtTime(group.slots[0].startTime)} – ${fmtTime(group.slots[group.slots.length - 1].endTime)}`
                            : "Online Session";
                          return (
                            <div key={group.date} className="bg-gray-50 rounded-2xl border border-gray-200 overflow-hidden">
                              <div className="px-4 py-2.5 sm:px-5 sm:py-3.5 border-b border-gray-200 flex items-center justify-between bg-white">
                                <div>
                                  <p className="font-bold text-gray-900 text-xs sm:text-sm">{fmtDate(group.date)}</p>
                                  <p className={`text-[11px] sm:text-xs mt-0.5 font-medium ${allUnavailable ? "text-[#D95B2F] font-semibold" : "text-gray-500"}`}>
                                    {sessionTimeRange} <span className="ml-1">
                                      {allUnavailable ? "· 0 available slots" : `· ${availableSlots.length} available slots`}
                                    </span>
                                  </p>
                                </div>
                                {allUnavailable && (
                                  <span className="text-[10px] sm:text-[11px] font-bold text-[#D95B2F] bg-red-50 border border-red-200 px-2.5 py-0.5 rounded-full">
                                    Slots are not available
                                  </span>
                                )}
                              </div>

                              <div className="p-3 sm:p-4">
                                {allUnavailable ? (
                                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-600 flex items-center gap-2 mb-2">
                                    <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                                    <span>Slots are not available for this date. All consultation slots have been booked or time slots have passed.</span>
                                  </div>
                                ) : null}
                                <div>
                                  <div className="flex items-center justify-between mb-2 sm:mb-2.5">
                                    <p className="text-[11px] sm:text-xs font-bold text-gray-700 flex items-center gap-1.5">
                                      <Clock size={13} className="text-[#D95B2F]" />
                                      Select Consultation Timing (15 mins):
                                    </p>
                                    {onlineSlot && onlineSlot.date === group.date && (
                                      <span className="text-[10px] sm:text-[11px] font-semibold text-[#D95B2F] bg-red-50 px-2 py-0.5 rounded-full border border-red-200">
                                        Selected: {fmtTime(onlineSlot.startTime)}
                                      </span>
                                    )}
                                  </div>
                                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 sm:gap-2.5">
                                    {group.slots.map((slot) => {
                                      const isExceeded = isSlotExceeded(group.date, slot.startTime) || slot.isExceeded;
                                      const isSlotAvailable = !slot.isBooked && !isExceeded;
                                      const isSlotSelected = onlineSlot?.id === slot.id;
                                      return (
                                        <button
                                          key={slot.id}
                                          type="button"
                                          disabled={!isSlotAvailable}
                                          onClick={() => {
                                            if (isSlotAvailable) setOnlineSlot(slot);
                                          }}
                                          className={`p-2.5 sm:p-3 rounded-xl border text-left transition-all flex flex-col justify-between ${
                                            !isSlotAvailable
                                              ? "bg-gray-100/70 border-gray-200 text-gray-400 cursor-not-allowed opacity-60"
                                              : isSlotSelected
                                              ? "bg-[#D95B2F]/10 border-[#D95B2F] text-[#D95B2F] shadow-xs ring-2 ring-[#D95B2F]/30 cursor-pointer"
                                              : "bg-white border-gray-200 hover:border-red-400 hover:bg-orange-50/30 text-gray-800 cursor-pointer"
                                          }`}
                                        >
                                          <div className="flex items-center justify-between w-full">
                                            <span className="text-xs font-bold leading-tight">
                                              {fmtTime(slot.startTime)} – {fmtTime(slot.endTime)}
                                            </span>
                                            {isSlotSelected && (
                                              <CheckCircle2 size={13} className="text-[#D95B2F] shrink-0 ml-1" />
                                            )}
                                          </div>
                                          <span className={`text-[10px] mt-1 font-medium ${
                                            !isSlotAvailable
                                              ? "text-red-500 font-semibold"
                                              : isSlotSelected
                                              ? "text-[#D95B2F]"
                                              : "text-gray-400"
                                          }`}>
                                            {!isSlotAvailable
                                              ? (slot.isBooked ? "Booked" : "Time passed")
                                              : "15 mins duration"}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </motion.div>
            )}

            {/* ONLINE: Docs step */}
            {wizType === "online" && onlineStep === "docs" && (
              <motion.div key="online-docs" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <StepBar steps={["Choose Slot", "Documents", "Confirm"]} current={1} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-0.5 flex items-center gap-2">
                  <FileText size={18} className="text-[#D95B2F]" /> Medical Documents
                </p>

                {onlineError && <ErrorBanner msg={onlineError} />}

                <div>
                  <p className="text-xs sm:text-sm text-gray-500 mb-3">
                    Attach any medical reports or prescriptions. You can also skip this step.
                  </p>

                  {/* Unified Medical Document Uploader */}
                  <MedicalDocumentUploader
                    mode="cards"
                    isUploading={uploading}
                    onUploadFiles={uploadFiles}
                  />

                  {/* Attached docs for this consultation */}
                  {docs.length > 0 && (
                    <div className="space-y-1.5 mb-2.5">
                      {docs.map((doc, idx) => (
                        <div key={idx} className="flex items-center gap-2.5 bg-white border border-gray-200 rounded-xl px-3 py-1.5">
                          <div className="w-6 h-6 rounded-lg bg-orange-50 flex items-center justify-center shrink-0">
                            <FileText size={13} className="text-[#D95B2F]" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-semibold text-gray-800 truncate">{doc.name}</p>
                            <p className="text-[10px] text-gray-400">{fmtBytes(doc.size)}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeDoc(idx)}
                            className="text-gray-400 hover:text-red-500 p-1 transition-colors cursor-pointer"
                            title="Remove document"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Reason */}
                  <div className="mb-2">
                    <label className="text-xs sm:text-sm font-semibold text-gray-700 block mb-1">
                      Reason for Consultation <span className="text-gray-400 font-normal">(optional)</span>
                    </label>
                    <textarea rows={2} value={onlineReason} onChange={e => setOnlineReason(e.target.value)}
                      placeholder="Brief summary of your health concerns…"
                      className="w-full border border-gray-200 rounded-xl px-3.5 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/30 focus:border-[#D95B2F] transition-all" />
                  </div>
                </div>
              </motion.div>
            )}

            {/* ONLINE: Confirm */}
            {wizType === "online" && onlineStep === "confirm" && (onlineSchedulingType === "TOKEN_BASED" ? Boolean((selectedOnlineSessionRecord || selectedOnlineSession) && selectedSessionDate) : Boolean(onlineSlot)) && (
              <motion.div key="online-confirm" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <StepBar steps={[onlineSchedulingType === "TOKEN_BASED" ? "Choose Session" : "Choose Slot", "Documents", "Confirm"]} current={2} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-2.5 flex items-center gap-2">
                  <CheckCircle2 size={18} className="text-[#D95B2F]" /> Confirm Booking
                </p>

                <div className="bg-orange-50/60 border border-orange-200/80 rounded-2xl p-3 sm:p-3.5 mb-2.5 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <Video size={14} className="text-[#D95B2F] shrink-0" />
                    <p className="text-xs sm:text-sm font-semibold text-gray-800">Online Video Consultation</p>
                  </div>
                  <p className="text-sm sm:text-base font-bold text-gray-800 ml-5">
                    {fmtDate(onlineSchedulingType === "TOKEN_BASED" ? (selectedSessionDate || "") : (onlineSlot?.date || ""))}
                  </p>
                  <p className="text-xs sm:text-sm font-semibold text-gray-700 ml-5">
                    {onlineSchedulingType === "TOKEN_BASED"
                      ? `Online Token Consultation (${selectedOnlineSessionRecord?.label || (selectedOnlineSession === "evening" ? "06:00 PM – 10:00 PM" : "10:00 AM – 01:30 PM")})`
                      : `${fmtTime(onlineSlot!.startTime)} – ${fmtTime(onlineSlot!.endTime)} (15 mins duration)`}
                  </p>
                  <p className="text-[11px] sm:text-xs text-gray-500 ml-5">
                    {docs.length > 0
                      ? `${docs.length} document(s) attached`
                      : "No documents attached"}
                  </p>
                </div>

                <div className="bg-emerald-50 border border-emerald-100 rounded-2xl px-3.5 py-2.5 text-xs text-emerald-800 flex items-start gap-2 mb-2.5">
                  <Leaf size={14} className="shrink-0 mt-0.5" />
                  <p>After the consultation, Dr. Murali Krishna will issue your Ayurvedic prescription. You can view it in your dashboard.</p>
                </div>

                {patient?.email && !patient?.emailVerified && (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl px-3.5 py-2.5 text-xs text-amber-800 flex items-start gap-2 mb-2.5">
                    <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-600" />
                    <div>
                      <p className="font-semibold text-amber-900">Email unverified</p>
                      <p className="mt-0.5">Booking will proceed, but remember to verify your email (<span className="font-medium">{patient.email}</span>) from your dashboard to receive video call updates.</p>
                    </div>
                  </div>
                )}

                {onlineError && (
                  <div className="mb-2.5 bg-red-50 border border-red-200 rounded-2xl p-3 text-xs sm:text-sm text-red-800">
                    <div className="flex items-start gap-2">
                      <AlertCircle size={15} className="text-red-600 shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <p className="font-semibold">{onlineError}</p>
                        {onlineError.toLowerCase().includes("verify") && (
                          <div className="mt-2 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleResendVerificationInWizard}
                              disabled={wizardResending}
                              className="text-xs font-bold text-red-900 bg-red-100 hover:bg-red-200 px-2.5 py-1 rounded-xl border border-red-300 transition-colors inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
                            >
                              {wizardResending ? <Loader2 size={12} className="animate-spin" /> : null}
                              {wizardResent ? "Verification email sent!" : "Resend verification email"}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </motion.div>
            )}

            {/* ONLINE: Done */}
            {wizType === "online" && onlineStep === "done" && (
              <motion.div key="online-done" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
                className="text-center py-4 sm:py-6">
                <div className="w-16 h-16 sm:w-20 sm:h-20 bg-orange-100 rounded-full flex items-center justify-center mx-auto mb-3 sm:mb-4">
                  <CheckCircle2 size={32} className="text-[#D95B2F] sm:w-10 sm:h-10" />
                </div>

                {onlineSchedulingType === "TOKEN_BASED" ? (
                  <>
                    <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900 mb-1.5">Booking Confirmed!</h2>
                    <p className="text-gray-500 text-xs sm:text-sm mb-1">
                      Your online consultation on <strong className="text-gray-800">{fmtDate(selectedSessionDate || "")}</strong>
                    </p>
                    <p className="text-gray-500 text-xs sm:text-sm mb-4">
                      at <strong className="text-gray-800">{selectedOnlineSessionRecord?.label || (selectedOnlineSession === "evening" ? "06:00 PM – 10:00 PM" : "10:00 AM – 01:30 PM")}</strong> is booked.
                    </p>
                    <p className="text-[11px] sm:text-xs text-gray-400 mb-6 max-w-xs mx-auto leading-relaxed">
                      Dr. Murali Krishna will review your documents before the session. Keep your dashboard open on the day — you'll hear a chime when he's ready.
                    </p>
                  </>
                ) : (
                  onlineSlot && (
                    <>
                      <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900 mb-1.5">Booking Confirmed!</h2>
                      <p className="text-gray-500 text-xs sm:text-sm mb-1">
                        Your online consultation on <strong className="text-gray-800">{fmtDate(onlineSlot.date)}</strong>
                      </p>
                      <p className="text-gray-500 text-xs sm:text-sm mb-4">
                        at <strong className="text-gray-800">{fmtTime(onlineSlot.startTime)} – {fmtTime(onlineSlot.endTime)} (15 mins)</strong> is booked.
                      </p>
                      <p className="text-[11px] sm:text-xs text-gray-400 mb-6 max-w-xs mx-auto leading-relaxed">
                        Dr. Murali Krishna will review your documents before the session. Keep your dashboard open on the day — you'll hear a chime when he's ready.
                      </p>
                    </>
                  )
                )}

                <button onClick={() => { handleClose(); onSuccess(); }}
                  className="w-[180px] bg-[#D95B2F] text-white font-bold py-3 sm:py-3.5 rounded-xl hover:bg-[#D95B2F]/90 transition-colors text-sm sm:text-base cursor-pointer shadow-md">
                  Back to Dashboard
                </button>
              </motion.div>
            )}

          </AnimatePresence>
        </div>

        {/* Fixed Bottom Action Bar */}
        {wizType !== null && !isDone && (
          <div className="bg-white border-t border-gray-200 px-4 py-3 sm:px-6 sm:py-4 flex items-center justify-between shrink-0 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] z-20">
            {/* OFFLINE FOOTER */}
            {wizType === "offline" && (
              <>
                {offlineStep === "date" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setWizType(null)}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} /> Back
                    </button>
                    <button
                      type="button"
                      disabled={!selectedDate}
                      onClick={() => { setSelectedSlot(null); setOfflineStep("slots"); }}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-40 text-xs sm:text-sm shadow-sm cursor-pointer disabled:cursor-not-allowed"
                    >
                      Next <ArrowRight size={14} />
                    </button>
                  </>
                )}
                {offlineStep === "slots" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOfflineStep("date")}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} /> Back
                    </button>
                    <button
                      type="button"
                      disabled={
                        !selectedSlot ||
                        !selectedDate ||
                        ((selectedSlot === offlineSlotStatus?.morning?.label || selectedSlot?.includes("Morning") || selectedSlot?.includes("10 AM")) && (isOfflineSessionExceeded(selectedDate, "morning") || (offlineSlotStatus?.morning?.remaining ?? 0) <= 0)) ||
                        ((selectedSlot === offlineSlotStatus?.evening?.label || selectedSlot?.includes("Evening") || selectedSlot?.includes("6 PM")) && (isOfflineSessionExceeded(selectedDate, "evening") || (offlineSlotStatus?.evening?.remaining ?? 0) <= 0))
                      }
                      onClick={() => setOfflineStep("confirm")}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-xs sm:text-sm shadow-sm cursor-pointer"
                    >
                      Next <ArrowRight size={14} />
                    </button>
                  </>
                )}
                {offlineStep === "confirm" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOfflineStep("slots")}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} /> Back
                    </button>
                    <button
                      type="button"
                      onClick={submitOffline}
                      disabled={submitting}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-60 text-xs sm:text-sm shadow-md cursor-pointer disabled:cursor-not-allowed"
                    >
                      {submitting ? <><Loader2 size={14} className="animate-spin" /> Booking…</> : "Confirm"}
                    </button>
                  </>
                )}
              </>
            )}

            {/* ONLINE FOOTER */}
            {wizType === "online" && (
              <>
                {onlineStep === "slots" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setWizType(null)}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} /> Back
                    </button>
                    <button
                      type="button"
                      disabled={
                        onlineSchedulingType === "TOKEN_BASED"
                          ? !selectedOnlineSessionRecord || !selectedSessionDate
                          : (!onlineSlot || onlineSlot.isBooked || isSlotExceeded(onlineSlot.date, onlineSlot.startTime) || !!onlineSlot.isExceeded)
                      }
                      onClick={() => setOnlineStep("docs")}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors text-xs sm:text-sm disabled:opacity-40 disabled:cursor-not-allowed shadow-sm cursor-pointer"
                    >
                      Next <ArrowRight size={14} />
                    </button>
                  </>
                )}
                {onlineStep === "docs" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOnlineStep("slots")}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} /> Back
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => { setOnlineError(""); setOnlineStep("confirm"); }}
                        className="px-3.5 py-2 sm:px-4 sm:py-2.5 text-xs sm:text-sm text-gray-600 border border-gray-200 rounded-xl font-semibold hover:bg-gray-50 disabled:opacity-50 transition-colors cursor-pointer"
                      >
                        Skip
                      </button>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => { setOnlineError(""); setOnlineStep("confirm"); }}
                        className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-60 text-xs sm:text-sm shadow-sm cursor-pointer disabled:cursor-not-allowed"
                      >
                        Next <ArrowRight size={14} />
                      </button>
                    </div>
                  </>
                )}
                {onlineStep === "confirm" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOnlineStep("docs")}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} /> Back
                    </button>
                    <button
                      type="button"
                      onClick={submitOnline}
                      disabled={booking}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-60 text-xs sm:text-sm shadow-md cursor-pointer disabled:cursor-not-allowed"
                    >
                      {booking ? <><Loader2 size={14} className="animate-spin" /> Booking…</> : "Confirm"}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </motion.div>
    </div>
  );
}
