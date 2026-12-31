import { patientError } from '@/lib/patient-feedback';
import { patientDate, patientLocale, patientTime, pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";

import React, { useState, useEffect, useRef, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  X, MapPin, Video, Calendar, Clock, ArrowRight, ArrowLeft,
  CheckCircle2, AlertCircle, Upload, FileText, Trash2,
  Loader2, Leaf, Phone, Ticket, ChevronDown,
} from "lucide-react";
import { formatToken } from "@/lib/token-utils";
import { DotLottieReact } from "@lottiefiles/dotlottie-react";
import successLottieUrl from "@/assets/success.lottie?url";
import { patientApi } from "@/lib/patient-api";
import { dualSlotTime, isSlotExceeded, isOfflineSessionExceeded, getDefaultOfflineSession } from "@/lib/ist";
import { formatOnlineSessionRange } from "@/lib/online-session-range";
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
  return patientTime(`${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`);
}

/** Render IST + local time range for a slot (start…end). Shows local only if timezone differs. */
function SlotTimeRange({ date, start, end, selected }: { date: string; start: string; end: string; selected?: boolean }) {
  usePatientLanguage();
  const s = dualSlotTime(date, start);
  const e = dualSlotTime(date, end);
  const dim = selected ? "text-white/70" : "text-gray-500";
  const bold = selected ? "text-white" : "text-gray-900";
  return (
    <>
      <p className={`text-sm font-bold ${bold}`}>{s.ist} <span className={`text-[10px] font-normal ${dim}`}>IST</span></p>
      <p className={`text-xs mt-0.5 ${dim}`}>{pt("booking.to")}{" "}{e.ist} IST</p>
      {s.local && (
        <p className={`text-[10px] mt-0.5 ${dim}`}>{s.local} – {e.local} <span className="opacity-70">{pt("booking.local")}</span></p>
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
  return new Date(d + "T00:00:00").toLocaleDateString(patientLocale("en-IN"), {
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
function CalendarGrid({ month, openMonths, availability, monthDays, selectedDate, onSelect }: {
  month: string; openMonths: string[]; availability: any;
  monthDays?: Record<string, { status: string }> | null;
  selectedDate: string | null; onSelect: (d: string) => void;
}) {
  usePatientLanguage();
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
        <div key={d} className="text-center text-[11px] sm:text-xs font-semibold text-gray-400 py-0.5 sm:py-1">{patientText(d)}</div>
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

function BookingSuccessView({
  dateLabel,
  timeDetail,
  onBackToDashboard,
}: {
  dateLabel: string;
  timeDetail: React.ReactNode;
  onBackToDashboard: () => void;
}) {
  usePatientLanguage();
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col items-center justify-center text-center py-4 sm:py-8 px-2"
    >
      <div className="w-28 h-28 sm:w-36 sm:h-36 mx-auto mb-3 sm:mb-4 flex items-center justify-center">
        <DotLottieReact
          src={successLottieUrl}
          autoplay
          loop={false}
          className="w-full h-full"
        />
      </div>

      <h2 className="text-xl sm:text-2xl font-extrabold text-gray-900 mb-2.5">{pt("booking.appointment_confirmed")}</h2>

      <p className="text-gray-500 text-xs sm:text-sm mb-1">{pt("booking.your_appointment_on")}{" "}<strong className="text-gray-800">{dateLabel}</strong>
      </p>
      <p className="text-gray-500 text-xs sm:text-sm mb-4">
        {timeDetail}
      </p>

      <p className="text-[11px] sm:text-xs text-gray-400 mb-6 max-w-xs mx-auto leading-relaxed">{pt("booking.the_clinic_will_attend_to_your_consultation_in_order")}</p>

      <button
        type="button"
        onClick={onBackToDashboard}
        className="w-full max-w-[220px] bg-[#D95B2F] text-white font-bold py-3 sm:py-3.5 px-6 rounded-xl hover:bg-[#D95B2F]/90 transition-colors text-sm sm:text-base cursor-pointer shadow-md"
      >{pt("booking.back_to_dashboard")}</button>
    </motion.div>
  );
}

// ── Step progress bar ────────────────────────────────────────────
function StepBar({ steps, current }: { steps: string[]; current: number }) {
  usePatientLanguage();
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
              <span className="hidden sm:block">{patientText(label)}</span>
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
  usePatientLanguage();
  return (
    <div className="flex items-center gap-2 text-red-700 bg-red-50 border border-red-200 rounded-2xl px-4 py-3 text-sm mb-4">
      <AlertCircle size={15} className="shrink-0" /> {patientText(msg)}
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
  usePatientLanguage();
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
        alert(patientError(d.message || "Failed to send verification email.", d));
      }
    } catch {
      alert(pt("booking.network_error_please_try_again"));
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
  // Available months: rolling 12 months matching Admin Open Months (open by default unless closed by admin)
  const openMonths = useMemo(() => {
    const rawMap = new Map<string, boolean>();
    for (const m of (openMonthsRaw as any[])) {
      rawMap.set(m.month, m.isOpen);
    }
    const months: string[] = [];
    const [currYear, currMon] = currentMonthStr.split("-").map(Number);
    for (let i = 0; i < 12; i++) {
      const d = new Date(currYear, currMon - 1 + i, 1);
      const mStr = format(d, "yyyy-MM");
      const isOpen = rawMap.has(mStr) ? rawMap.get(mStr)! : true;
      if (isOpen) {
        months.push(mStr);
      }
    }
    return months;
  }, [openMonthsRaw, currentMonthStr]);

  const currentMonth = openMonths[monthIdx] ?? openMonths[0] ?? "";
  const { data: availability } = useGetAvailability(
    { month: currentMonth },
    { query: { enabled: !!currentMonth, staleTime: 15_000 } },
  );
  const [offlineMonthDays, setOfflineMonthDays] = useState<Record<string, { status: string }> | null>(null);

  useEffect(() => {
    if (wizType !== "offline" || !currentMonth) return;
    const controller = new AbortController();
    fetch(`${BASE}/api/appointments/offline/month-status?month=${currentMonth}`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!controller.signal.aborted) {
          if (data?.schedulingType) setOfflineSchedulingType(data.schedulingType);
          setOfflineMonthDays(data?.days ?? null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setOfflineMonthDays(null);
      });
    return () => { controller.abort(); };
  }, [wizType, currentMonth]);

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
    const controller = new AbortController();
    setLoadingOfflineSlots(true);
    fetch(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/appointments/offline/slots-status?date=${selectedDate}`, {
      credentials: "include",
      signal: controller.signal,
    })
      .then(res => res.json())
      .then(data => {
        if (!controller.signal.aborted) {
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
      .catch((err) => {
        if (err?.name === "AbortError" || controller.signal.aborted) return;
        setOfflineSlotStatus({
          morning: getDefaultOfflineSession(selectedDate, "morning"),
          evening: getDefaultOfflineSession(selectedDate, "evening"),
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingOfflineSlots(false);
      });

    return () => { controller.abort(); };
  }, [selectedDate]);

  async function submitOffline() {
    if (submitting || !selectedDate || !selectedSlot || !patient) return;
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
      setOfflineError(patientError(err?.message ?? "Booking failed. Please try again.", err));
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
  const [selectedOnlineSessionRange, setSelectedOnlineSessionRange] = useState<string>("");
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
    setSelectedOnlineSessionRange("");
    setDocs([]);
    setUploading(false);
    setOnlineReason("");
    setBooking(false);
    setOnlineError("");
    if (fileRef.current) fileRef.current.value = "";
  }

  function handleClose() {
    if (submitting || booking) return;
    const wasDone = (wizType === "offline" && offlineStep === "done") || (wizType === "online" && onlineStep === "done");
    resetWizard();
    onClose();
    if (wasDone) onSuccess();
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
        // Do not auto-select any date or session; user selects manually.
        setSelectedSessionDate(null);
        setSelectedOnlineSessionRecord(null);
        setSelectedOnlineSession(null);
        setOnlineSlot(null);
        setSelectedOnlineSessionRange("");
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

  // Fetch token session statuses with bounded concurrency (max 2) and abort cleanup
  useEffect(() => {
    if (wizType !== "online" || onlineSchedulingType !== "TOKEN_BASED" || availableOnlineDates.length === 0) {
      return undefined;
    }
    const controller = new AbortController();
    setLoadingOnlineStatus(true);
    const queue = [...availableOnlineDates];
    const map: Record<string, any> = {};

    const worker = async () => {
      while (queue.length > 0 && !controller.signal.aborted) {
        const d = queue.shift();
        if (!d) break;
        try {
          const r = await fetch(
            `${BASE}/api/online-slots/slots-status?date=${d}&schedulingType=${onlineSchedulingType}`,
            { credentials: "include", signal: controller.signal },
          );
          const data = await r.json();
          if (data) map[d] = data;
        } catch {
          // ignore abort or transient per-date errors
        }
      }
    };

    Promise.all([worker(), worker()])
      .then(() => {
        if (controller.signal.aborted) return;
        setOnlineTokenDatesMap(prev => ({ ...prev, ...map }));
        if (selectedSessionDate && map[selectedSessionDate]) {
          const cur = map[selectedSessionDate];
          if (Array.isArray(cur.sessions)) setOnlineSessionsList(cur.sessions);
          if (cur.morning && cur.evening) setOnlineSessionStatus({ morning: cur.morning, evening: cur.evening });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) setLoadingOnlineStatus(false);
      });

    return () => { controller.abort(); };
  }, [wizType, onlineSchedulingType, availableOnlineDates]);

  useEffect(() => {
    if (wizType === "online" && selectedSessionDate) {
      const cacheKey = `${onlineSchedulingType}:${selectedSessionDate}`;
      const cached = onlineTokenDatesMap[cacheKey] || onlineTokenDatesMap[selectedSessionDate];
      if (cached) {
        if (Array.isArray(cached.sessions)) setOnlineSessionsList(cached.sessions);
        if (cached.morning && cached.evening) setOnlineSessionStatus({ morning: cached.morning, evening: cached.evening });
        return undefined;
      }
      let cancelled = false;
      setLoadingOnlineStatus(true);
      fetch(`${BASE}/api/online-slots/slots-status?date=${selectedSessionDate}&schedulingType=${onlineSchedulingType}`, { credentials: "include" })
        .then(r => r.json())
        .then(data => {
          if (cancelled) return;
          if (Array.isArray(data?.sessions)) {
            setOnlineSessionsList(data.sessions);
          }
          if (data?.morning && data?.evening) {
            setOnlineSessionStatus({ morning: data.morning, evening: data.evening });
          }
          setOnlineTokenDatesMap(prev => ({ ...prev, [cacheKey]: data }));
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingOnlineStatus(false);
        });
      return () => { cancelled = true; };
    }
    return undefined;
  }, [wizType, selectedSessionDate, onlineSchedulingType]);

  function handleTypeSelect(type: WizardType) {
    if (type === "online" && !onlineBookingEnabled) return;
    resetWizard();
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
    if (booking) return;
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
        payload.date = onlineSlot!.date;
        payload.autoAllocate = true;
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
        const allocatedSlot = data.slot || onlineSlot!;
        setOnlineSlot(allocatedSlot);
        // Optimistically decrease slots available count by removing booked slot
        setDateGroups(prev => prev.map(g =>
          g.date === allocatedSlot.date
            ? { ...g, slots: g.slots.filter(s => s.id !== allocatedSlot.id) }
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
        setOnlineError(patientError(err?.message || "Booking failed. Please try again.", err));
      }
    } finally {
      setBooking(false);
    }
  }

  // ── Modal shell ──────────────────────────────────────────────
  const isDone = (wizType === "offline" && offlineStep === "done") || (wizType === "online" && onlineStep === "done");

  return (
    <div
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
              {wizType === null ? "" : wizType === "offline" ? pt("booking.offline_consultation") : pt("booking.online_consultation")}
            </p>
            <p className="text-white font-extrabold text-base sm:text-lg md:text-xl leading-tight">
              {isDone ? pt("booking.booking_confirmed") : pt("btn.book")}
            </p>
          </div>
          <button
            onClick={handleClose}
            className="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center text-white transition-colors cursor-pointer"
            aria-label={pt("booking.close")}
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
                <p className="text-base sm:text-lg font-bold text-gray-900 leading-snug sm:mb-1">{pt("booking.how_would_you_like_to_consult")}</p>
                <p className="text-xs sm:text-sm text-gray-500 mt-0.5 mb-3 sm:mb-6">{pt("booking.choose_your_preferred_appointment_type")}</p>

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
                        <p className="font-bold text-gray-900 text-sm sm:text-base md:text-lg leading-tight group-hover:text-[#1a3d2b] transition-colors">{pt("booking.offline_consultation")}</p>
                        <p className="text-gray-500 text-xs sm:text-sm mt-1 sm:mt-1.5 leading-snug sm:leading-relaxed">{pt("booking.visit_the_clinic_in_tirupati_book_a_offline_slot_and_get_treatment")}</p>
                      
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
                          <p className="font-bold text-gray-900 text-sm sm:text-base md:text-lg leading-tight group-hover:text-[#D95B2F] transition-colors">{pt("booking.online_consultation")}</p>
                          <p className="text-gray-500 text-xs sm:text-sm mt-1 sm:mt-1.5 leading-snug sm:leading-relaxed">{pt("booking.video_call_with_dr_murali_krishna_from_the_comfort_of_your_home_sunday_slots_only")}</p>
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
                  <Calendar size={18} className="text-[#D95B2F]" />{" "}{pt("booking.choose_a_date")}</p>

                {openMonths.length === 0 ? (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-center">
                    <AlertCircle size={22} className="mx-auto mb-1.5 text-amber-500" />
                    <p className="text-sm font-semibold text-amber-800">{pt("booking.no_months_are_open_for_booking_yet")}</p>
                    <p className="text-xs text-amber-700 mt-0.5">{pt("booking.please_check_back_later_or_call_the_clinic_directly")}</p>
                  </div>
                ) : (
                  <>
                    {/* Month nav */}
                    <div className="bg-gray-50 rounded-2xl border border-gray-200 p-3 sm:p-4 mb-2 sm:mb-4">
                      <div className="flex items-center justify-between mb-2 sm:mb-4">
                        <button disabled={monthIdx <= 0}
                          onClick={() => { setMonthIdx(m => m - 1); setSelectedDate(null); }}
                          className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors font-bold text-base cursor-pointer"
                          title={pt("booking.previous_month")}
                        >
                          ‹
                        </button>
                        <p className="font-bold text-gray-900 text-sm sm:text-base">
                          {currentMonth ? patientDate(parseISO(currentMonth + "-01"), "MMMM yyyy") : ""}
                        </p>
                        <button disabled={monthIdx >= openMonths.length - 1}
                          onClick={() => { setMonthIdx(m => m + 1); setSelectedDate(null); }}
                          className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors font-bold text-base cursor-pointer"
                          title={pt("booking.next_month")}
                        >
                          ›
                        </button>
                      </div>
                      {currentMonth && (
                        <CalendarGrid month={currentMonth} openMonths={openMonths} availability={availability}
                          monthDays={offlineMonthDays}
                          selectedDate={selectedDate} onSelect={d => { setSelectedDate(d); setSelectedSlot(null); }} />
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
                      <Ticket size={18} className="text-[#D95B2F]" />{" "}{pt("booking.choose_a_session")}</>
                  ) : (
                    <>
                      <Clock size={18} className="text-[#D95B2F]" />{" "}{pt("booking.choose_a_time")}</>
                  )}
                </p>
                <p className="text-xs sm:text-sm text-gray-500 mb-3">{selectedDate && patientDate(parseISO(selectedDate), "EEEE, d MMMM yyyy")}</p>

                {loadingOfflineSlots ? (
                  <div className="flex items-center justify-center py-8 text-gray-400 text-xs sm:text-sm gap-2">
                    <Loader2 size={16} className="animate-spin text-[#1a3d2b]" />{" "}{pt("booking.loading_available")}{" "}{offlineSchedulingType === "TOKEN_BASED" ? pt("booking.sessions") : pt("booking.slots")}…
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
                        <span>{pt("booking.no_consultation")}{" "}{offlineSchedulingType === "TOKEN_BASED" ? pt("booking.tokens") : pt("booking.slots")}{" "}{pt("booking.are_available_for_this_date_all_sessions_have_either_been_booked_or_session_timings_h")}</span>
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
                    ].filter((session) => {
                      const lbl = session.status?.label || session.label;
                      return lbl !== "Closed" && lbl !== "Closed on Sunday" && lbl !== "Blocked";
                    }).map((session) => {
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
                          className={`patient-session-option w-full p-3 sm:p-4 rounded-2xl border text-left transition-all flex items-center justify-between gap-2.5 sm:gap-3.5 ${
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
                                <span className="font-bold text-sm sm:text-base leading-tight">{patientText(session.label)}</span>
                                <span className={`text-[11px] sm:text-xs font-medium ${isSelected ? "text-white/80" : "text-gray-500"}`}>
                                  ({patientText(session.title)})
                                </span>
                              </div>
                              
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
                                  ? pt("booking.v0_tokens_left", {v0: remaining})
                                  : pt("booking.v0_slots_available", {v0: remaining})
                                : isClosed || session.label === "Closed on Sunday"
                                ? pt("booking.closed_on_sunday")
                                : session.label === "Closed"
                                ? pt("booking.closed")
                                : offlineSchedulingType === "TOKEN_BASED"
                                ? pt("booking.tokens_full")
                                : pt("booking.no_slots_available")}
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
                  <CheckCircle2 size={18} className="text-[#D95B2F]" />{" "}{pt("booking.confirm_booking")}</p>

                {/* Summary card */}
                <div className="bg-[#1a3d2b]/5 border border-[#1a3d2b]/10 rounded-2xl p-3 sm:p-3.5 mb-2.5 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <MapPin size={14} className="text-[#1a3d2b] shrink-0" />
                    <p className="text-xs sm:text-sm font-semibold text-gray-800">{pt("booking.offline_visit_tirupati_clinic")}{" "}{offlineSchedulingType === "TOKEN_BASED" && pt("booking.token_based")}
                    </p>
                  </div>
                  <p className="text-sm sm:text-base font-bold text-[#1a3d2b] ml-5">
                    {selectedDate && patientDate(parseISO(selectedDate), "EEEE, d MMMM yyyy")}
                  </p>
                  <p className="text-xs sm:text-sm font-semibold text-gray-700 ml-5">
                    {offlineSchedulingType === "TOKEN_BASED" ? pt("booking.session_v0", {v0: patientText(selectedSlot)}) : pt("booking.at_v0", {v0: patientText(selectedSlot)})}
                  </p>
                </div>

                {/* Patient info */}
                <div className="bg-gray-50 rounded-2xl border border-gray-200 p-3 sm:p-3.5 mb-2.5">
                  <p className="text-[10px] text-gray-400 font-bold tracking-wider mb-1">{pt("public.booking_as")}</p>
                  <p className="text-sm sm:text-base font-bold text-gray-900">{patient?.name}</p>
                  {patient?.phone && <p className="text-xs sm:text-sm text-gray-500">{patient.phone}</p>}
                </div>

                {!patient?.phone && (
                  <div className="mb-2.5">
                    <label className="text-xs sm:text-sm font-semibold text-gray-700 block mb-1">{pt("form.phone")}{" "}<span className="text-red-500">*</span>
                    </label>
                    <input
                      type="tel"
                      value={phone}
                      onChange={e => setPhone(e.target.value.replace(/\D/g, "").slice(0, 10))}
                      maxLength={10}
                      placeholder={pt("booking.10_digit_mobile_number")}
                      inputMode="numeric"
                      className="w-full border border-gray-200 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/30 focus:border-[#1a3d2b] transition-all tracking-wider"
                    />
                  </div>
                )}

                <div className="mb-2.5">
                  <label className="text-xs sm:text-sm font-semibold text-gray-700 block mb-1">{pt("form.reason")}{" "}<span className="text-gray-400 font-normal">{pt("booking.optional")}</span>
                  </label>
                  <textarea rows={2} value={reason} onChange={e => setReason(e.target.value)}
                    placeholder={pt("booking.e_g_joint_pain_digestive_issues_general_consultation")}
                    className="w-full border border-gray-200 rounded-xl px-3.5 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/30 focus:border-[#1a3d2b] transition-all" />
                </div>

                {offlineError && <ErrorBanner msg={offlineError} />}
              </motion.div>
            )}

            {/* OFFLINE: Done */}
            {wizType === "offline" && offlineStep === "done" && (
              <BookingSuccessView
                key="offline-done"
                dateLabel={selectedDate ? patientDate(parseISO(selectedDate), "EEEE, d MMMM") : ""}
                timeDetail={
                  offlineSchedulingType === "TOKEN_BASED" ? (
                    <>{pt("booking.for")}{" "}<strong className="text-gray-800">{patientText(selectedSlot)}</strong>{" "}{pt("booking.session_has_been_confirmed")}</>
                  ) : (
                    <>{pt("booking.at")}{" "}<strong className="text-gray-800">{patientText(selectedSlot)}</strong>{" "}{pt("booking.has_been_confirmed")}</>
                  )
                }
                onBackToDashboard={() => {
                  resetWizard();
                  onClose();
                  onSuccess();
                }}
              />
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
                      <Ticket size={18} className="text-[#D95B2F]" />{" "}{pt("booking.choose_an_online_session")}</p>
                    <p className="text-xs sm:text-sm text-gray-500 mb-3">{pt("booking.video_consultation_token_based_scheduling")}</p>

                    {onlineError && <ErrorBanner msg={onlineError} />}

                    {loadingOnlineStatus && availableOnlineDates.length === 0 ? (
                      <div className="flex items-center gap-2 text-gray-500 py-8 justify-center text-xs sm:text-sm">
                        <Loader2 size={16} className="animate-spin text-[#D95B2F]" />{" "}{pt("booking.loading_online_sessions")}</div>
                    ) : availableOnlineDates.length === 0 ? (
                      <div className="text-center py-8 bg-gray-50 rounded-2xl border border-gray-200">
                        <Ticket size={28} className="mx-auto mb-2 text-red-400" />
                        <p className="text-sm sm:text-base font-bold text-red-600">{pt("booking.no_token_sessions_available")}</p>
                        <p className="text-xs text-gray-400 mt-1">{pt("booking.there_are_no_online_token_sessions_scheduled_please_check_back_later")}</p>
                      </div>
                    ) : (
                      <div className="space-y-3 mb-3">
                        {availableOnlineDates.map((date) => {
                          const dateData = onlineTokenDatesMap[`${onlineSchedulingType}:${date}`] || onlineTokenDatesMap[date];
                          const rawSessions = dateData?.sessions || (selectedSessionDate === date ? onlineSessionsList : []);
                          const sessions: any[] = rawSessions.length > 0 ? rawSessions : (dateData?.morning || dateData?.evening ? [
                            dateData?.morning?.isAvailable && {
                              id: 1,
                              label: dateData.morning.label,
                              total: dateData.morning.total ?? 30,
                              maxTokens: dateData.morning.total ?? 30,
                              booked: dateData.morning.booked ?? 0,
                              remaining: dateData.morning.remaining ?? 0,
                              isAvailable: dateData.morning.isAvailable,
                              isExceeded: dateData.morning.isExceeded,
                            },
                            dateData?.evening?.isAvailable && {
                              id: 2,
                              label: dateData.evening.label,
                              total: dateData.evening.total ?? 40,
                              maxTokens: dateData.evening.total ?? 40,
                              booked: dateData.evening.booked ?? 0,
                              remaining: dateData.evening.remaining ?? 0,
                              isAvailable: dateData.evening.isAvailable,
                              isExceeded: dateData.evening.isExceeded,
                            }
                          ].filter(Boolean) : []);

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
                                    {patientText(sessionTimeRange)} <span className="ml-1">
                                      {allUnavailable ? pt("booking.0_available_tokens") : pt("booking.v0_available_tokens", {v0: totalRemaining})}
                                    </span>
                                  </p>
                                </div>
                                {allUnavailable ? (
                                  <span className="text-[10px] sm:text-[11px] font-bold text-[#D95B2F] bg-red-50 border border-red-200 px-2.5 py-0.5 rounded-full">{pt("booking.tokens_full")}</span>
                                ) : isDateSelected && selectedOnlineSessionRecord ? (
                                  <span className="text-[10px] sm:text-[11px] font-semibold text-[#D95B2F] bg-orange-50 px-2 py-0.5 rounded-full border border-orange-200">{pt("appt.legend_selected")}</span>
                                ) : null}
                              </div>

                              <div className="p-3 sm:p-4">
                                <div className="flex items-center justify-between mb-2">
                                  <p className="text-[11px] sm:text-xs font-bold text-gray-700 flex items-center gap-1.5">
                                    <Clock size={13} className="text-[#D95B2F]" />{" "}{pt("booking.select_online_session")}</p>
                                </div>

                                {loadingOnlineStatus && !dateData && sessions.length === 0 ? (
                                  <div className="flex items-center gap-2 text-gray-500 py-4 justify-center text-xs">
                                    <Loader2 size={14} className="animate-spin text-[#D95B2F]" />{" "}{pt("booking.loading_sessions")}</div>
                                ) : sessions.length === 0 ? (
                                  <div className="text-center py-4 bg-white rounded-xl border border-gray-200">
                                    <p className="text-xs font-bold text-gray-500">{pt("booking.no_sessions_configured_for_this_date")}</p>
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
                                          className={`patient-session-option w-full p-3.5 sm:p-4 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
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
                                                {patientText(session.label)}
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
                                              {isAvailable ? pt("booking.v0_tokens_left", {v0: remaining}) : pt("booking.tokens_full")}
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
                    <StepBar steps={["Choose Session", "Upload Docs", "Confirm"]} current={0} />
                    <p className="text-base sm:text-lg font-bold text-gray-900 mb-0.5 flex items-center gap-2">
                      <Video size={18} className="text-[#D95B2F]" />{" "}{pt("booking.choose_an_online_session")}</p>
                    <p className="text-xs sm:text-sm text-gray-500 mb-3">{pt("booking.video_consultation_time_based_scheduling")}</p>

                    {onlineError && <ErrorBanner msg={onlineError} />}

                    {onlineLoading ? (
                      <div className="flex items-center gap-2 text-gray-500 py-8 justify-center text-xs sm:text-sm">
                        <Loader2 size={16} className="animate-spin" />{" "}{pt("booking.loading_available_sessions")}</div>
                    ) : dateGroups.length === 0 ? (
                      <div className="text-center py-8 bg-gray-50 rounded-2xl border border-gray-200">
                        <Video size={28} className="mx-auto mb-2 text-red-400" />
                        <p className="text-sm sm:text-base font-bold text-red-600">{pt("booking.no_slots_available_2")}</p>
                        <p className="text-xs text-gray-400 mt-1">{pt("booking.all_online_consultation_slots_are_currently_booked_or_have_ended_please_check_back_la")}</p>
                      </div>
                    ) : (
                      <div className="space-y-3 mb-3">
                        {dateGroups.map(group => {
                          const availableSlots = group.slots.filter(s => !s.isBooked && !isSlotExceeded(group.date, s.startTime) && !s.isExceeded);
                          const allUnavailable = availableSlots.length === 0;
                          const sessionTimeRange = formatOnlineSessionRange(group.slots, fmtTime);
                          const isSelected = Boolean(onlineSlot && onlineSlot.date === group.date);

                          return (
                            <div key={group.date} className="bg-gray-50 rounded-2xl border border-gray-200 overflow-hidden">
                              <div className="px-4 py-2.5 sm:px-5 sm:py-3.5 border-b border-gray-200 flex items-center justify-between bg-white">
                                <div>
                                  <p className="font-bold text-gray-900 text-xs sm:text-sm">{fmtDate(group.date)}</p>
                                  <p className={`text-[11px] sm:text-xs mt-0.5 font-medium ${allUnavailable ? "text-[#D95B2F] font-semibold" : "text-gray-500"}`}>
                                    {patientText(sessionTimeRange)} <span className="ml-1">
                                      {allUnavailable ? pt("booking.0_slots_available") : pt("booking.v0_v1_available", {v0: availableSlots.length, v1: patientText(availableSlots.length === 1 ? "Slot" : "Slots")})}
                                    </span>
                                  </p>
                                </div>
                                {allUnavailable ? (
                                  <span className="text-[10px] sm:text-[11px] font-bold text-[#D95B2F] bg-red-50 border border-red-200 px-2.5 py-0.5 rounded-full">{pt("booking.no_slots_available_2")}</span>
                                ) : isSelected ? (
                                  <span className="text-[10px] sm:text-[11px] font-semibold text-[#D95B2F] bg-orange-50 px-2 py-0.5 rounded-full border border-orange-200">{pt("appt.legend_selected")}</span>
                                ) : null}
                              </div>

                              <div className="p-3 sm:p-4">
                                <div className="flex items-center justify-between mb-2">
                                  <p className="text-[11px] sm:text-xs font-bold text-gray-700 flex items-center gap-1.5">
                                    <Clock size={13} className="text-[#D95B2F]" />{" "}{pt("booking.select_online_session")}</p>
                                </div>

                                <button
                                  type="button"
                                  disabled={allUnavailable}
                                  onClick={() => {
                                    if (!allUnavailable) {
                                      setOnlineSlot(availableSlots[0]);
                                      setSelectedOnlineSessionRange(sessionTimeRange);
                                    }
                                  }}
                                  className={`patient-session-option w-full p-3.5 sm:p-4 rounded-xl border text-left transition-all flex items-center justify-between gap-3 ${
                                    allUnavailable
                                      ? "bg-gray-100/70 border-gray-200 text-gray-400 cursor-not-allowed opacity-60"
                                      : isSelected
                                      ? "bg-[#D95B2F] border-[#D95B2F] text-white shadow-md ring-2 ring-[#D95B2F]/25 cursor-pointer"
                                      : "bg-white border-gray-200 hover:border-[#D95B2F]/50 hover:bg-orange-50/40 text-gray-800 cursor-pointer"
                                  }`}
                                >
                                  <div className="flex items-center gap-3 min-w-0">
                                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                      isSelected ? "bg-white/20 text-white" : "bg-orange-50 text-[#D95B2F]"
                                    }`}>
                                      <Video size={18} />
                                    </div>
                                    <div className="min-w-0">
                                      <p className={`text-sm sm:text-base font-bold leading-tight ${isSelected ? "text-white" : "text-gray-900"}`}>
                                        {patientText(sessionTimeRange)}
                                      </p>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span
                                      className={`text-xs font-bold px-3 py-1 rounded-full ${
                                        allUnavailable
                                          ? "bg-red-50 text-red-600 border border-red-200"
                                          : isSelected
                                          ? "bg-white text-[#D95B2F]"
                                          : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                      }`}
                                    >
                                      {allUnavailable
                                        ? pt("booking.no_slots_available_2")
                                        : pt("booking.v0_v1_available_2", {v0: availableSlots.length, v1: patientText(availableSlots.length === 1 ? "Slot" : "Slots")})}
                                    </span>
                                    {isSelected && <CheckCircle2 size={16} className="text-white shrink-0" />}
                                  </div>
                                </button>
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
                <StepBar steps={["Choose Session", "Documents", "Confirm"]} current={1} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-0.5 flex items-center gap-2">
                  <FileText size={18} className="text-[#D95B2F]" />{" "}{pt("booking.medical_documents")}</p>

                {onlineError && <ErrorBanner msg={onlineError} />}

                <div>
                  <p className="text-xs sm:text-sm text-gray-500 mb-3">{pt("booking.attach_any_medical_reports_or_prescriptions_you_can_also_skip_this_step")}</p>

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
                            title={pt("booking.remove_document")}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Reason */}
                  <div className="mb-2">
                    <label className="text-xs sm:text-sm font-semibold text-gray-700 block mb-1">{pt("form.reason")}{" "}<span className="text-gray-400 font-normal">{pt("booking.optional")}</span>
                    </label>
                    <textarea rows={2} value={onlineReason} onChange={e => setOnlineReason(e.target.value)}
                      placeholder={pt("booking.brief_summary_of_your_health_concerns")}
                      className="w-full border border-gray-200 rounded-xl px-3.5 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/30 focus:border-[#D95B2F] transition-all" />
                  </div>
                </div>
              </motion.div>
            )}

            {/* ONLINE: Confirm */}
            {wizType === "online" && onlineStep === "confirm" && (onlineSchedulingType === "TOKEN_BASED" ? Boolean((selectedOnlineSessionRecord || selectedOnlineSession) && selectedSessionDate) : Boolean(onlineSlot)) && (
              <motion.div key="online-confirm" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <StepBar steps={["Choose Session", "Documents", "Confirm"]} current={2} />
                <p className="text-base sm:text-lg font-bold text-gray-900 mb-2.5 flex items-center gap-2">
                  <CheckCircle2 size={18} className="text-[#D95B2F]" />{" "}{pt("booking.confirm_booking")}</p>

                <div className="bg-orange-50/60 border border-orange-200/80 rounded-2xl p-3 sm:p-3.5 mb-2.5 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <Video size={14} className="text-[#D95B2F] shrink-0" />
                    <p className="text-xs sm:text-sm font-semibold text-gray-800">{pt("booking.online_video_consultation")}</p>
                  </div>
                  <p className="text-sm sm:text-base font-bold text-gray-800 ml-5">
                    {fmtDate(onlineSchedulingType === "TOKEN_BASED" ? (selectedSessionDate || "") : (onlineSlot?.date || ""))}
                  </p>
                  <p className="text-xs sm:text-sm font-semibold text-gray-700 ml-5">
                    {onlineSchedulingType === "TOKEN_BASED"
                      ? patientText(selectedOnlineSessionRecord?.label || (selectedOnlineSession === "evening" ? "06:00 PM – 10:00 PM" : "10:00 AM – 01:30 PM"))
                      : patientText(selectedOnlineSessionRange || `${fmtTime(onlineSlot!.startTime)} – ${fmtTime(onlineSlot!.endTime)}`)}
                  </p>
                  <p className="text-[11px] sm:text-xs text-gray-500 ml-5">
                    {docs.length > 0
                      ? pt("booking.v0_document_s_attached", {v0: docs.length})
                      : pt("booking.no_documents_attached")}
                  </p>
                </div>

                <div className="bg-emerald-50 border border-emerald-100 rounded-2xl px-3.5 py-2.5 text-xs text-emerald-800 flex items-start gap-2 mb-2.5">
                  <Leaf size={14} className="shrink-0 mt-0.5" />
                  <p>{pt("booking.after_the_consultation_dr_murali_krishna_will_issue_your_ayurvedic_prescription_you_c")}</p>
                </div>

                {patient?.email && !patient?.emailVerified && (
                  <div className="bg-amber-50 border border-amber-200 rounded-2xl px-3.5 py-2.5 text-xs text-amber-800 flex items-start gap-2 mb-2.5">
                    <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-600" />
                    <div>
                      <p className="font-semibold text-amber-900">{pt("booking.email_unverified")}</p>
                      <p className="mt-0.5">{pt("booking.booking_will_proceed_but_remember_to_verify_your_email")}<span className="font-medium">{patient.email}</span>{pt("booking.from_your_dashboard_to_receive_video_call_updates")}</p>
                    </div>
                  </div>
                )}

                {onlineError && (
                  <div className="mb-2.5 bg-red-50 border border-red-200 rounded-2xl p-3 text-xs sm:text-sm text-red-800">
                    <div className="flex items-start gap-2">
                      <AlertCircle size={15} className="text-red-600 shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <p className="font-semibold">{patientText(onlineError)}</p>
                        {onlineError.toLowerCase().includes("verify") && (
                          <div className="mt-2 flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleResendVerificationInWizard}
                              disabled={wizardResending}
                              className="text-xs font-bold text-red-900 bg-red-100 hover:bg-red-200 px-2.5 py-1 rounded-xl border border-red-300 transition-colors inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
                            >
                              {wizardResending ? <Loader2 size={12} className="animate-spin" /> : null}
                              {wizardResent ? pt("booking.verification_email_sent") : pt("booking.resend_verification_email")}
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
              <BookingSuccessView
                key="online-done"
                dateLabel={
                  onlineSchedulingType === "TOKEN_BASED"
                    ? fmtDate(selectedSessionDate || "")
                    : onlineSlot
                    ? fmtDate(onlineSlot.date)
                    : ""
                }
                timeDetail={
                  onlineSchedulingType === "TOKEN_BASED" ? (
                    <>{pt("booking.at")}{" "}
                      <strong className="text-gray-800">
                        {patientText(selectedOnlineSessionRecord?.label ||
                          (selectedOnlineSession === "evening"
                            ? "06:00 PM – 10:00 PM"
                            : "10:00 AM – 01:30 PM"))}
                      </strong>{" "}{pt("booking.has_been_confirmed")}</>
                  ) : onlineSlot ? (
                    <>{pt("booking.at")}{" "}
                      <strong className="text-gray-800">
                        {patientText(selectedOnlineSessionRange || `${fmtTime(onlineSlot.startTime)} – ${fmtTime(onlineSlot.endTime)}`)}</strong>{" "}{pt("booking.has_been_confirmed")}</>
                  ) : null
                }
                onBackToDashboard={() => {
                  resetWizard();
                  onClose();
                  onSuccess();
                }}
              />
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
                      onClick={resetWizard}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} />{" "}{pt("booking.back")}</button>
                    <button
                      type="button"
                      disabled={!selectedDate}
                      onClick={() => { setSelectedSlot(null); setOfflineStep("slots"); }}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-40 text-xs sm:text-sm shadow-sm cursor-pointer disabled:cursor-not-allowed"
                    >{pt("booking.next")}{" "}<ArrowRight size={14} />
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
                      <ArrowLeft size={14} />{" "}{pt("booking.back")}</button>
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
                    >{pt("booking.next")}{" "}<ArrowRight size={14} />
                    </button>
                  </>
                )}
                {offlineStep === "confirm" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOfflineStep("slots")}
                      disabled={submitting}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <ArrowLeft size={14} />{" "}{pt("booking.back")}</button>
                    <button
                      type="button"
                      onClick={submitOffline}
                      disabled={submitting}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-60 text-xs sm:text-sm shadow-md cursor-pointer disabled:cursor-not-allowed"
                    >
                      {submitting ? <><Loader2 size={14} className="animate-spin" />{" "}{pt("booking.booking")}</> : pt("booking.confirm")}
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
                      onClick={resetWizard}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer"
                    >
                      <ArrowLeft size={14} />{" "}{pt("booking.back")}</button>
                    <button
                      type="button"
                      disabled={
                        onlineSchedulingType === "TOKEN_BASED"
                          ? !selectedOnlineSessionRecord || !selectedSessionDate
                          : (!onlineSlot || onlineSlot.isBooked || isSlotExceeded(onlineSlot.date, onlineSlot.startTime) || !!onlineSlot.isExceeded)
                      }
                      onClick={() => setOnlineStep("docs")}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors text-xs sm:text-sm disabled:opacity-40 disabled:cursor-not-allowed shadow-sm cursor-pointer"
                    >{pt("booking.next")}{" "}<ArrowRight size={14} />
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
                      <ArrowLeft size={14} />{" "}{pt("booking.back")}</button>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => { setOnlineError(""); setOnlineStep("confirm"); }}
                        className="px-3.5 py-2 sm:px-4 sm:py-2.5 text-xs sm:text-sm text-gray-600 border border-gray-200 rounded-xl font-semibold hover:bg-gray-50 disabled:opacity-50 transition-colors cursor-pointer"
                      >{pt("booking.skip")}</button>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => { setOnlineError(""); setOnlineStep("confirm"); }}
                        className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-60 text-xs sm:text-sm shadow-sm cursor-pointer disabled:cursor-not-allowed"
                      >{pt("booking.next")}{" "}<ArrowRight size={14} />
                      </button>
                    </div>
                  </>
                )}
                {onlineStep === "confirm" && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOnlineStep("docs")}
                      disabled={booking}
                      className="flex items-center gap-1.5 px-3.5 py-2 sm:px-4 sm:py-2.5 border border-gray-200 rounded-xl text-xs sm:text-sm font-semibold text-gray-600 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <ArrowLeft size={14} />{" "}{pt("booking.back")}</button>
                    <button
                      type="button"
                      onClick={submitOnline}
                      disabled={booking}
                      className="flex items-center gap-1.5 sm:gap-2 px-5 py-2 sm:px-6 sm:py-2.5 bg-[#D95B2F] text-white rounded-xl font-bold hover:bg-[#D95B2F]/90 transition-colors disabled:opacity-60 text-xs sm:text-sm shadow-md cursor-pointer disabled:cursor-not-allowed"
                    >
                      {booking ? <><Loader2 size={14} className="animate-spin" />{" "}{pt("booking.booking")}</> : pt("booking.confirm")}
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
