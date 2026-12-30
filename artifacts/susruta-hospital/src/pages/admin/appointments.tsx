import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { AdminToastContainer } from "@/components/admin/AdminToast";
import { useAdminNotifications } from "@/hooks/useAdminNotifications";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { subscribeSse } from "@/lib/sse-manager";
import {
  CheckCircle2, XCircle, Clock, Banknote, Smartphone,
  Calendar, RefreshCw, Bell, CalendarClock, UserCheck, ChevronDown, ChevronUp, X,
  Video, Loader2, Camera, Upload, ImageIcon, Play, Square,
  AlertCircle, FileText, MapPin, User, Mic, Eye, RotateCcw, Trash2, Users, Printer, Ticket, Sun, Moon, Send,
  Check, Search, MoreVertical
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import QRCode from "qrcode";
import logoImg from "@assets/logo_1773840200056.png";
import { format, parseISO } from "date-fns";

import { cn } from "@/lib/utils";
import { todayIST, fmtTimestamp, fmtTimeIST, isAppointmentDatePassed, getDefaultOfflineSession } from "@/lib/ist";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { OnlineNotifyModal } from "@/components/OnlineNotifyModal";
import { playAppointmentChime } from "@/lib/sound";
import { formatToken } from "@/lib/token-utils";
import { compareAppointmentsByStatusAndDate, compareRescheduledPriority } from "@/lib/appointment-sort";
import { normalizeAppointmentStatus } from "@/lib/appointment-status";
import { RescheduleCalendar } from "@/components/RescheduleCalendar";
import {
  readAdminAppointmentSeen,
  saveAdminAppointmentSeen,
  markAppointmentsSeen,
  countUnseenAppointments,
  emptyAdminAppointmentSeen,
  type AdminAppointmentSeenState,
} from "@/lib/admin-appointment-badges";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = `${BASE}/api`;
const AdminVideoRoom = React.lazy(() => import("@/components/VideoCall").then((module) => ({ default: module.AdminVideoRoom })));

type ParticipantPerm = {
  name: string;
  role: "patient" | "guest";
  camera: boolean | null;
  mic: boolean | null;
  updatedAt: number;
};

function PermBadge({ icon, granted }: { icon: "cam" | "mic"; granted: boolean | null }) {
  const Icon = icon === "cam" ? Camera : Mic;
  if (granted === true) return (
    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
      <Icon size={9} /> ✓
    </span>
  );
  if (granted === false) return (
    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-red-500 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded">
      <Icon size={9} /> ✗
    </span>
  );
  return (
    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-gray-400 bg-gray-50 border border-gray-200 px-1.5 py-0.5 rounded">
      <Icon size={9} /> ?
    </span>
  );
}

function GuestCountBadge({ apptId }: { apptId: number }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    async function fetchQueue() {
      try {
        const r = await fetch(`${BASE}/api/guest/status/${apptId}`, { credentials: "include" });
        if (!r.ok || !alive) return;
        const { waitingCount } = await r.json();
        if (alive) setCount(waitingCount ?? 0);
      } catch {}
    }
    fetchQueue();
    return () => { alive = false; };
  }, [apptId]);
  if (count === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-100 text-purple-700 border border-purple-200">
      <Users size={9} /> {count} guest{count !== 1 ? "s" : ""} waiting
    </span>
  );
}

async function apiFetch(path: string, opts: RequestInit = {}) {
  try {
    const { headers: customHeaders, ...restOpts } = opts;
    const res = await fetch(`${API}${path}`, {
      credentials: "include",
      ...restOpts,
      headers: {
        "Content-Type": "application/json",
        ...((customHeaders as Record<string, string>) || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.message || `API Error (${res.status})`);
    return data;
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError" || err?.message?.toLowerCase().includes("timed out")) {
      throw new Error("Request timed out. Please check your connection and try again.");
    }
    if (err?.name === "TypeError" && err?.message?.includes("fetch")) {
      throw new Error("Backend server connection failed. Please start the app using npm run dev.");
    }
    throw err;
  }
}

// ── Audio chime ─────────────────────────────────────────────────
function playChime() {
  playAppointmentChime();
}

// ── Types ────────────────────────────────────────────────────────
type Appt = {
  id: number; patientName: string; patientPhone: string; patientEmail?: string;
  date: string; timeSlot: string; reason?: string; status: string; notes?: string;
  arrivedAt?: string; paymentStatus: string; paymentMode?: string;
  rescheduleDates?: string; rescheduleChosen?: string; followUpDate?: string;
  followUpConfirmed: boolean; createdAt: string;
  schedulingType?: string; sessionName?: string; tokenNumber?: number; tokenStatus?: string;
  isCompanion?: boolean; parentAppointmentId?: number | null; parentOnlineAppointmentId?: number | null;
};
type DocFile = { name: string; objectPath: string; contentType: string; size: number };
type Prescription = { photoObjectPath: string | null; notes: string | null; updatedAt: string };
type OnlineAppt = {
  id: number; status: string; reason: string | null;
  documents: DocFile[]; joinEnabled: boolean; joinEnabledAt: string | null;
  patientJoinedAt: string | null;
  nextNotifiedAt?: string | null;
  createdAt: string;
  slot: { id: number; date: string; startTime: string; endTime: string };
  patient: { id: number; patientCode: string | null; name: string; email: string; phone: string | null };
  prescription: Prescription | null;
  permissions: ParticipantPerm[];
  rescheduleDates?: string | null;
  rescheduleChosen?: string | null;
  schedulingType?: string | null;
  sessionName?: string | null;
  tokenNumber?: number | null;
  token?: string | null;
  tokenStatus?: string | null;
};

// ── Scheduling Mode Classification Helpers ───────────────────────
function getOfflineToken(appt: Appt): string | null {
  let rawToken = (appt as any).tokenNumber ?? (appt as any).token;
  if (appt.notes) {
    try {
      const parsed = JSON.parse(appt.notes);
      if (parsed.token) rawToken = parsed.token;
      else if (parsed.tokenNumber) rawToken = parsed.tokenNumber;
    } catch {}
  }
  if (rawToken === null || rawToken === undefined || rawToken === "") return null;
  return formatToken(rawToken);
}

function getSessionForAppointment(appt: Appt): "morning" | "evening" | null {
  const sess = (appt.sessionName || (appt as any).session)?.toLowerCase();
  if (sess === "morning" || sess === "evening") return sess;
  if (appt.notes) {
    try {
      const parsed = JSON.parse(appt.notes);
      if (parsed.sessionName === "morning" || parsed.sessionName === "evening") return parsed.sessionName;
    } catch {}
  }
  if (appt.timeSlot) {
    const ts = appt.timeSlot.toLowerCase();
    if (ts.includes("10 am") || ts.includes("morning") || ts.includes("1:30 pm") || ts.includes("1 pm") || ts.includes("10:00") || ts.includes("11:") || ts.includes("12:") || ts.includes("13:")) return "morning";
    if (ts.includes("6 pm") || ts.includes("evening") || ts.includes("4 pm") || ts.includes("10 pm") || ts.includes("18:") || ts.includes("19:") || ts.includes("20:") || ts.includes("21:")) return "evening";
  }
  return null;
}

export function isOfflineTokenAppt(appt: Appt): boolean {
  if (appt.schedulingType === "TOKEN_BASED") return true;
  if (appt.schedulingType === "TIME_BASED") return false;
  if (typeof appt.tokenNumber === "number" && appt.tokenNumber > 0) return true;
  return false;
}

export function isOfflineTimeAppt(appt: Appt): boolean {
  return !isOfflineTokenAppt(appt);
}

function getOnlineTokenNumber(appt: OnlineAppt): number {
  if (typeof appt.tokenNumber === "number" && !isNaN(appt.tokenNumber)) return appt.tokenNumber;
  if (appt.token) {
    const parsed = parseInt(appt.token.replace(/\D/g, ""), 10);
    if (!isNaN(parsed)) return parsed;
  }
  return 999999;
}

function getOnlineSessionRank(appt: OnlineAppt): number {
  const sess = appt.sessionName?.toLowerCase();
  if (sess === "evening") return 1;
  if (sess === "morning") return 0;
  const start = appt.slot?.startTime || "";
  if (start >= "16:00") return 1;
  return 0;
}

export function isOnlineTokenAppt(appt: OnlineAppt): boolean {
  if (appt.schedulingType === "TOKEN_BASED") return true;
  if (appt.schedulingType === "TIME_BASED") return false;
  if (typeof appt.tokenNumber === "number" && appt.tokenNumber > 0) return true;
  if (appt.token && appt.token.trim() !== "" && appt.token !== "—") return true;
  return false;
}

export function isOnlineTimeAppt(appt: OnlineAppt): boolean {
  return !isOnlineTokenAppt(appt);
}

// ── Helpers ──────────────────────────────────────────────────────
const IST = "Asia/Kolkata";
function fmt(date: string) {
  return new Date(date + "T00:00:00+05:30").toLocaleDateString("en-IN", { timeZone: IST, weekday: "short", day: "numeric", month: "short" });
}
function fmtFull(date: string) {
  return new Date(date + "T00:00:00+05:30").toLocaleDateString("en-IN", { timeZone: IST, weekday: "short", day: "numeric", month: "short", year: "numeric" });
}
function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

// ── In-Person Status configs ─────────────────────────────────────
const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800 border-yellow-300",
  confirmed: "bg-yellow-100 text-yellow-800 border-yellow-300",
  booked: "bg-yellow-100 text-yellow-800 border-yellow-300",
  rescheduled: "bg-orange-100 text-orange-800 border-orange-300",
  reschedule_proposed: "bg-orange-100 text-orange-800 border-orange-300",
  reschedule_accepted: "bg-purple-100 text-purple-800 border-purple-300",
  in_queue: "bg-indigo-100 text-indigo-800 border-indigo-300",
  in_progress: "bg-orange-100 text-orange-800 border-orange-300",
  completed: "bg-green-100 text-green-800 border-green-300",
  cancelled: "bg-red-100 text-red-800 border-red-200",
  missed: "bg-gray-100 text-gray-600 border-gray-200",
  no_show: "bg-gray-100 text-gray-600 border-gray-200",
  expired: "bg-gray-100 text-gray-600 border-gray-200",
};
const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  confirmed: "Pending",
  booked: "Booked",
  rescheduled: "Rescheduled",
  reschedule_proposed: "Rescheduled",
  reschedule_accepted: "Reschedule Accepted",
  in_queue: "In Queue",
  in_progress: "In Progress",
  completed: "Completed",
  cancelled: "Cancelled",
  missed: "Missed",
  no_show: "No-Show",
  expired: "Expired",
};
const ONLINE_STATUS_COLORS: Record<string, string> = {
  pending: "bg-amber-100 text-amber-700 border-amber-200",
  confirmed: "bg-amber-100 text-amber-700 border-amber-200",
  completed: "bg-emerald-100 text-emerald-700 border-emerald-200",
  cancelled: "bg-gray-100 text-gray-500 border-gray-200",
  rescheduled: "bg-orange-100 text-orange-800 border-orange-300",
  reschedule_proposed: "bg-orange-100 text-orange-800 border-orange-300",
};
const ONLINE_STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  confirmed: "Pending",
  completed: "Completed",
  cancelled: "Cancelled",
  rescheduled: "Rescheduled",
  reschedule_proposed: "Rescheduled",
};

// ── Modals (In-Person) ───────────────────────────────────────────
function OfflineReceiptModal({ appt, onClose }: { appt: Appt; onClose: () => void }) {
  const [qrCodeUrl, setQrCodeUrl] = useState<string>("");
  const [resolvedToken, setResolvedToken] = useState<string>((appt as any).uploadToken || "");

  let notesObj: any = {};
  if (appt.notes) {
    try {
      notesObj = JSON.parse(appt.notes);
    } catch {
      notesObj = {};
    }
  }

  const rawToken =
    (appt as any).tokenNumber ??
    (appt as any).token ??
    notesObj.tokenNumber ??
    notesObj.token ??
    (appt.tokenNumber != null ? appt.tokenNumber : null);
  const token = rawToken ? formatToken(rawToken) : "001";
  const patientCode = (appt as any).patientCode || notesObj.patientCode || "—";
  const amount = (appt as any).amount || notesObj.amount || 200;
  const paymentThrough = ((appt as any).paymentThrough || notesObj.paymentThrough || appt.paymentMode || "UPI").toUpperCase();
  const age = (appt as any).age !== undefined ? (appt as any).age : notesObj.age;
  const gender = (appt as any).gender || notesObj.gender;
  const address = (appt as any).address || notesObj.address;

  const uploadToken = (appt as any).uploadToken || notesObj.uploadToken || resolvedToken;

  useEffect(() => {
    let activeToken = (appt as any).uploadToken || notesObj.uploadToken || resolvedToken;

    const renderQr = (tok: string) => {
      const baseUrl = window.location.origin;
      const uploadFullUrl = `${baseUrl}${BASE}/portal/document-upload?token=${encodeURIComponent(tok)}`;

      QRCode.toDataURL(uploadFullUrl, {
        width: 140,
        margin: 1,
        color: {
          dark: "#1E293B",
          light: "#FFFFFF",
        },
      })
        .then((url) => setQrCodeUrl(url))
        .catch((err) => console.error("QR Code error:", err));
    };

    if (activeToken) {
      renderQr(activeToken);
      return;
    }

    // Fetch appointment detail to retrieve or generate the unique upload token
    fetch(`${BASE}/api/appointments/${appt.id}`, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((data) => {
        if (data?.uploadToken) {
          setResolvedToken(data.uploadToken);
          renderQr(data.uploadToken);
        }
      })
      .catch((err) => console.error("Failed to fetch appointment upload token:", err));
  }, [appt.id, (appt as any).uploadToken, notesObj.uploadToken, resolvedToken]);

  function maskPhone(p?: string) {
    if (!p) return "N/A";
    const clean = p.replace(/\D/g, "");
    if (clean.length >= 10) {
      const start = clean.slice(-10, -5);
      return `${start} XXXXX`;
    }
    return p;
  }

  function maskEmail(email?: string | null) {
    if (!email || typeof email !== "string") return "";
    const trimmed = email.trim();
    const parts = trimmed.split("@");
    if (parts.length !== 2) return trimmed;
    const [local, domain] = parts;
    if (local.length <= 2) {
      return `${local.charAt(0)}***@${domain}`;
    }
    const visibleCount = local.length > 4 ? 4 : Math.max(1, local.length - 2);
    const visible = local.slice(0, visibleCount);
    return `${visible}***@${domain}`;
  }

  function formatShortDate(d?: string) {
    if (!d) return "";
    try {
      return format(parseISO(d), "dd MMM yyyy").toUpperCase();
    } catch {
      return d;
    }
  }

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-4">
      <div className="bg-white rounded-2xl border border-[#EDEFEB] shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-3.5 border-b border-[#EDEFEB] shrink-0 bg-white">
          <h3 className="font-bold text-sm text-[#1E293B] tracking-wide">
            Print Receipt
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-[#94A3B8] hover:text-[#334155] p-1 rounded-lg transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Receipt Body with Scrolling */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          <div id="printable-receipt" className="border border-[#EDEFEB] rounded-2xl p-5 sm:p-6 bg-white shadow-xs text-center">
            {/* Hospital Logo */}
            <div className="flex justify-center mb-2.5">
              <img
                src={logoImg}
                alt="Susruta Hospital"
                className="h-10 w-auto max-w-[210px] object-contain mx-auto"
              />
            </div>
            <p className="text-xs text-[#64748B] mt-1 leading-relaxed text-center">
              119, Ramulavari North Mada Street, Tirupati – 517 507
            </p>

            {/* Dashed divider */}
            <div className="border-t border-dashed border-[#CBD5E1] my-4" />

            <p className="text-[11px] font-bold text-[#475569] uppercase tracking-wider text-center">
              OFFLINE APPOINTMENT RECEIPT
            </p>
            <p className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-widest mt-1 text-center">
              TOKEN NUMBER
            </p>
            <h1 className="text-4xl font-extrabold text-[#D95B2F] tracking-tight mt-1 mb-1 text-center">
              {token}
            </h1>

            {/* Dashed divider */}
            <div className="border-t border-dashed border-[#CBD5E1] my-4" />

            {/* Key-Value Details */}
            <div className="receipt-info-table space-y-2.5 my-4 text-xs">
              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PATIENT ID
                </span>
                <span className="receipt-value font-bold text-[#1E293B] font-mono text-right text-xs break-all pl-2">
                  {patientCode}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PATIENT NAME
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                  {appt.patientName}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PHONE NUMBER
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2 font-mono">
                  {maskPhone(appt.patientPhone)}
                </span>
              </div>

              {age !== undefined && age !== null && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    AGE / GENDER
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                    {age} yrs {gender ? `/ ${gender}` : ""}
                  </span>
                </div>
              )}

              {address && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    ADDRESS
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                    {address}
                  </span>
                </div>
              )}

              {appt.patientEmail && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    EMAIL
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                    {maskEmail(appt.patientEmail)}
                  </span>
                </div>
              )}

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  DATE
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                  {formatShortDate(appt.date)}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  SLOT
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                  {appt.timeSlot}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  AMOUNT
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                  ₹{amount}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PAYMENT
                </span>
                <span className="receipt-value font-bold text-emerald-700 text-right text-xs pl-2">
                  PAID
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PAYMENT THROUGH
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2 uppercase">
                  {paymentThrough}
                </span>
              </div>
            </div>

            {/* Dashed divider */}
            <div className="border-t border-dashed border-[#CBD5E1] my-4" />

            {/* QR Code */}
            <div className="py-1 text-center">
              {qrCodeUrl ? (
                <img
                  src={qrCodeUrl}
                  alt={`Token ${token} QR Code`}
                  className="w-32 h-32 mx-auto rounded-lg"
                />
              ) : (
                <div className="w-32 h-32 mx-auto bg-slate-100 rounded-lg flex items-center justify-center text-xs text-slate-400">
                  Generating QR...
                </div>
              )}

              <p className="font-bold text-xs text-[#1E293B] tracking-wider uppercase mt-2 text-center">
                TOKEN: {token}
              </p>
              <p className="text-[11px] font-semibold text-[#D95B2F] mt-1.5 max-w-[260px] mx-auto leading-tight text-center">
                Scan this QR code to upload medical documents for your offline consultation.
              </p>
              <p className="text-[10px] text-[#64748B] mt-0.5 text-center">
                QR access expires after 24 hours.
              </p>
            </div>

            {/* Dashed divider */}
            <div className="border-t border-dashed border-[#CBD5E1] my-4" />

            <p className="text-xs text-[#94A3B8] italic text-center">
              Thank you for choosing Susruta Hospital.
            </p>
          </div>
        </div>

        {/* Modal Actions */}
        <div className="flex items-center justify-end gap-3 px-6 py-3.5 border-t border-[#EDEFEB] bg-slate-50/70 shrink-0">
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-bold tracking-wide shadow-sm transition-all cursor-pointer"
          >
            <Printer size={15} />
            Print Receipt
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-slate-100 text-[#475569] text-xs font-bold tracking-wide transition-all cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

function PayModal({ appt, onClose, onPaid }: { appt: Appt; onClose: () => void; onPaid: (a: Appt) => void }) {
  const [mode, setMode] = useState<"cash" | "upi">("cash");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function pay() {
    setLoading(true);
    setError("");
    try {
      const updated = await apiFetch(`/appointments/${appt.id}/pay`, { method: "PATCH", body: JSON.stringify({ mode }) });
      onPaid(updated);
      onClose();
    } catch (e: any) {
      setError(e?.message || "Failed to record payment.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm p-6">
        <h3 className="font-sans font-bold text-lg mb-1">Record Payment</h3>
        <p className="text-muted-foreground text-sm mb-6">{appt.patientName} · {fmt(appt.date)} {appt.timeSlot}</p>
        {error && (
          <div className="mb-4 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-black">
            {error}
          </div>
        )}
        <div className="grid grid-cols-2 gap-3 mb-6">
          {(["cash", "upi"] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)}
              className={cn("py-4 rounded-2xl border-2 font-semibold flex flex-col items-center gap-2 transition-all cursor-pointer",
                mode === m ? "border-primary bg-primary/5 text-primary" : "border-border text-muted-foreground hover:border-primary/30")}>
              {m === "cash" ? <Banknote size={22} /> : <Smartphone size={22} />}
              <span className="text-sm">{m === "cash" ? "Cash" : "UPI"}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 py-3 border border-border rounded-xl text-sm font-semibold text-muted-foreground cursor-pointer">Cancel</button>
          <button onClick={pay} disabled={loading}
            className="flex-1 py-3 bg-[#D95B2F] text-white rounded-xl text-sm font-bold disabled:opacity-60 cursor-pointer">
            {loading ? "..." : "Confirm Payment"}
          </button>
        </div>
      </div>
    </div>
  );
}

type OfflineSessionOption = {
  key: "morning" | "evening";
  label: string;
  remaining: number;
  isAvailable: boolean;
  schedulingType?: "TIME_BASED" | "TOKEN_BASED";
};

async function fetchAvailableOfflineSessions(dateStr: string): Promise<OfflineSessionOption[]> {
  const isSunday = new Date(dateStr + "T12:00:00+05:30").getDay() === 0;
  try {
    const res = await fetch(`${API}/appointments/offline/slots-status?date=${dateStr}`, { credentials: "include" });
    if (res.ok) {
      const data = await res.json();
      if (isSunday && !data.hasCreatedSundaySlots) {
        return [];
      }
      const defM = getDefaultOfflineSession(dateStr, "morning");
      const defE = getDefaultOfflineSession(dateStr, "evening");
      const m = data.morning ?? defM;
      const e = data.evening ?? defE;
      const list: OfflineSessionOption[] = [];
      if (m.label && m.label !== "Closed" && m.label !== "Closed on Sunday" && m.label !== "Blocked") {
        list.push({
          key: "morning",
          label: m.label.replace(/\s*-\s*/g, " – "),
          remaining: typeof m.remaining === "number" ? m.remaining : defM.remaining,
          isAvailable: Boolean(m.isAvailable && !m.isExceeded && (m.remaining ?? 0) > 0),
          schedulingType: m.schedulingType || data.schedulingType,
        });
      }
      if (e.label && e.label !== "Closed" && e.label !== "Closed on Sunday" && e.label !== "Blocked") {
        list.push({
          key: "evening",
          label: e.label.replace(/\s*-\s*/g, " – "),
          remaining: typeof e.remaining === "number" ? e.remaining : defE.remaining,
          isAvailable: Boolean(e.isAvailable && !e.isExceeded && (e.remaining ?? 0) > 0),
          schedulingType: e.schedulingType || data.schedulingType,
        });
      }
      return list;
    }
  } catch {}
  if (isSunday) return [];
  const defM = getDefaultOfflineSession(dateStr, "morning");
  const defE = getDefaultOfflineSession(dateStr, "evening");
  const list: OfflineSessionOption[] = [];
  if (defM.isAvailable && defM.label !== "Closed" && defM.label !== "Closed on Sunday") {
    list.push({ key: "morning", label: defM.label.replace(/\s*-\s*/g, " – "), remaining: defM.remaining, isAvailable: true });
  }
  if (defE.isAvailable && defE.label !== "Closed" && defE.label !== "Closed on Sunday") {
    list.push({ key: "evening", label: defE.label.replace(/\s*-\s*/g, " – "), remaining: defE.remaining, isAvailable: true });
  }
  return list;
}

async function fetchAvailableOnlineSlots(
  dateStr: string
): Promise<{
  mode: "TIME_BASED" | "TOKEN_BASED";
  slots: Array<{ id: number; startTime: string; endTime: string; label: string; remaining?: number }>;
}> {
  try {
    const cfgRes = await fetch(`${API}/availability/online-config`, { credentials: "include" });
    const cfg = cfgRes.ok ? await cfgRes.json() : null;
    const mode: "TIME_BASED" | "TOKEN_BASED" =
      cfg?.onlineSchedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "TIME_BASED";

    if (mode === "TOKEN_BASED") {
      const res = await fetch(
        `${API}/online-slots/slots-status?date=${encodeURIComponent(dateStr)}&schedulingType=TOKEN_BASED`,
        { credentials: "include" }
      );
      if (res.ok) {
        const data = await res.json();
        const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
        const mapped = sessions
          .filter((s: any) => s.slotId && (s.isAvailable ?? true) && (s.remaining ?? 0) > 0 && !s.isExceeded)
          .map((s: any) => ({
            id: Number(s.slotId),
            startTime: s.startTime,
            endTime: s.endTime,
            label: s.label || `${fmtTime(s.startTime)} – ${fmtTime(s.endTime)}`,
            remaining: Number(s.remaining ?? 0),
          }));
        return { mode, slots: mapped };
      }
      return { mode, slots: [] };
    }

    const res = await fetch(`${API}/online-slots/available`, { credentials: "include" });
    if (res.ok) {
      const dateGroups: Array<{ date: string; slots: Array<{ id: number; startTime: string; endTime: string; isBooked: boolean; isExceeded: boolean }> }> = await res.json();
      const group = dateGroups.find(g => g.date === dateStr);
      if (group && Array.isArray(group.slots)) {
        return {
          mode,
          slots: group.slots
            .filter(s => !s.isBooked && !s.isExceeded)
            .map(s => ({
              id: s.id,
              startTime: s.startTime,
              endTime: s.endTime,
              label: `${fmtTime(s.startTime)} – ${fmtTime(s.endTime)}`,
            })),
        };
      }
    }
    return { mode, slots: [] };
  } catch (err) {
    console.error("fetchAvailableOnlineSlots error:", err);
  }
  return { mode: "TIME_BASED", slots: [] };
}



function DatePickerDMY({
  value,
  onChange,
  min,
  placeholder = "DD/MM/YYYY",
  required,
  className,
}: {
  value: string;
  onChange: (val: string) => void;
  min?: string;
  placeholder?: string;
  required?: boolean;
  className?: string;
}) {
  const hiddenInputRef = useRef<HTMLInputElement>(null);

  const toDisplay = (iso: string) => {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
  };

  const toIso = (dmy: string) => {
    const parts = dmy.split(/[\/\-\.]/);
    if (parts.length === 3) {
      const d = parts[0].padStart(2, "0");
      const m = parts[1].padStart(2, "0");
      const y = parts[2];
      if (y.length === 4) {
        const iso = `${y}-${m}-${d}`;
        const dt = new Date(`${iso}T00:00:00`);
        if (!isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === iso) {
          return iso;
        }
      }
    }
    return "";
  };

  const [text, setText] = useState(() => toDisplay(value));

  useEffect(() => {
    setText(toDisplay(value));
  }, [value]);

  const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setText(raw);
    const iso = toIso(raw);
    if (iso) {
      onChange(iso);
    } else if (raw === "") {
      onChange("");
    }
  };

  const handleBlur = () => {
    const iso = toIso(text);
    if (iso) {
      onChange(iso);
      setText(toDisplay(iso));
    } else if (text === "") {
      onChange("");
    } else {
      setText(toDisplay(value));
    }
  };

  return (
    <div className="relative flex items-center">
      <input
        type="text"
        value={text}
        onChange={handleTextChange}
        onBlur={handleBlur}
        placeholder={placeholder}
        required={required}
        maxLength={10}
        className={cn(
          "w-full border border-border bg-white rounded-xl pl-3 pr-9 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-primary/20",
          className
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        onClick={() => {
          try {
            hiddenInputRef.current?.showPicker();
          } catch {
            hiddenInputRef.current?.focus();
          }
        }}
        className="absolute right-2.5 text-muted-foreground hover:text-foreground transition-colors p-0.5 cursor-pointer"
        title="Open calendar"
      >
        <Calendar size={14} />
      </button>
      <input
        ref={hiddenInputRef}
        type="date"
        tabIndex={-1}
        min={min}
        value={value || ""}
        onChange={(e) => {
          const val = e.target.value;
          onChange(val);
          setText(toDisplay(val));
        }}
        className="sr-only absolute pointer-events-none opacity-0 w-0 h-0"
        aria-hidden="true"
      />
    </div>
  );
}

function RescheduleModal({ appt, onClose, onProposed }: { appt: Appt | any; onClose: () => void; onProposed: (a: any) => void }) {
  const isOnline = Boolean((appt as any).isOnline || (appt as any).type === "online");
  const today = todayIST();
  const [targetDate, setTargetDate] = useState("");
  const [selectedTime, setSelectedTime] = useState("");
  const [selectedSlotId, setSelectedSlotId] = useState<number | undefined>(undefined);
  const [selectedSessionKey, setSelectedSessionKey] = useState<"morning" | "evening" | undefined>(undefined);
  const [onlineSlots, setOnlineSlots] = useState<Array<{ id: number; startTime: string; endTime: string; label: string; remaining?: number }>>([]);
  const [onlineMode, setOnlineMode] = useState<"TIME_BASED" | "TOKEN_BASED">("TIME_BASED");
  const [offlineSessions, setOfflineSessions] = useState<OfflineSessionOption[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!targetDate) {
      setOnlineSlots([]);
      setOfflineSessions([]);
      setSelectedTime("");
      setSelectedSlotId(undefined);
      setSelectedSessionKey(undefined);
      return;
    }
    let alive = true;
    setLoadingSlots(true);
    if (isOnline) {
      fetchAvailableOnlineSlots(targetDate).then(({ mode, slots }) => {
        if (!alive) return;
        setOnlineMode(mode);
        setOnlineSlots(slots);
        setSelectedTime("");
        setSelectedSlotId(undefined);
      }).finally(() => { if (alive) setLoadingSlots(false); });
    } else {
      fetchAvailableOfflineSessions(targetDate).then((sessions) => {
        if (!alive) return;
        setOfflineSessions(sessions);
        setSelectedTime("");
        setSelectedSessionKey(undefined);
      }).finally(() => { if (alive) setLoadingSlots(false); });
    }
    return () => { alive = false; };
  }, [targetDate, isOnline]);

  async function submitReschedule() {
    if (!targetDate) {
      setError("Please select a date.");
      return;
    }
    if (targetDate < today) {
      setError("Past dates are not allowed. Please select an upcoming date.");
      return;
    }
    if (isOnline && !selectedSlotId) {
      setError("Please select an available online slot.");
      return;
    }
    if (!isOnline && !selectedTime) {
      setError("Please select a consultation session.");
      return;
    }

    setError("");
    setLoading(true);
    try {
      const payload = isOnline
        ? { date: targetDate, timeSlot: selectedTime, slotId: selectedSlotId, type: "online" }
        : { date: targetDate, timeSlot: selectedTime, sessionName: selectedSessionKey };

      const url = isOnline
        ? `/online-appointments/admin/${appt.id}/reschedule`
        : `/appointments/${appt.id}/reschedule`;

      const updated = await apiFetch(url, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });

      onProposed(updated);
      onClose();
    } catch (e: any) {
      setError(e.message || "Failed to reschedule appointment.");
    } finally {
      setLoading(false);
    }
  }

  const isSubmitDisabled = loading || !targetDate || (isOnline ? !selectedSlotId : !selectedTime);

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="relative bg-white rounded-3xl border border-[#EAE6DF] shadow-2xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close reschedule dialog"
          className="absolute top-5 right-5 p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-gray-100 transition-colors cursor-pointer"
        >
          <X size={20} />
        </button>

        <div className="flex items-start gap-3.5 pr-8 mb-4">
          <div className="w-10 h-10 rounded-xl bg-[#FDF2EE] border border-[#F8D8CC] text-[#D95B2F] flex items-center justify-center shrink-0 mt-0.5">
            <CalendarClock size={20} />
          </div>
          <div>
            <h3 className="font-sans font-bold text-lg text-foreground leading-snug">
              Reschedule Appointment
            </h3>
            <p className="text-muted-foreground text-xs mt-0.5">
              Patient: <strong className="text-foreground">{appt.patientName}</strong> · Current: {fmtFull(appt.date)} {appt.timeSlot}
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-4 p-2.5 rounded-xl bg-white border border-gray-200 text-black text-xs font-medium">
            {error}
          </div>
        )}

        <div className="space-y-4 mb-6">
          <div>
            <label className="flex items-center gap-2 text-xs font-bold text-foreground mb-2">
              <Calendar size={14} className="text-[#D95B2F]" />
              <span>Select New Appointment Date</span>
            </label>
            <input
              type="date"
              min={today}
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl border-2 border-[#D95B2F]/70 bg-white text-sm font-semibold text-foreground outline-none focus:border-[#D95B2F]"
            />
          </div>

          <div>
            <div className="flex items-center gap-2 text-xs font-bold text-foreground mb-2">
              <Clock size={14} className="text-foreground" />
              <span>
                {isOnline ? "Available Online Slots" : "Available Consultation Sessions"}{" "}
                {loadingSlots && <span className="text-[11px] font-normal text-muted-foreground">(checking...)</span>}
              </span>
            </div>

            {isOnline ? (
              onlineSlots.length === 0 ? (
                <div className="p-4 rounded-xl border border-border bg-muted/20 text-xs text-muted-foreground text-center">
                  No available online slots for this date.
                </div>
              ) : onlineMode === "TOKEN_BASED" ? (
                <div className="space-y-2.5">
                  {onlineSlots.map((slot) => {
                    const active = selectedSlotId === slot.id;
                    return (
                      <button
                        key={slot.id}
                        type="button"
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          setSelectedTime(slot.label);
                        }}
                        className={cn(
                          "w-full p-3.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer",
                          active
                            ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                            : "bg-white text-foreground border-border hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                        )}
                      >
                        <div>
                          <div className="text-xs sm:text-sm font-bold flex items-center gap-1.5">
                            <Video size={14} className={active ? "text-white" : "text-[#D95B2F]"} />
                            <span>{slot.label}</span>
                          </div>
                          <div className={cn("text-[11px] mt-0.5", active ? "text-white/90" : "text-muted-foreground")}>
                            Online Token Session
                          </div>
                        </div>
                        <span
                          className={cn(
                            "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                            active
                              ? "bg-white text-[#D95B2F]"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          )}
                        >
                          {slot.remaining ?? 0} {(slot.remaining ?? 0) === 1 ? "Token" : "Tokens"} Available
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                (() => {
                  const sessionRange = `${fmtTime(onlineSlots[0].startTime)} – ${fmtTime(onlineSlots[onlineSlots.length - 1].endTime)}`;
                  const active = Boolean(selectedSlotId && onlineSlots.some((s) => s.id === selectedSlotId));
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSlotId(onlineSlots[0].id);
                        setSelectedTime(onlineSlots[0].label);
                      }}
                      className={cn(
                        "w-full p-3.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer",
                        active
                          ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                          : "bg-white text-foreground border-border hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                      )}
                    >
                      <div>
                        <div className="text-xs sm:text-sm font-bold flex items-center gap-1.5">
                          <Video size={14} className={active ? "text-white" : "text-[#D95B2F]"} />
                          <span>{sessionRange}</span>
                        </div>
                        <div className={cn("text-[11px] mt-0.5", active ? "text-white/90" : "text-muted-foreground")}>
                          Online Consultation Session
                        </div>
                      </div>
                      <span
                        className={cn(
                          "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                          active
                            ? "bg-white text-[#D95B2F]"
                            : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        )}
                      >
                        {onlineSlots.length} {onlineSlots.length === 1 ? "Slot" : "Slots"} Available
                      </span>
                    </button>
                  );
                })()
              )
            ) : offlineSessions.length === 0 ? (
              <div className="p-4 rounded-xl border border-border bg-muted/20 text-xs text-muted-foreground text-center">
                No consultation sessions available for this date.
              </div>
            ) : (
              <div className="space-y-2.5">
                {offlineSessions.map((sess) => {
                  const active = selectedSessionKey === sess.key;
                  return (
                    <button
                      key={sess.key}
                      type="button"
                      disabled={!sess.isAvailable}
                      onClick={() => {
                        setSelectedSessionKey(sess.key);
                        setSelectedTime(sess.label);
                      }}
                      className={cn(
                        "w-full p-4 rounded-2xl border text-left transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-3",
                        active
                          ? "border-[#D95B2F] bg-[#D95B2F] text-white shadow-sm"
                          : "border-border bg-white text-foreground hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                      )}
                    >
                      <div>
                        <div className={cn("text-sm font-bold", active ? "text-white" : "text-foreground")}>
                          {sess.label}
                        </div>
                        <div className={cn("text-xs mt-0.5", active ? "text-white/90" : "text-muted-foreground")}>
                          {sess.key === "morning" ? "Morning Consultation" : "Evening Consultation"}
                        </div>
                      </div>
                      <span
                        className={cn(
                          "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                          active
                            ? "bg-white text-[#D95B2F]"
                            : sess.isAvailable
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            : "bg-red-50 text-red-600 border border-red-200"
                        )}
                      >
                        {sess.isAvailable
                          ? `${sess.remaining} ${
                              sess.remaining === 1
                                ? (sess.schedulingType === "TOKEN_BASED" ? "Token" : "Slot")
                                : (sess.schedulingType === "TOKEN_BASED" ? "Tokens" : "Slots")
                            } Available`
                          : "Unavailable"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-border/60">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 border border-border rounded-xl text-xs font-semibold text-foreground bg-white hover:bg-muted/30 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submitReschedule}
            disabled={isSubmitDisabled}
            className="px-5 py-2.5 bg-[#EA580C] hover:bg-[#D95B2F] text-white rounded-xl text-xs font-bold disabled:opacity-60 transition-colors shadow-sm cursor-pointer inline-flex items-center gap-1.5"
          >
            {loading && <Loader2 size={13} className="animate-spin" />}
            {loading ? "Rescheduling..." : "Reschedule"}
          </button>
        </div>
      </div>
    </div>
  );
}

type BulkRescheduleItem = {
  id: number;
  patientName: string;
  patientCode?: string | null;
  date: string;
  timeSlot?: string | null;
};

function BulkRescheduleModal({
  pendingItems,
  isOnline,
  onClose,
  onCompleted,
}: {
  pendingItems: BulkRescheduleItem[];
  isOnline: boolean;
  onClose: () => void;
  onCompleted: (updatedItems: any[]) => void;
}) {
  const today = todayIST();
  const [selectedIds, setSelectedIds] = useState<number[]>(() => pendingItems.map((a) => a.id));
  const [patientSearch, setPatientSearch] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [selectedTime, setSelectedTime] = useState("");
  const [selectedSlotId, setSelectedSlotId] = useState<number | undefined>(undefined);
  const [selectedSessionKey, setSelectedSessionKey] = useState<"morning" | "evening" | undefined>(undefined);
  const [onlineSlots, setOnlineSlots] = useState<Array<{ id: number; startTime: string; endTime: string; label: string; remaining?: number }>>([]);
  const [onlineMode, setOnlineMode] = useState<"TIME_BASED" | "TOKEN_BASED">("TIME_BASED");
  const [offlineSessions, setOfflineSessions] = useState<OfflineSessionOption[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!targetDate) {
      setOnlineSlots([]);
      setOfflineSessions([]);
      setSelectedTime("");
      setSelectedSlotId(undefined);
      setSelectedSessionKey(undefined);
      return;
    }
    let alive = true;
    setLoadingSlots(true);
    if (isOnline) {
      fetchAvailableOnlineSlots(targetDate)
        .then(({ mode, slots }) => {
          if (!alive) return;
          setOnlineMode(mode);
          setOnlineSlots(slots);
          setSelectedTime("");
          setSelectedSlotId(undefined);
        })
        .finally(() => {
          if (alive) setLoadingSlots(false);
        });
    } else {
      fetchAvailableOfflineSessions(targetDate)
        .then((sessions) => {
          if (!alive) return;
          setOfflineSessions(sessions);
          setSelectedTime("");
          setSelectedSessionKey(undefined);
        })
        .finally(() => {
          if (alive) setLoadingSlots(false);
        });
    }
    return () => {
      alive = false;
    };
  }, [targetDate, isOnline]);

  const toggleId = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  async function rescheduleSelected() {
    if (selectedIds.length === 0) {
      setError("Please select at least one pending patient.");
      return;
    }
    if (!targetDate) {
      setError("Please select a new appointment date.");
      return;
    }
    if (targetDate < today) {
      setError("Past dates are not allowed. Please select an upcoming date.");
      return;
    }
    if (isOnline && !selectedSlotId) {
      setError("Please select an available online slot.");
      return;
    }
    if (isOnline && onlineMode === "TIME_BASED" && onlineSlots.length < selectedIds.length) {
      setError(
        `Only ${onlineSlots.length} online slot${onlineSlots.length === 1 ? "" : "s"} available for this date, but ${selectedIds.length} patients are selected.`
      );
      return;
    }
    if (isOnline && onlineMode === "TOKEN_BASED") {
      const chosenSlot = onlineSlots.find((s) => s.id === selectedSlotId);
      const rem = chosenSlot?.remaining ?? 0;
      if (rem < selectedIds.length) {
        setError(
          `Only ${rem} online token${rem === 1 ? "" : "s"} available in this session, but ${selectedIds.length} patients are selected.`
        );
        return;
      }
    }
    if (!isOnline && !selectedTime) {
      setError("Please select a consultation session.");
      return;
    }

    setError("");
    setLoading(true);
    try {
      const updatedItems: any[] = [];
      for (let i = 0; i < selectedIds.length; i++) {
        const id = selectedIds[i];
        const slot = isOnline
          ? (onlineMode === "TOKEN_BASED" ? onlineSlots.find((s) => s.id === selectedSlotId) : onlineSlots[i])
          : undefined;
        const payload = isOnline
          ? { date: targetDate, timeSlot: slot?.label || selectedTime, slotId: slot?.id || selectedSlotId, type: "online" }
          : { date: targetDate, timeSlot: selectedTime, sessionName: selectedSessionKey };
        const url = isOnline ? `/online-appointments/admin/${id}/reschedule` : `/appointments/${id}/reschedule`;
        const updated = await apiFetch(url, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        updatedItems.push(updated);
      }

      onCompleted(updatedItems);
      onClose();
    } catch (e: any) {
      setError(e?.message || "Failed to reschedule appointments.");
    } finally {
      setLoading(false);
    }
  }

  const isSubmitDisabled =
    loading || selectedIds.length === 0 || !targetDate || (isOnline ? !selectedSlotId : !selectedTime);

  const filteredPendingItems = pendingItems.filter((a) => {
    const q = patientSearch.trim().toLowerCase();
    if (!q) return true;
    return (a.patientName || "").toLowerCase().includes(q);
  });
  const allSelected = pendingItems.length > 0 && selectedIds.length === pendingItems.length;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="relative bg-white rounded-3xl border border-[#EAE6DF] shadow-2xl w-full max-w-3xl p-6 max-h-[90vh] flex flex-col">
        <button
          type="button"
          onClick={onClose}
          disabled={loading}
          aria-label="Close reschedule dialog"
          className="absolute top-5 right-5 p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-gray-100 transition-colors cursor-pointer"
        >
          <X size={20} />
        </button>

        {/* Header */}
        <div className="flex items-start gap-3.5 pr-8 mb-5">
          <div className="w-10 h-10 rounded-full bg-[#FDF2EE] border border-[#F8D8CC] text-[#D95B2F] flex items-center justify-center shrink-0 mt-0.5">
            <CalendarClock size={20} />
          </div>
          <div>
            <h3 className="font-sans font-bold text-lg text-foreground leading-snug">
              Reschedule Pending Appointments
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Select patients and choose a new date and time.
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-3 p-2.5 rounded-xl bg-white border border-gray-200 text-black text-xs font-medium">
            {error}
          </div>
        )}

        <div className="overflow-y-auto pr-1 space-y-5 flex-1">
          {/* Selected Patients Card (NO tokens, NO Deselect All) */}
          <div className="rounded-2xl border border-border overflow-hidden bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[#FDF2EE] border-b border-[#F5E1D8]">
              <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                <Users size={15} className="text-[#D95B2F]" />
                <span>Selected Patients ({selectedIds.length})</span>
              </div>
              {pendingItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (allSelected) setSelectedIds([]);
                    else setSelectedIds(pendingItems.map((a) => a.id));
                  }}
                  className="flex items-center gap-2 text-xs font-semibold cursor-pointer"
                >
                  <span className={allSelected ? "text-[#D95B2F] font-bold" : "text-muted-foreground"}>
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
            <div className="p-2.5 border-b border-border/60 bg-white">
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-border bg-muted/20 focus-within:border-[#D95B2F] focus-within:bg-white transition-colors">
                <Search size={14} className="text-muted-foreground shrink-0" />
                <input
                  type="text"
                  value={patientSearch}
                  onChange={(e) => setPatientSearch(e.target.value)}
                  placeholder="Search patient by name..."
                  className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
                />
              </div>
            </div>

            {filteredPendingItems.length === 0 ? (
              <div className="p-5 text-center text-xs text-muted-foreground">
                {pendingItems.length === 0 ? "No pending appointments found." : "No patients match your search."}
              </div>
            ) : (
              <div className="max-h-36 overflow-y-auto divide-y divide-border/60">
                {filteredPendingItems.map((appt) => {
                  const checked = selectedIds.includes(appt.id);
                  return (
                    <label
                      key={appt.id}
                      className={cn(
                        "flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors text-xs",
                        checked ? "bg-[#FDF2EE]/40" : "hover:bg-muted/20"
                      )}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleId(appt.id)}
                          className="w-4 h-4 accent-[#D95B2F] rounded cursor-pointer shrink-0"
                        />
                        <span className="font-semibold text-foreground truncate">
                          {appt.patientName}
                        </span>
                      </div>
                      <span className="text-muted-foreground whitespace-nowrap shrink-0">
                        {appt.date ? fmtFull(appt.date) : "N/A"}{appt.timeSlot ? ` • ${appt.timeSlot}` : ""}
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
              <label className="flex items-center gap-2 text-xs font-bold text-foreground mb-2.5">
                <Calendar size={14} className="text-[#D95B2F]" />
                <span>Select New Appointment Date</span>
              </label>
              <RescheduleCalendar
                value={targetDate}
                minDate={today}
                onChange={(val) => setTargetDate(val)}
              />
            </div>

            <div>
              <div className="flex items-center gap-2 text-xs font-bold text-foreground mb-2.5">
                <Clock size={14} className="text-foreground" />
                <span>
                  {isOnline ? "Available Online Slots" : "Available Consultation Sessions"}{" "}
                  {loadingSlots && <span className="text-[11px] font-normal text-muted-foreground">(checking...)</span>}
                </span>
              </div>

              {isOnline ? (
                onlineSlots.length === 0 ? (
                  <div className="p-4 rounded-2xl border border-border bg-muted/20 text-xs text-muted-foreground text-center">
                    No available online slots for this date.
                  </div>
                ) : onlineMode === "TOKEN_BASED" ? (
                  <div className="space-y-2.5">
                    {onlineSlots.map((slot) => {
                      const active = selectedSlotId === slot.id;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          onClick={() => {
                            setSelectedSlotId(slot.id);
                            setSelectedTime(slot.label);
                          }}
                          className={cn(
                            "w-full p-4 rounded-2xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer",
                            active
                              ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                              : "bg-white text-foreground border-border hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                          )}
                        >
                          <div>
                            <div className="text-sm font-bold flex items-center gap-1.5">
                              <span>{slot.label}</span>
                            </div>
                            <div className={cn("text-xs mt-1", active ? "text-white/90" : "text-muted-foreground")}>
                              Online Token Session
                            </div>
                          </div>
                          <span
                            className={cn(
                              "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                              active
                                ? "bg-white text-[#D95B2F]"
                                : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            )}
                          >
                            {slot.remaining ?? 0} {(slot.remaining ?? 0) === 1 ? "Token" : "Tokens"} Available
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  (() => {
                    const sessionRange = `${fmtTime(onlineSlots[0].startTime)} – ${fmtTime(onlineSlots[onlineSlots.length - 1].endTime)}`;
                    const active = Boolean(selectedSlotId && onlineSlots.some((s) => s.id === selectedSlotId));
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedSlotId(onlineSlots[0].id);
                          setSelectedTime(onlineSlots[0].label);
                        }}
                        className={cn(
                          "w-full p-4 rounded-2xl border text-left flex items-center justify-between gap-3 transition-all cursor-pointer",
                          active
                            ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                            : "bg-white text-foreground border-border hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                        )}
                      >
                        <div>
                          <div className="text-sm font-bold flex items-center gap-1.5">
                            <Video size={14} className={active ? "text-white" : "text-[#D95B2F]"} />
                            <span>{sessionRange}</span>
                          </div>
                          <div className={cn("text-xs mt-1", active ? "text-white/90" : "text-muted-foreground")}>
                            Online Consultation Session
                          </div>
                        </div>
                        <span
                          className={cn(
                            "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                            active
                              ? "bg-white text-[#D95B2F]"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          )}
                        >
                          {onlineSlots.length} {onlineSlots.length === 1 ? "Slot" : "Slots"} Available
                        </span>
                      </button>
                    );
                  })()
                )
              ) : offlineSessions.length === 0 ? (
                <div className="p-4 rounded-2xl border border-border bg-muted/20 text-xs text-muted-foreground text-center">
                  No consultation sessions available for this date.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {offlineSessions.map((sess) => {
                    const active = selectedSessionKey === sess.key;
                    return (
                      <button
                        key={sess.key}
                        type="button"
                        disabled={!sess.isAvailable}
                        onClick={() => {
                          setSelectedSessionKey(sess.key);
                          setSelectedTime(sess.label);
                        }}
                        className={cn(
                          "w-full p-4 rounded-2xl border text-left transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-3",
                          active
                            ? "border-[#D95B2F] bg-[#D95B2F] text-white shadow-sm"
                            : "border-border bg-white text-foreground hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                        )}
                      >
                        <div>
                          <div className={cn("text-sm font-bold", active ? "text-white" : "text-foreground")}>
                            {sess.label}
                          </div>
                          <div className={cn("text-xs mt-0.5", active ? "text-white/90" : "text-muted-foreground")}>
                            {sess.key === "morning" ? "Morning Consultation" : "Evening Consultation"}
                          </div>
                        </div>
                        <span
                          className={cn(
                            "text-xs font-bold px-3 py-1 rounded-full shrink-0",
                            active
                              ? "bg-white text-[#D95B2F]"
                              : sess.isAvailable
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-red-50 text-red-600 border border-red-200"
                          )}
                        >
                          {sess.isAvailable
                            ? `${sess.remaining} ${
                                sess.remaining === 1
                                  ? (sess.schedulingType === "TOKEN_BASED" ? "Token" : "Slot")
                                  : (sess.schedulingType === "TOKEN_BASED" ? "Tokens" : "Slots")
                              } Available`
                            : "Unavailable"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 mt-4 border-t border-border/60">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-6 py-2.5 border border-border rounded-full text-xs font-semibold text-foreground bg-white hover:bg-muted/30 transition-colors cursor-pointer disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={rescheduleSelected}
            disabled={isSubmitDisabled}
            className="px-7 py-2.5 bg-[#EA580C] hover:bg-[#D95B2F] text-white rounded-full text-xs font-bold disabled:opacity-60 transition-colors shadow-sm cursor-pointer inline-flex items-center gap-1.5"
          >
            {loading && <Loader2 size={13} className="animate-spin" />}
            {loading ? "Rescheduling..." : "Reschedule"}
          </button>
        </div>
      </div>
    </div>
  );
}

function FollowUpModal({ appt, onClose, onSet }: { appt: Appt; onClose: () => void; onSet: (a: Appt) => void }) {
  const [date, setDate] = useState(appt.followUpDate || "");
  const [loading, setLoading] = useState(false);
  const today = todayIST();
  async function save() {
    if (!date) return;
    setLoading(true);
    const updated = await apiFetch(`/appointments/${appt.id}/followup`, { method: "PATCH", body: JSON.stringify({ followUpDate: date }) });
    onSet(updated); onClose(); setLoading(false);
  }
  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-xs p-6">
        <h3 className="font-sans font-bold text-lg mb-4">Set Follow-up Date</h3>
        <input type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)}
          className="w-full border border-border rounded-xl px-3 py-2.5 text-sm mb-5 focus:outline-none focus:ring-2 focus:ring-primary/20" />
        <div className="flex gap-3">
          <button onClick={onClose} className="flex-1 py-3 border border-border rounded-xl text-sm font-semibold text-muted-foreground">Cancel</button>
          <button onClick={save} disabled={!date || loading}
            className="flex-1 py-3 bg-primary text-white rounded-xl text-sm font-bold disabled:opacity-60">
            {loading ? "..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}

function OfflineDeleteConfirmModal({
  appt,
  onClose,
  onConfirm,
}: {
  appt: Appt;
  onClose: () => void;
  onConfirm: (id: number) => void;
}) {
  const patientId = (appt as any).patientCode || "—";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl border border-border shadow-2xl w-full max-w-sm overflow-hidden p-6">
        <div className="flex items-center gap-3 text-red-600 mb-3">
          <div className="p-3 bg-red-100 rounded-2xl">
            <Trash2 size={22} />
          </div>
          <div>
            <h3 className="font-bold text-base text-foreground">Delete Appointment</h3>
            <p className="text-xs text-muted-foreground">This action cannot be undone.</p>
          </div>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed my-4">
          Are you sure you want to permanently delete the offline appointment for{" "}
          <span className="font-bold text-foreground">{appt.patientName}</span> ({patientId})?
        </p>

        <div className="flex gap-2 justify-end mt-6">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:bg-muted transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm(appt.id);
              onClose();
            }}
            className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-colors shadow-sm cursor-pointer"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

type CancelModalTarget = {
  id: number;
  patientName: string;
  patientCode?: string | null;
  status: string;
  isOnline: boolean;
  date?: string;
};

function CancelConfirmModal({
  appt,
  isCancelling = false,
  onClose,
  onConfirm,
}: {
  appt: CancelModalTarget;
  isCancelling?: boolean;
  onClose: () => void;
  onConfirm: (target: CancelModalTarget) => Promise<void> | void;
}) {
  const patientId = appt.patientCode || "—";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4">
      <div className="relative bg-white rounded-2xl border border-[#EAE6DF] shadow-2xl w-full max-w-sm p-6 space-y-4">
        <button
          type="button"
          onClick={onClose}
          disabled={isCancelling}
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
            <h3 className="text-base font-bold text-[#1E293B]">Cancel</h3>
            <p className="text-xs text-[#64748B]">
              {appt.patientName} &bull; {patientId}
            </p>
          </div>
        </div>
        <p className="text-sm text-[#475569]">
          Are you sure you want to cancel this appointment
          {appt.date ? (
            <>
              {" "}for <span className="font-semibold text-[#1E293B]">{appt.date}</span>
            </>
          ) : null}
          ?
        </p>
        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isCancelling}
            className="px-4 py-2 rounded-xl border border-[#E5E2DC] text-xs font-semibold text-[#475569] hover:bg-[#FAF9F6] cursor-pointer disabled:opacity-60"
          >
            Keep
          </button>
          <button
            type="button"
            onClick={() => onConfirm(appt)}
            disabled={isCancelling}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D95B2F] hover:bg-[#D95B2F]/90 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
          >
            {isCancelling && <Loader2 size={13} className="animate-spin" />}
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Prescription Upload (Online) ─────────────────────────────────
function PrescriptionUpload({ apptId, prescription, onUploaded }: {
  apptId: number; prescription: Prescription | null; onUploaded: (rx: Prescription) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [uploaded, setUploaded] = useState(false);

  function handleFile(file: File) { setErr(""); setUploaded(false); setPreview(URL.createObjectURL(file)); setPendingFile(file); }

  async function confirmUpload() {
    if (!pendingFile) return;
    setUploading(true); setErr("");
    try {
      const urlRes = await fetch(`${BASE}/api/storage/uploads/request-url`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: pendingFile.name, contentType: pendingFile.type, size: pendingFile.size }),
      });
      if (!urlRes.ok) throw new Error("Upload URL failed");
      const { uploadURL, objectPath } = await urlRes.json();
      const upRes = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": pendingFile.type }, body: pendingFile });
      if (!upRes.ok) throw new Error("Upload failed");
      const saveRes = await fetch(`${BASE}/api/online-appointments/admin/${apptId}/prescription`, {
        method: "PUT", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photoObjectPath: objectPath }),
      });
      if (!saveRes.ok) throw new Error("Save failed");
      const rx = await saveRes.json();
      setUploaded(true);
      setTimeout(() => { setPreview(null); setPendingFile(null); setUploaded(false); onUploaded(rx); }, 800);
    } catch (e: any) { setErr(e.message || "Upload failed"); }
    finally { setUploading(false); }
  }

  const existingImg = prescription?.photoObjectPath
    ? `${BASE}/api/storage${prescription.photoObjectPath}`
    : null;

  return (
    <div className="space-y-3">
      {/* Preview selected file */}
      {preview ? (
        <div className="space-y-3">
          <div className="relative rounded-2xl overflow-hidden border-2 border-[#1a3d2b]/25 bg-gray-50 shadow-sm">
            <img src={preview} alt="Preview" className="w-full max-h-52 object-contain" />
            {!uploading && !uploaded && (
              <button
                onClick={() => { setPreview(null); setPendingFile(null); }}
                className="absolute top-2 right-2 w-7 h-7 bg-black/50 hover:bg-black/70 text-white rounded-full flex items-center justify-center transition-colors"
              >
                <X size={13} />
              </button>
            )}
          </div>
          {err && (
            <p className="text-xs text-black bg-white border border-gray-200 rounded-xl px-3 py-2 flex items-center gap-1.5">
              <AlertCircle size={11} />{err}
            </p>
          )}
          <button
            onClick={confirmUpload}
            disabled={uploading || uploaded}
            className={cn(
              "w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-bold transition-all",
              uploaded
                ? "bg-emerald-500 text-white"
                : "bg-[#1a3d2b] text-white hover:bg-[#15322a] disabled:opacity-70"
            )}
          >
            {uploading
              ? <><Loader2 size={14} className="animate-spin" /> Uploading…</>
              : uploaded
                ? <><CheckCircle2 size={14} /> Saved!</>
                : <><Upload size={14} /> Save Prescription</>
            }
          </button>
        </div>
      ) : (
        /* Upload zone */
        <div className="space-y-2">
          {existingImg && (
            <div className="relative rounded-2xl overflow-hidden border border-border bg-gray-50 group">
              <img src={existingImg} alt="Prescription" className="w-full max-h-44 object-contain" />
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors" />
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col items-center justify-center gap-2 py-4 bg-[#1a3d2b]/5 hover:bg-[#1a3d2b]/10 border border-[#1a3d2b]/20 hover:border-[#1a3d2b]/40 rounded-xl cursor-pointer transition-all group">
              <Camera size={20} className="text-[#1a3d2b]/70 group-hover:text-[#1a3d2b] transition-colors" />
              <span className="text-xs font-semibold text-[#1a3d2b]/70 group-hover:text-[#1a3d2b]">Take Photo</span>
              <input type="file" accept="image/*" capture="environment" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); }} />
            </label>
            <label className="flex flex-col items-center justify-center gap-2 py-4 bg-muted/30 hover:bg-muted/60 border border-border hover:border-muted-foreground/30 rounded-xl cursor-pointer transition-all group">
              <Upload size={20} className="text-muted-foreground/60 group-hover:text-muted-foreground transition-colors" />
              <span className="text-xs font-semibold text-muted-foreground/60 group-hover:text-muted-foreground">
                {existingImg ? "Replace File" : "Upload File"}
              </span>
              <input type="file" accept="image/*,application/pdf" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); }} />
            </label>
          </div>
          {existingImg && prescription?.updatedAt && (
            <p className="text-[10px] text-center text-muted-foreground">
              Last updated {new Date(prescription.updatedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// ── Admin Call Overlay + Online Appointment Card ─────────────────
function AdminCallOverlay({ apptId, patientName, onLeave }: { apptId: number; patientName: string; onLeave: () => void }) {
  const [creds, setCreds] = useState<{ token: string; roomName: string; serverUrl: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`${BASE}/api/livekit/admin-token/${apptId}`, { credentials: "include" });
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e?.message || "Could not join"); }
        setCreds(await r.json());
      } catch (e: any) { setError(e.message || "Could not join the call"); }
      finally { setLoading(false); }
    })();
  }, [apptId]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#111]">
      {loading && (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <Loader2 size={32} className="animate-spin text-emerald-400 mx-auto mb-3" />
            <p className="text-white/60 text-sm">Joining call…</p>
          </div>
        </div>
      )}
      {error && (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="text-center max-w-sm">
            <AlertCircle size={32} className="text-red-400 mx-auto mb-3" />
            <p className="text-white font-semibold mb-1">Could not join</p>
            <p className="text-white/40 text-sm">{error}</p>
            <button onClick={onLeave} className="mt-4 px-4 py-2 rounded-xl bg-white/10 text-white text-sm hover:bg-white/20 transition-colors">Close</button>
          </div>
        </div>
      )}
      {creds && (
        <div className="flex-1 min-h-0">
          <React.Suspense fallback={<div className="h-full grid place-items-center text-white/70 text-sm">Loading call…</div>}>
            <AdminVideoRoom token={creds.token} serverUrl={creds.serverUrl} onLeave={onLeave} />
          </React.Suspense>
        </div>
      )}
    </div>
  );
}

function PrescriptionModal({
  appt,
  onClose,
  onUploaded,
}: {
  appt: OnlineAppt;
  onClose: () => void;
  onUploaded: (id: number, rx: Prescription) => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl border border-border shadow-2xl w-full max-w-lg overflow-hidden">
        <div className="p-4 border-b border-border flex items-center justify-between bg-muted/20">
          <div>
            <h3 className="font-bold text-base text-foreground">Upload / View Prescription</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Patient: <span className="font-semibold text-foreground">{appt.patient.name}</span> ({appt.patient.patientCode || `ID #${appt.patient.id}`})
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl border border-border hover:bg-muted text-muted-foreground transition-colors"
          >
            <X size={16} />
          </button>
        </div>
        <div className="p-5 max-h-[80vh] overflow-y-auto">
          <PrescriptionUpload
            apptId={appt.id}
            prescription={appt.prescription}
            onUploaded={(rx) => {
              onUploaded(appt.id, rx);
              onClose();
            }}
          />
        </div>
      </div>
    </div>
  );
}

function DeleteConfirmModal({
  appt,
  onClose,
  onConfirm,
}: {
  appt: OnlineAppt;
  onClose: () => void;
  onConfirm: (id: number) => void;
}) {
  const code = appt.patient.patientCode || `A00${appt.patient.id}`;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl border border-border shadow-2xl w-full max-w-sm overflow-hidden p-6">
        <div className="flex items-center gap-3 text-red-600 mb-3">
          <div className="p-3 bg-red-100 rounded-2xl">
            <Trash2 size={22} />
          </div>
          <div>
            <h3 className="font-bold text-base text-foreground">Delete Appointment</h3>
            <p className="text-xs text-muted-foreground">This action cannot be undone.</p>
          </div>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed my-4">
          Are you sure you want to delete the appointment for{" "}
          <span className="font-bold text-foreground">{appt.patient.name}</span> ({code})?
        </p>

        <div className="flex gap-2 justify-end mt-6">
          <button
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:bg-muted transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              onConfirm(appt.id);
              onClose();
            }}
            className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-colors shadow-sm"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

function useVisibleAppointmentObserver<T extends { id: number }>(
  containerRef: React.RefObject<HTMLDivElement | null>,
  appts: T[],
  onVisible?: (ids: number[]) => void,
) {
  const onVisibleRef = useRef(onVisible);
  useEffect(() => {
    onVisibleRef.current = onVisible;
  }, [onVisible]);

  useEffect(() => {
    const callback = onVisibleRef.current;
    if (!callback || appts.length === 0) return;
    const container = containerRef.current;
    if (!container) return;

    if (typeof IntersectionObserver === "undefined") {
      if (document.visibilityState === "visible") {
        callback(appts.map((a) => a.id));
      }
      return;
    }

    const observed = new Set<number>();
    const flushVisible = (entries: IntersectionObserverEntry[]) => {
      if (document.visibilityState !== "visible") return;
      const visibleIds: number[] = [];
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const rawId = (entry.target as HTMLElement).dataset.seenApptId;
        const id = rawId ? Number(rawId) : NaN;
        if (Number.isInteger(id) && id > 0 && !observed.has(id)) {
          observed.add(id);
          visibleIds.push(id);
        }
      }
      if (visibleIds.length > 0) {
        onVisibleRef.current?.(visibleIds);
      }
    };

    const observer = new IntersectionObserver(flushVisible, { threshold: 0.1 });
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-seen-appt-id]"));
    rows.forEach((row) => observer.observe(row));

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      const vh = window.innerHeight || document.documentElement.clientHeight;
      const visibleIds: number[] = [];
      for (const row of rows) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < vh) {
          const rawId = row.dataset.seenApptId;
          const id = rawId ? Number(rawId) : NaN;
          if (Number.isInteger(id) && id > 0 && !observed.has(id)) {
            observed.add(id);
            visibleIds.push(id);
          }
        }
      }
      if (visibleIds.length > 0) {
        onVisibleRef.current?.(visibleIds);
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [containerRef, appts]);
}

function OnlineAppointmentsTable({
  appts,
  onJoinToggle,
  onRenotify,
  onNextNotify,
  notifyingId,
  onJoinCall,
  onPrescriptionClick,
  onCancel,
  onReschedule,
  onDelete,
  onResetToPending,
  onMarkDone,
  currentPage,
  totalItems,
  pageSize = 10,
  onPageChange,
  showTokenColumn = true,
  onAppointmentsVisible,
}: {
  appts: OnlineAppt[];
  showTokenColumn?: boolean;
  onJoinToggle: (id: number, enable: boolean) => void;
  onRenotify: (id: number) => void;
  onNextNotify: (id: number) => void;
  notifyingId?: number | null;
  onJoinCall?: (appt: OnlineAppt) => void;
  onPrescriptionClick: (appt: OnlineAppt) => void;
  onCancel: (appt: OnlineAppt) => void;
  onReschedule?: (appt: OnlineAppt) => void;
  onDelete: (id: number) => void;
  onResetToPending: (id: number) => void;
  onMarkDone: (id: number) => void;
  currentPage?: number;
  totalItems?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  onAppointmentsVisible?: (ids: number[]) => void;
}) {
  const [deletingAppt, setDeletingAppt] = useState<OnlineAppt | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  useVisibleAppointmentObserver(tableContainerRef, appts, onAppointmentsVisible);

  return (
    <div ref={tableContainerRef} className={cn("bg-white rounded-2xl border border-border shadow-sm overflow-hidden flex flex-col", (totalItems ?? 0) > (pageSize ?? 10) && "min-h-[580px]")}>
      {deletingAppt && (
        <DeleteConfirmModal
          appt={deletingAppt}
          onClose={() => setDeletingAppt(null)}
          onConfirm={onDelete}
        />
      )}
      <div className="flex-1 overflow-x-auto">
        <table className="w-full text-left text-sm border-collapse">
          <thead className="bg-muted/50 text-muted-foreground text-xs font-semibold tracking-wider border-b border-border">
            <tr>
              <th className="py-3.5 px-4">Patient ID</th>
              {showTokenColumn && <th className="py-3.5 px-4">Token</th>}
              <th className="py-3.5 px-4">Name</th>
              <th className="py-3.5 px-4">Date & Time</th>
              {/* <th className="py-3.5 px-4">Type</th> */}
              <th className="py-3.5 px-4">Phone</th>
              <th className="py-3.5 px-4">Status</th>
              <th className="py-3.5 px-4 text-left">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-xs">
            {appts.map((appt) => {
              const code = appt.patient.patientCode || `A00${appt.patient.id}`;
              const rawToken = appt.schedulingType === "TIME_BASED" ? null : (appt.tokenNumber || (appt as any).token);
              const token = rawToken ? formatToken(rawToken) : null;
              const slotTime = appt.slot ? `${fmtTime(appt.slot.startTime)} – ${fmtTime(appt.slot.endTime)}` : "";
              const dateStr = appt.slot?.date ? `${fmtFull(appt.slot.date)} ${slotTime}` : "";
              const hasRx = !!appt.prescription?.photoObjectPath;
              const isExpanded = expanded === appt.id;
              const isPassed = isAppointmentDatePassed(appt.slot?.date);

              return (
                <React.Fragment key={appt.id}>
                  <tr data-seen-appt-id={appt.id} className="hover:bg-muted/20 transition-colors">
                    {/* 1. Patient ID */}
                    <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                      <span className="inline-block bg-[#D95B2F1A] text-[#D95B2F] border border-[#1a3d2b]/15 px-2.5 py-1 rounded-lg text-xs">
                        {code}
                      </span>
                    </td>

                    {/* 2. Token */}
                    {showTokenColumn && (
                      <td className="py-3.5 px-4 font-mono font-bold whitespace-nowrap">
                        {token ? (
                          <span className="inline-block bg-orange-50 text-[#D95B2F] border border-orange-200 px-2.5 py-1 rounded-lg text-xs">
                            {token}
                          </span>
                        ) : (
                          <span className="text-muted-foreground text-xs italic font-normal">—</span>
                        )}
                      </td>
                    )}

                    {/* 3. Name */}
                    <td className="py-3.5 px-4 font-semibold text-foreground">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span className="text-sm font-bold text-foreground">{appt.patient.name}</span>
                        {(appt.status === "rescheduled" ||
                          appt.status === "reschedule_proposed" ||
                          appt.status === "reschedule_accepted") && (
                          <span className="inline-flex items-center rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-semibold text-orange-700 border border-orange-200">
                            Rescheduled
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 3. Date & Time */}
                    <td className="py-3.5 px-4 text-muted-foreground whitespace-nowrap">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <Calendar size={12} className="text-[#1a3d2b]" />
                        {appt.slot?.date ? fmtFull(appt.slot.date) : "N/A"}
                      </div>
                      {slotTime && (
                        <div className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5">
                          <Clock size={11} /> {slotTime}
                        </div>
                      )}
                    </td>

                    {/* 5. Phone */}
                    <td className="py-3.5 px-4 text-muted-foreground font-mono whitespace-nowrap">
                      {appt.patient.phone || "N/A"}
                    </td>

                    {/* 6. Status */}
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {appt.joinEnabled && appt.patientJoinedAt ? (
                        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-600 text-white animate-pulse">
                          🟢 Patient Joined
                        </span>
                      ) : appt.joinEnabled ? (
                        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500 text-white animate-pulse">
                          🟢 Live Session
                        </span>
                      ) : (() => {
                        const normalizedStatus = normalizeAppointmentStatus(appt.status);
                        const displayStatus =
                          normalizedStatus === "rescheduled" || normalizedStatus === "reschedule_proposed"
                            ? "pending"
                            : normalizedStatus;
                        return (
                          <span className={cn(
                            "text-[10px] font-bold tracking-wide px-2.5 py-0.5 rounded-full border capitalize",
                            ONLINE_STATUS_COLORS[displayStatus] || "bg-gray-100 text-gray-600 border-gray-200"
                          )}>
                            {ONLINE_STATUS_LABELS[displayStatus] || displayStatus}
                          </span>
                        );
                      })()}
                    </td>

                    {/* 7. Actions */}
                    <td className="py-3.5 px-4 text-left whitespace-nowrap">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {appt.status === "cancelled" ? (
                            // Cancelled Online appointment: NO action buttons
                            null
                          ) : appt.status === "reschedule_proposed" || appt.status === "rescheduled" ? (
                            <>
                              <button
                                onClick={() => onCancel(appt)}
                                className="flex items-center gap-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                              >
                                <XCircle size={12} /> Cancel
                              </button>
                            </>
                          ) : isPassed && appt.status !== "completed" ? (
                            <>
                              <button
                                onClick={() => onCancel(appt)}
                                className="flex items-center gap-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                              >
                                <XCircle size={12} /> Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              {/* Enable Join / Join Call / End Session / Re-notify */}
                              {appt.joinEnabled && onJoinCall && (
                                <button
                                  onClick={() => onJoinCall(appt)}
                                  className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm transition-colors inline-flex items-center gap-1 cursor-pointer"
                                  title="Join live video call meeting"
                                >
                                  <Video size={11} /> Join Call
                                </button>
                              )}
                              {appt.joinEnabled && (
                                <button
                                  onClick={() => onRenotify(appt.id)}
                                  className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-blue-100 text-blue-700 hover:bg-blue-200 border border-blue-200 transition-colors inline-flex items-center gap-1 cursor-pointer"
                                  title="Re-send chime + voice alert"
                                >
                                  <Bell size={11} /> Re-Notify
                                </button>
                              )}
                              {(appt.joinEnabled || appt.status !== "completed") && (
                                <button
                                  onClick={() => onJoinToggle(appt.id, !appt.joinEnabled)}
                                  className={cn(
                                    "px-3 py-1.5 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-1.5 shadow-sm cursor-pointer",
                                    appt.joinEnabled
                                      ? "bg-red-100 text-red-700 hover:bg-red-200 border border-red-200"
                                      : "bg-emerald-600 text-white hover:bg-emerald-700"
                                  )}
                                >
                                  {appt.joinEnabled ? <Square size={12} /> : <Play size={12} />}
                                  {appt.joinEnabled ? "End Session" : "Call In"}
                                </button>
                              )}

                              {/* Next Notify / Re-Notify — shown right after Call In for pending/confirmed online consultations */}
                              {(appt.status === "pending" || appt.status === "confirmed") &&
                                !appt.joinEnabled && (
                                  <button
                                    type="button"
                                    disabled={notifyingId === appt.id}
                                    onClick={() => onNextNotify(appt.id)}
                                    className="px-3 py-1.5 rounded-xl text-xs font-bold border border-[#F5C2AF] bg-[#FDF2EE] text-[#D65A2F] hover:bg-[#FAE4DC] transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                                    title={appt.nextNotifiedAt ? "Re-notify patient" : "Notify patient they are next"}
                                  >
                                    {notifyingId === appt.id ? (
                                      <Loader2 size={12} className="animate-spin" />
                                    ) : (
                                      <Bell size={12} />
                                    )}
                                    <span>{appt.nextNotifiedAt ? "Re-Notify" : "Notify"}</span>
                                  </button>
                                )}

                              {/* Mark as Done — shown when pending or confirmed */}
                              {(appt.status === "pending" || appt.status === "confirmed") && (
                                <button
                                  onClick={() => onMarkDone(appt.id)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                                  title="Mark appointment as done"
                                >
                                  <CheckCircle2 size={12} />
                                  <span>Mark as Done</span>
                                </button>
                              )}

                              {/* Reset to Pending — only show when completed */}
                              {appt.status === "completed" && (
                                <button
                                  onClick={() => onResetToPending(appt.id)}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                                  title="Reset appointment to pending"
                                >
                                  <RotateCcw size={12} />
                                  <span>Reset to Pending</span>
                                </button>
                              )}
                            </>
                          )}
                        </div>

                        <button
                          onClick={() => setExpanded(isExpanded ? null : appt.id)}
                          className="p-1.5 rounded-xl border border-border text-muted-foreground hover:bg-muted transition-colors cursor-pointer shrink-0 ml-auto"
                          title={isExpanded ? "Hide Details" : "View Details"}
                        >
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr className="bg-muted/20">
                      <td colSpan={showTokenColumn ? 7 : 6} className="px-6 py-4 border-b border-border space-y-2 text-xs">
                        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                          <div className="text-xs">
                            {appt.patient.email && (
                              <>
                                <span className="font-semibold text-foreground">Email: </span>
                                <span className="text-muted-foreground">{appt.patient.email}</span>
                              </>
                            )}
                          </div>
                          {appt.status !== "cancelled" && (
                            <button
                              type="button"
                              onClick={() => onPrescriptionClick(appt)}
                              className={cn(
                                "px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors inline-flex items-center gap-1.5 cursor-pointer shrink-0",
                                hasRx
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                                  : "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100"
                              )}
                            >
                              <ImageIcon size={12} />
                              {hasRx ? "View Rx" : "Upload Rx"}
                            </button>
                          )}
                        </div>

                        {/* Reason and Delete button on the line after the single divider line */}
                        <div className="pt-3 mt-3 border-border/60 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                          <div className="text-xs text-muted-foreground flex-1 pr-4 leading-relaxed">
                            <span className="font-semibold text-foreground">Reason: </span>
                            <span>{appt.reason || "N/A"}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setDeletingAppt(appt)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300 text-xs font-semibold transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 size={13} /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {totalItems !== undefined && currentPage !== undefined && onPageChange && (
        <AdminPagination
          currentPage={currentPage}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={onPageChange}
          itemLabel="online appointments"
        />
      )}
    </div>
  );
}

function OfflineAppointmentsTable({
  appts,
  onApprove,
  onReschedule,
  onCancel,
  onPay,
  onSendToDoctor,
  onFollowUp,
  onPrintReceipt,
  onDelete,
  updatingId,
  currentPage,
  totalItems,
  pageSize = 10,
  onPageChange,
  showTokenColumn = true,
  onAppointmentsVisible,
}: {
  appts: Appt[];
  showTokenColumn?: boolean;
  onApprove: (id: number) => void;
  onReschedule: (appt: Appt) => void;
  onCancel: (appt: Appt) => void;
  onPay: (appt: Appt) => void;
  onSendToDoctor: (id: number) => void;
  onFollowUp: (appt: Appt) => void;
  onPrintReceipt: (appt: Appt) => void;
  onDelete: (appt: Appt) => void;
  updatingId?: number | null;
  currentPage?: number;
  totalItems?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  onAppointmentsVisible?: (ids: number[]) => void;
}) {
  const [expanded, setExpanded] = useState<number | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const todayDate = todayIST();
  useVisibleAppointmentObserver(tableContainerRef, appts, onAppointmentsVisible);

  return (
    <div ref={tableContainerRef} className={cn("bg-white rounded-2xl border border-border shadow-sm overflow-hidden flex flex-col", (totalItems ?? 0) > (pageSize ?? 10) && "min-h-[580px]")}>
      <div className="flex-1 overflow-x-auto">
        <table className="w-full text-left text-sm border-collapse">
          <thead className="bg-muted/50 text-muted-foreground text-xs font-semibold tracking-wider border-b border-border">
            <tr>
              <th className="py-3.5 px-4">Patient ID</th>
              {showTokenColumn && <th className="py-3.5 px-4">Token</th>}
              <th className="py-3.5 px-4">Name</th>
              <th className="py-3.5 px-4">Date & Time</th>
              {/* <th className="py-3.5 px-4">Type</th> */}
              <th className="py-3.5 px-4">Phone</th>
              <th className="py-3.5 px-4">Payment</th>
              <th className="py-3.5 px-4">Status</th>
              <th className="py-3.5 px-4 text-left">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-xs">
            {appts.map((appt) => {
              const patientId = (appt as any).patientCode || "—";
              const token = getOfflineToken(appt);
              const isTokenBased = Boolean(token) || (appt as any).schedulingType === "TOKEN_BASED" || (appt as any).tokenNumber != null;
              const isExpanded = expanded === appt.id;
              const reschedDates: string[] = appt.rescheduleDates ? JSON.parse(appt.rescheduleDates) : [];
              const isPassed = isAppointmentDatePassed(appt.date);

              return (
                <React.Fragment key={appt.id}>
                  <tr data-seen-appt-id={appt.id} className="hover:bg-muted/20 transition-colors">
                    {/* 1. Patient ID */}
                    <td className="py-3.5 px-4 font-mono font-bold text-foreground">
                      <span className="inline-block bg-[#D95B2F1A] text-[#D95B2F] border border-[#1a3d2b]/15 px-2.5 py-1 rounded-lg text-xs">
                        {patientId}
                      </span>
                    </td>

                    {/* 2. Token */}
                    {showTokenColumn && (
                      <td className="py-3.5 px-4 font-mono font-bold whitespace-nowrap">
                        {token ? (
                          <span className="inline-block bg-orange-50 text-[#D95B2F] border border-orange-200 px-2.5 py-1 rounded-lg text-xs">
                            {token}
                          </span>
                        ) : (
                          <span className="text-muted-foreground text-xs italic font-normal">—</span>
                        )}
                      </td>
                    )}

                    {/* 2. Name */}
                    <td className="py-3.5 px-4 font-semibold text-foreground">
                      <div className="flex items-center flex-wrap gap-1.5">
                        <span className="text-sm font-bold text-foreground">{appt.patientName}</span>
                        {(appt.rescheduleChosen === "priority" ||
                          appt.status === "rescheduled" ||
                          appt.status === "reschedule_proposed" ||
                          appt.status === "reschedule_accepted" ||
                          Boolean(appt.rescheduleChosen)) && (
                          <span className="inline-flex items-center rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-semibold text-orange-700 border border-orange-200">
                            Rescheduled
                          </span>
                        )}
                      </div>
                    </td>

                    {/* 3. Date & Time */}
                    <td className="py-3.5 px-4 text-muted-foreground whitespace-nowrap">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <Calendar size={12} className="text-[#1a3d2b]" />
                        {fmtFull(appt.date)}
                      </div>
                      {appt.timeSlot && (
                        <div className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5">
                          <Clock size={11} /> {appt.timeSlot}
                        </div>
                      )}
                    </td>

                    {/* 5. Phone */}
                    <td className="py-3.5 px-4 text-muted-foreground font-mono whitespace-nowrap">
                      {appt.patientPhone || "N/A"}
                    </td>

                    {/* 6. Payment */}
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold border",
                          appt.paymentStatus === "paid"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-amber-50 text-amber-800 border-amber-200"
                        )}
                      >
                        {appt.paymentStatus === "paid" ? "Paid" : "Unpaid"}
                      </span>
                    </td>

                    {/* 6. Status */}
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {(() => {
                        const normalizedStatus = normalizeAppointmentStatus(appt.status);
                        const displayStatus =
                          normalizedStatus === "confirmed" ||
                          normalizedStatus === "rescheduled" ||
                          normalizedStatus === "reschedule_proposed"
                            ? "pending"
                            : normalizedStatus;
                        return (
                          <span
                            className={cn(
                              "text-[10px] font-bold tracking-wide px-2.5 py-0.5 rounded-full border capitalize",
                              STATUS_COLORS[displayStatus] || "bg-gray-100 text-gray-600 border-gray-200"
                            )}
                          >
                            {STATUS_LABELS[displayStatus] || displayStatus}
                          </span>
                        );
                      })()}
                    </td>

                    {/* 7. Actions */}
                    <td className="py-3.5 px-4 text-left whitespace-nowrap">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {appt.status === "rescheduled" || appt.status === "reschedule_proposed" ? (
                            <>
                              <button
                                onClick={() => onCancel(appt)}
                                className="flex items-center gap-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                              >
                                <XCircle size={12} /> Cancel
                              </button>
                            </>
                          ) : isPassed && appt.status !== "completed" && appt.status !== "cancelled" ? (
                            <>
                              <button
                                onClick={() => onCancel(appt)}
                                className="flex items-center gap-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                              >
                                <XCircle size={12} /> Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              {(["pending", "confirmed", "booked", "rescheduled"].includes(normalizeAppointmentStatus(appt.status)) || (appt.isCompanion && appt.status !== "cancelled")) && appt.paymentStatus !== "paid" && (
                                <button
                                  disabled={updatingId === appt.id}
                                  onClick={() => onPay(appt)}
                                  className="flex items-center gap-1.5 bg-primary hover:bg-primary/90 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  <Banknote size={12} /> Mark Paid
                                </button>
                              )}
                              {(appt.status === "confirmed" || appt.status === "pending" || appt.status === "rescheduled") && appt.paymentStatus !== "paid" && (
                                <button
                                  onClick={() => onCancel(appt)}
                                  className="flex items-center gap-1.5 bg-red-500 hover:bg-red-600 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                                >
                                  <XCircle size={12} /> Cancel
                                </button>
                              )}
                              {appt.paymentStatus === "paid" && ["completed", "in_queue", "in_progress", "pending"].includes(normalizeAppointmentStatus(appt.status)) && (
                                <button
                                  onClick={() => onPrintReceipt(appt)}
                                  className="flex items-center gap-1.5 bg-[#1a3d2b] hover:bg-[#15322a] text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                                >
                                  <Printer size={12} /> Print Receipt
                                </button>
                              )}
                              {appt.status === "in_queue" && appt.paymentStatus === "paid" && (
                                <button
                                  disabled={updatingId === appt.id}
                                  onClick={() => onSendToDoctor(appt.id)}
                                  className="flex items-center gap-1.5 bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer disabled:opacity-50"
                                >
                                  {updatingId === appt.id ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />} Consult Doctor
                                </button>
                              )}
                              {appt.status === "in_progress" && (
                                <span className="inline-flex items-center px-2.5 py-1 rounded-xl text-xs font-bold bg-orange-50 text-[#D95B2F] border border-orange-200">
                                  With Doctor
                                </span>
                              )}
                              {appt.status === "reschedule_accepted" && (
                                <button
                                  onClick={() => onApprove(appt.id)}
                                  className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold px-3 py-1.5 rounded-xl transition-colors shadow-sm cursor-pointer"
                                >
                                  <CheckCircle2 size={12} /> Confirm New Date
                                </button>
                              )}
                            </>
                          )}
                        </div>

                        <button
                          onClick={() => setExpanded(isExpanded ? null : appt.id)}
                          className="p-1.5 rounded-xl border border-border text-muted-foreground hover:bg-muted transition-colors cursor-pointer shrink-0 ml-auto"
                          title={isExpanded ? "Hide Details" : "View Details"}
                        >
                          {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr className="bg-muted/20">
                      <td colSpan={showTokenColumn ? 9 : 8} className="px-6 py-4 border-b border-border space-y-2 text-xs">
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                          
                          {appt.patientEmail && (
                            <div>
                              <span className="font-semibold text-foreground">Email: </span>
                              <span className="text-muted-foreground">{appt.patientEmail}</span>
                            </div>
                          )}
                          
                          {appt.paymentStatus === "paid" ? (
                            <div className="text-green-700">
                              <span className="font-semibold">Payment: </span>
                              Paid via {appt.paymentMode?.toUpperCase() || "CASH"}
                            </div>
                          ) : (
                            <div>
                              <span className="font-semibold text-foreground">Payment: </span>
                              <span className="text-amber-700 font-medium">Unpaid</span>
                            </div>
                          )}
                          {appt.followUpDate && (
                            <div className="text-amber-700">
                              <span className="font-semibold">Follow-up: </span>
                              {fmt(appt.followUpDate)} {appt.followUpConfirmed ? "✓ Patient confirmed" : "⏳ Awaiting"}
                            </div>
                          )}
                          {reschedDates.length > 0 && (
                            <div className="col-span-full">
                              <span className="font-semibold text-foreground">Proposed dates: </span>
                              <span className="text-muted-foreground">
                                {reschedDates.map((d: any) => {
                                  const dStr = typeof d === "string" ? d : d?.date || "";
                                  const tStr = typeof d === "object" && d?.time ? ` at ${d.time}` : "";
                                  return `${fmt(dStr)}${tStr}`;
                                }).join(", ")}
                              </span>
                              {appt.rescheduleChosen && (
                                <span className="text-purple-700 ml-2 font-medium">→ Chose: {fmt(appt.rescheduleChosen)}</span>
                              )}
                            </div>
                          )}
                        </div>

                        {/* Reason and Delete button on the line after the single divider line */}
                        <div className="pt-3 mt-3 border-border/60 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
                          <div className="text-xs text-muted-foreground flex-1 pr-4 leading-relaxed">
                            <span className="font-semibold text-foreground">Reason: </span>
                            <span>{appt.reason || "N/A"}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onDelete(appt)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300 text-xs font-semibold transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 size={13} /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {totalItems !== undefined && currentPage !== undefined && onPageChange && (
        <AdminPagination
          currentPage={currentPage}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={onPageChange}
          itemLabel="offline appointments"
        />
      )}
    </div>
  );
}


function matchesStatusFilter(itemStatus: string, activeFilter: string): boolean {
  if (!activeFilter || activeFilter === "all") return true;
  if (activeFilter === "rescheduled") {
    return itemStatus === "rescheduled" || itemStatus === "reschedule_proposed" || itemStatus === "reschedule_accepted";
  }
  if (activeFilter === "pending" || activeFilter === "confirmed") {
    return itemStatus === "confirmed" || itemStatus === "pending";
  }
  return itemStatus === activeFilter;
}

// ── Main Component ───────────────────────────────────────────────
export default function AdminAppointments() {
  const getInitialTab = (): "inperson" | "online" => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const t = sp.get("tab");
      if (t === "online" || t === "inperson") return t;
    }
    return "inperson";
  };

  const getInitialFilter = (): string => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const s = sp.get("status") || sp.get("filter");
      if (s) return s;
    }
    return "all";
  };

  const getInitialType = (): "all" | "time" | "token" => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const ty = sp.get("type");
      if (ty === "time" || ty === "token" || ty === "all") return ty;
    }
    return "all";
  };

  const [consultationType, setConsultationType] = useState<"all" | "time" | "token">(getInitialType);

  const updateUrlParams = (tabVal: "inperson" | "online", filterVal: string, typeVal?: "all" | "time" | "token") => {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (tabVal === "online") {
        url.searchParams.set("tab", "online");
      } else {
        url.searchParams.delete("tab");
      }
      if (filterVal && filterVal !== "all") {
        url.searchParams.set("filter", filterVal);
      } else {
        url.searchParams.delete("filter");
      }
      const curType = typeVal !== undefined ? typeVal : consultationType;
      if (curType && curType !== "all") {
        url.searchParams.set("type", curType);
      } else {
        url.searchParams.delete("type");
      }
      window.history.replaceState({}, "", url.toString());
    }
  };

  // In-person state
  const [appts, setAppts] = useState<Appt[]>([]);
  const [filter, setFilter] = useState<string>(getInitialFilter);
  const [offlineSessionFilter, setOfflineSessionFilter] = useState<"all" | "morning" | "evening">("all");
  const [offlineDateFilter, setOfflineDateFilter] = useState<string>("");
  const [onlineDateFilter, setOnlineDateFilter] = useState<string>("");
  const todayStr = useMemo(() => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), []);
  const [loading, setLoading] = useState(true);
  const [payModal, setPayModal] = useState<Appt | null>(null);
  const [receiptModalAppt, setReceiptModalAppt] = useState<Appt | null>(null);
  const [rescheduleModal, setRescheduleModal] = useState<Appt | null>(null);
  const [bulkRescheduleTarget, setBulkRescheduleTarget] = useState<{ isOnline: boolean; items: BulkRescheduleItem[] } | null>(null);
  const [followUpModal, setFollowUpModal] = useState<Appt | null>(null);
  const { permission, requestPermission, notify, toasts, dismissToast } = useAdminNotifications();
  const { toast } = useToast();
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);
  const queryClient = useQueryClient();

  const [seenState, setSeenState] = useState<AdminAppointmentSeenState>(() => {
    if (typeof window === "undefined") return emptyAdminAppointmentSeen();
    return readAdminAppointmentSeen(window.localStorage);
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    saveAdminAppointmentSeen(window.localStorage, seenState);
  }, [seenState]);

  const markOfflineSeen = useCallback((ids: number[]) => {
    setSeenState((prev) => markAppointmentsSeen(prev, "offline", ids));
  }, []);

  const markOnlineSeen = useCallback((ids: number[]) => {
    setSeenState((prev) => markAppointmentsSeen(prev, "online", ids));
  }, []);

  // Pagination states
  const PAGE_SIZE = 10;
  const [offlinePage, setOfflinePage] = useState(1);
  const [onlinePage, setOnlinePage] = useState(1);

  // Online state
  const [mainTab, setMainTab] = useState<"inperson" | "online">(getInitialTab);

  const handleTabChange = (newTab: "inperson" | "online") => {
    setMainTab(newTab);
    updateUrlParams(newTab, filter, consultationType);
  };

  const handleFilterChange = (newFilter: string) => {
    setFilter(newFilter);
    setOfflinePage(1);
    setOnlinePage(1);
    updateUrlParams(mainTab, newFilter, consultationType);
  };

  const handleConsultationTypeChange = (newType: "all" | "time" | "token") => {
    setConsultationType(newType);
    setOfflinePage(1);
    setOnlinePage(1);
    updateUrlParams(mainTab, filter, newType);
  };
  const [onlineAppts, setOnlineAppts] = useState<OnlineAppt[]>([]);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(new Date());
  const [onlineErr, setOnlineErr] = useState("");
  const prevOnlineCountRef = useRef<number | null>(null);
  const [adminCall, setAdminCall] = useState<{ apptId: number; patientName: string } | null>(null);
  const [allPermissions, setAllPermissions] = useState<Record<number, ParticipantPerm[]>>({});
  const [uploadModalAppt, setUploadModalAppt] = useState<OnlineAppt | null>(null);

  // ── Load online appointments ──
  const loadOnline = useCallback(async () => {
    setOnlineLoading(true);
    setOnlineErr("");
    try {
      const res = await fetch(`${BASE}/api/online-appointments/admin`, { credentials: "include" });
      if (!res.ok) {
        throw new Error(`Failed to load online appointments (HTTP ${res.status})`);
      }
      const list = await res.json();
      const apptsList: OnlineAppt[] = Array.isArray(list) ? list : [];
      setOnlineAppts(apptsList);
      setLastRefresh(new Date());
    } catch (err: any) {
      setOnlineErr(err?.message || "Failed to load online appointments.");
    } finally {
      setOnlineLoading(false);
    }
  }, []);

  // ── Load in-person appointments ──
  const fetchAppts = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch("/appointments");
      setAppts(Array.isArray(data) ? data : []);
      setLastRefresh(new Date());
    } catch (e: any) {
      console.error("fetchAppts failed:", e);
    } finally {
      setLoading(false);
    }
  }, []);

  // Initial load on mount - runs ONCE
  useEffect(() => {
    fetchAppts();
    loadOnline();
  }, [fetchAppts, loadOnline]);

  // Real-time SSE stream for online appointment updates (joinEnabled, patientJoinedAt, status)
  useEffect(() => {
    return subscribeSse(`${BASE}/api/online-appointments/admin/stream`, {
      appointment_updated: (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (payload && payload.id) {
            setOnlineAppts(prev => prev.map(a => {
              if (a.id !== payload.id) return a;
              return {
                ...a,
                ...(payload.joinEnabled !== undefined ? { joinEnabled: payload.joinEnabled } : {}),
                ...(payload.status !== undefined ? { status: payload.status } : {}),
                ...(payload.patientJoinedAt !== undefined ? { patientJoinedAt: payload.patientJoinedAt } : {}),
                ...(payload.nextNotifiedAt !== undefined ? { nextNotifiedAt: payload.nextNotifiedAt } : {}),
              };
            }));
            if (payload.status) {
              loadOnline();
            }
          }
        } catch {}
      },
      new_online_appointment: () => {
        loadOnline();
      },
    });
  }, [loadOnline]);

  // Real-time sync for offline appointments updated in In-House Admin or Doctor Portal
  useEffect(() => {
    const onAdminNotification = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.type === "appointment_updated" || detail?.type === "new_appointment") {
        fetchAppts();
      }
    };
    window.addEventListener("susruta:admin_notification", onAdminNotification);
    return () => window.removeEventListener("susruta:admin_notification", onAdminNotification);
  }, [fetchAppts]);



  async function toggleJoin(id: number, enable: boolean) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}/${enable ? "enable-join" : "disable-join"}`, {
        method: "POST", credentials: "include",
      });
      setOnlineAppts(prev => prev.map(a => a.id === id
        ? { ...a, joinEnabled: enable, patientJoinedAt: enable ? null : a.patientJoinedAt, status: enable ? "confirmed" : "completed" }
        : enable ? { ...a, joinEnabled: false } : a
      ));
      if (enable) playChime();
    } catch { setOnlineErr("Action failed. Please try again."); }
  }

  async function renotify(id: number) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}/enable-join`, {
        method: "POST", credentials: "include",
      });
    } catch { setOnlineErr("Re-notify failed. Please try again."); }
  }

  async function requestPermissions(id: number) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}/request-permissions`, {
        method: "POST", credentials: "include",
      });
    } catch { setOnlineErr("Could not send the permission request. Please try again."); }
  }

  async function cancelAppt(id: number) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}/cancel`, {
        method: "PATCH", credentials: "include",
      });
      setOnlineAppts(prev => prev.map(a => a.id === id ? { ...a, status: "cancelled", joinEnabled: false } : a));
    } catch { setOnlineErr("Cancel failed. Please try again."); }
  }

  async function resetToPending(id: number) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}/reset-pending`, {
        method: "POST", credentials: "include",
      });
      setOnlineAppts(prev => prev.map(a => a.id === id ? { ...a, status: "pending", joinEnabled: false, patientJoinedAt: null, nextNotifiedAt: null } : a));
    } catch { setOnlineErr("Reset to pending failed. Please try again."); }
  }

  const [notifyingId] = useState<number | null>(null);
  const [notifyModalAppt, setNotifyModalAppt] = useState<OnlineAppt | null>(null);

  function openNextNotifyModal(id: number) {
    const target = onlineAppts.find(a => a.id === id) || null;
    if (!target) return;
    setNotifyModalAppt(target);
    setOnlineErr("");
  }

  async function markDone(id: number) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}/complete`, {
        method: "POST", credentials: "include",
      });
      setOnlineAppts(prev => prev.map(a => a.id === id ? { ...a, status: "completed", joinEnabled: false } : a));
    } catch { setOnlineErr("Mark as done failed. Please try again."); }
  }

  async function deleteAppt(id: number) {
    try {
      await fetch(`${BASE}/api/online-appointments/admin/${id}`, {
        method: "DELETE", credentials: "include",
      });
      setOnlineAppts(prev => prev.filter(a => a.id !== id));
    } catch { setOnlineErr("Delete failed. Please try again."); }
  }

  const [deletingOfflineAppt, setDeletingOfflineAppt] = useState<Appt | null>(null);
  const [cancellingAppt, setCancellingAppt] = useState<CancelModalTarget | null>(null);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [offlineErr, setOfflineErr] = useState("");

  function mutate(updated: any) {
    setAppts(prev => prev.map(a => {
      if (a.id !== updated.id) return a;
      return {
        ...a,
        ...updated,
        patientCode: updated.patientCode || (a as any).patientCode || null,
        token: (updated.token || (a as any).token) ? formatToken(updated.token || (a as any).token) : null,
      };
    }));
  }
  async function approve(id: number) {
    const updated = await apiFetch(`/appointments/${id}`, { method: "PATCH", body: JSON.stringify({ status: "confirmed" }) });
    mutate(updated);
    fetchAppts();
  }
  async function sendToDoctor(id: number) {
    if (updatingId === id) return;
    setUpdatingId(id);
    setOfflineErr("");
    try {
      const updated = await apiFetch(`/appointments/${id}/send-to-doctor`, { method: "PATCH" });
      mutate(updated);
      await fetchAppts();
    } catch (e: any) {
      setOfflineErr(e?.message || "Could not send patient to doctor.");
    } finally {
      setUpdatingId(null);
    }
  }

  async function confirmDeleteOffline(id: number) {
    try {
      await fetch(`${BASE}/api/appointments/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      setAppts(prev => prev.filter(a => a.id !== id));
    } catch (err) {
      console.error("Failed to delete offline appointment:", err);
    }
  }

  async function confirmCancel(target: CancelModalTarget) {
    if (updatingId === target.id) return;
    setUpdatingId(target.id);
    if (target.isOnline) {
      try {
        const res = await fetch(`${BASE}/api/online-appointments/admin/${target.id}/cancel`, {
          method: "PATCH",
          credentials: "include",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data?.message || "Cancel failed. Please try again.");
        }
        setCancellingAppt(null);
        setOnlineAppts(prev => prev.map(a => a.id === target.id ? { ...a, status: "cancelled", joinEnabled: false } : a));
        loadOnline();
        toast({
          title: "Appointment cancelled",
          description: `${target.patientName}'s appointment has been cancelled.`,
        });
      } catch (err: any) {
        console.error("Failed to cancel online appointment:", err);
        setOnlineErr(err?.message || "Cancel failed. Please try again.");
        toast({
          title: "Cancel failed",
          description: err?.message || "Could not cancel appointment.",
          variant: "destructive",
        });
      } finally {
        setUpdatingId(null);
      }
    } else {
      try {
        const updated = await apiFetch(`/appointments/${target.id}/cancel`, {
          method: "PATCH",
        });
        setCancellingAppt(null);
        mutate(updated);
        await fetchAppts();
        toast({
          title: "Appointment cancelled",
          description: `${target.patientName}'s appointment has been cancelled.`,
        });
      } catch (err: any) {
        console.error("Failed to cancel offline appointment:", err);
        setOfflineErr(err?.message || "Could not cancel appointment.");
        toast({
          title: "Cancel failed",
          description: err?.message || "Could not cancel appointment.",
          variant: "destructive",
        });
      } finally {
        setUpdatingId(null);
      }
    }
  }

  const today = todayIST();
  const pendingCount = useMemo(
    () => countUnseenAppointments(seenState.offline, appts, (a) => a.status === "pending"),
    [seenState.offline, appts]
  );
  const onlinePendingCount = useMemo(
    () => countUnseenAppointments(
      seenState.online,
      onlineAppts,
      (a) => ["pending", "confirmed"].includes(a.status) || Boolean(a.joinEnabled)
    ),
    [seenState.online, onlineAppts]
  );
  const onlineLiveCount = onlineAppts.filter(a => a.joinEnabled).length;
  const todayAppts = appts.filter(a => a.date === today);

  const offlineTimeCount = useMemo(() => appts.filter(isOfflineTimeAppt).length, [appts]);
  const offlineTokenCount = useMemo(() => appts.filter(isOfflineTokenAppt).length, [appts]);

  const onlineTimeCount = useMemo(() => onlineAppts.filter(isOnlineTimeAppt).length, [onlineAppts]);
  const onlineTokenCount = useMemo(() => onlineAppts.filter(isOnlineTokenAppt).length, [onlineAppts]);

  // Offline sorting: if token consultations, sort by token number ascending
  const sortedOfflineAppts = useMemo(() => {
    return [...appts].sort((a, b) => {
      const dateA = a.date || "";
      const dateB = b.date || "";
      if (dateA !== dateB) return dateB.localeCompare(dateA);

      const isTokA = isOfflineTokenAppt(a);
      const isTokB = isOfflineTokenAppt(b);
      if (isTokA && isTokB) {
        const rawA = getOfflineToken(a);
        const rawB = getOfflineToken(b);
        const numA = rawA ? parseInt(rawA.replace(/\D/g, ""), 10) : 999999;
        const numB = rawB ? parseInt(rawB.replace(/\D/g, ""), 10) : 999999;
        if (numA !== numB) return numA - numB;
      }
      return b.id - a.id;
    });
  }, [appts]);

  const typeFilteredOffline = useMemo(() => {
    if (consultationType === "time") return sortedOfflineAppts.filter(isOfflineTimeAppt);
    if (consultationType === "token") return sortedOfflineAppts.filter(isOfflineTokenAppt);
    return sortedOfflineAppts;
  }, [sortedOfflineAppts, consultationType]);

  const dateFilteredOfflineForSessions = useMemo(() => {
    return offlineDateFilter ? typeFilteredOffline.filter(a => a.date === offlineDateFilter) : typeFilteredOffline;
  }, [typeFilteredOffline, offlineDateFilter]);

  const shownOffline = useMemo(() => {
    let list = typeFilteredOffline;
    if (offlineDateFilter) {
      list = list.filter(a => a.date === offlineDateFilter);
    }
    if (offlineSessionFilter !== "all") {
      list = list.filter(a => getSessionForAppointment(a) === offlineSessionFilter);
    }
    const statusFiltered = filter === "all" ? list : list.filter(a => matchesStatusFilter(a.status, filter));
    return [...statusFiltered].sort((a, b) => {
      const reschedTop = compareRescheduledPriority(a, b);
      if (reschedTop !== 0) return reschedTop;
      const primary = compareAppointmentsByStatusAndDate(a.status, a.date, b.status, b.date);
      if (primary !== 0) return primary;
      if (offlineSessionFilter === "all") {
        const sessA = getSessionForAppointment(a) === "evening" ? 1 : 0;
        const sessB = getSessionForAppointment(b) === "evening" ? 1 : 0;
        if (sessA !== sessB) return sessA - sessB;
      }
      const priority =
        Number((b as any).rescheduleChosen === "priority") -
        Number((a as any).rescheduleChosen === "priority");
      if (priority !== 0) return priority;
      const rawA = getOfflineToken(a);
      const rawB = getOfflineToken(b);
      const tokA = (a as any).tokenNumber ?? (rawA ? parseInt(rawA.replace(/\D/g, ""), 10) : 999999);
      const tokB = (b as any).tokenNumber ?? (rawB ? parseInt(rawB.replace(/\D/g, ""), 10) : 999999);
      if (!isNaN(tokA) && !isNaN(tokB) && tokA !== tokB) return tokA - tokB;
      return a.id - b.id;
    });
  }, [typeFilteredOffline, filter, offlineSessionFilter, offlineDateFilter]);

  const sortedOnlineAppts = useMemo(() => {
    return [...onlineAppts].sort((a, b) => {
      const dateA = a.slot?.date || "";
      const dateB = b.slot?.date || "";
      if (dateA !== dateB) return dateB.localeCompare(dateA);

      if (isOnlineTokenAppt(a) && isOnlineTokenAppt(b)) {
        const numA = getOnlineTokenNumber(a);
        const numB = getOnlineTokenNumber(b);
        if (numA !== numB) return numA - numB;
      }

      const startA = a.slot?.startTime || "";
      const startB = b.slot?.startTime || "";
      if (startA !== startB) return startA.localeCompare(startB);

      return b.id - a.id;
    });
  }, [onlineAppts]);

  const typeFilteredOnline = useMemo(() => {
    if (consultationType === "time") return sortedOnlineAppts.filter(isOnlineTimeAppt);
    if (consultationType === "token") return sortedOnlineAppts.filter(isOnlineTokenAppt);
    return sortedOnlineAppts;
  }, [sortedOnlineAppts, consultationType]);

  const shownOnline = useMemo(() => {
    let list = typeFilteredOnline;
    if (onlineDateFilter) {
      list = list.filter(a => a.slot?.date === onlineDateFilter);
    }
    const statusFiltered = filter === "all" ? list : list.filter(a => matchesStatusFilter(a.status, filter));
    return [...statusFiltered].sort((a, b) => {
      const reschedTop = compareRescheduledPriority(a, b);
      if (reschedTop !== 0) return reschedTop;

      const primary = compareAppointmentsByStatusAndDate(a.status, a.slot?.date, b.status, b.slot?.date);
      if (primary !== 0) return primary;

      const sessDiff = getOnlineSessionRank(a) - getOnlineSessionRank(b);
      if (sessDiff !== 0) return sessDiff;

      const priority =
        Number(b.rescheduleChosen === "priority") -
        Number(a.rescheduleChosen === "priority");
      if (priority !== 0) return priority;

      if (isOnlineTokenAppt(a) && isOnlineTokenAppt(b)) {
        const tokDiff = getOnlineTokenNumber(a) - getOnlineTokenNumber(b);
        if (tokDiff !== 0) return tokDiff;
      }

      const startA = a.slot?.startTime || "";
      const startB = b.slot?.startTime || "";
      if (startA !== startB) return startA.localeCompare(startB);

      const endA = a.slot?.endTime || "";
      const endB = b.slot?.endTime || "";
      if (endA !== endB) return endA.localeCompare(endB);

      return a.id - b.id;
    });
  }, [typeFilteredOnline, filter, onlineDateFilter]);

  const pendingOfflineForBulk = useMemo(() => {
    const base =
      offlineSessionFilter === "all"
        ? dateFilteredOfflineForSessions
        : dateFilteredOfflineForSessions.filter((a) => getSessionForAppointment(a) === offlineSessionFilter);
    return base.filter(
      (a) =>
        a.status === "pending" ||
        a.status === "confirmed" ||
        a.status === "rescheduled" ||
        a.status === "reschedule_proposed"
    );
  }, [dateFilteredOfflineForSessions, offlineSessionFilter]);

  const pendingOnlineForBulk = useMemo(() => {
    const base = onlineDateFilter
      ? typeFilteredOnline.filter((a) => a.slot?.date === onlineDateFilter)
      : typeFilteredOnline;
    return base.filter(
      (a) =>
        a.status === "pending" ||
        a.status === "confirmed" ||
        a.status === "rescheduled" ||
        a.status === "reschedule_proposed"
    );
  }, [typeFilteredOnline, onlineDateFilter]);

  const paginatedOffline = shownOffline.slice((offlinePage - 1) * PAGE_SIZE, offlinePage * PAGE_SIZE);
  const paginatedOnline = shownOnline.slice((onlinePage - 1) * PAGE_SIZE, onlinePage * PAGE_SIZE);

  useEffect(() => {
    setOfflinePage(1);
    setOnlinePage(1);
  }, [consultationType]);

  useEffect(() => {
    setOfflinePage(1);
  }, [filter]);

  useEffect(() => {
    setOnlinePage(1);
  }, [onlineAppts.length]);

  // Prescription pending alert: completed with no prescription
  const prescriptionPending = onlineAppts.filter(
    a => a.status === "completed" && !a.joinEnabled && !a.prescription?.photoObjectPath
  );

  return (
    <AdminLayout>
      {uploadModalAppt && (
        <PrescriptionModal
          appt={uploadModalAppt}
          onClose={() => setUploadModalAppt(null)}
          onUploaded={(id, rx) => setOnlineAppts(prev => prev.map(a => a.id === id ? { ...a, prescription: rx } : a))}
        />
      )}
      {adminCall && (
        <AdminCallOverlay
          apptId={adminCall.apptId}
          patientName={adminCall.patientName}
          onLeave={() => setAdminCall(null)}
        />
      )}
      {payModal && (
        <PayModal
          appt={payModal}
          onClose={() => setPayModal(null)}
          onPaid={(a) => {
            mutate(a);
            setPayModal(null);
            setReceiptModalAppt(a);
            fetchAppts();
          }}
        />
      )}
      {receiptModalAppt && (
        <OfflineReceiptModal
          appt={receiptModalAppt}
          onClose={() => setReceiptModalAppt(null)}
        />
      )}
      {deletingOfflineAppt && (
        <OfflineDeleteConfirmModal
          appt={deletingOfflineAppt}
          onClose={() => setDeletingOfflineAppt(null)}
          onConfirm={confirmDeleteOffline}
        />
      )}
      {cancellingAppt && (
        <CancelConfirmModal
          appt={cancellingAppt}
          isCancelling={updatingId === cancellingAppt.id}
          onClose={() => setCancellingAppt(null)}
          onConfirm={confirmCancel}
        />
      )}
      {rescheduleModal && (
        <RescheduleModal
          appt={rescheduleModal}
          onClose={() => setRescheduleModal(null)}
          onProposed={a => {
            mutate(a);
            fetchAppts();
            loadOnline();
          }}
        />
      )}
      {bulkRescheduleTarget && (
        <BulkRescheduleModal
          pendingItems={bulkRescheduleTarget.items}
          isOnline={bulkRescheduleTarget.isOnline}
          onClose={() => setBulkRescheduleTarget(null)}
          onCompleted={(updatedItems) => {
            if (!bulkRescheduleTarget.isOnline) {
              updatedItems.forEach((a) => mutate(a));
              fetchAppts();
            } else {
              loadOnline();
            }
            toast({
              title: "Appointments rescheduled",
              description: `${updatedItems.length} pending appointment(s) reschedule proposal sent.`,
            });
          }}
        />
      )}
      {followUpModal && <FollowUpModal appt={followUpModal} onClose={() => setFollowUpModal(null)} onSet={a => { mutate(a); }} />}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold text-foreground">Appointments</h1>
          {/* <div className="flex flex-wrap items-center gap-2 mt-1">
            {pendingCount > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs text-amber-700 font-medium bg-amber-100 px-2.5 py-0.5 rounded-full border border-amber-200">
                <Clock size={11} /> {pendingCount} in-person pending
              </span>
            )}
            {onlinePendingCount > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs text-blue-700 font-medium bg-blue-100 px-2.5 py-0.5 rounded-full border border-blue-200">
                <Video size={11} /> {onlinePendingCount} online pending
              </span>
            )}
          </div> */}
        </div>
        {/* <div className="flex items-center gap-2">
          {mainTab === "inperson" && (
            <button onClick={requestPermission}
              className={cn("flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium border transition-colors",
                permission === "granted" ? "bg-green-50 text-green-700 border-green-200" : "bg-muted text-muted-foreground border-border hover:border-primary/40")}>
              {permission === "granted" ? <Bell size={14} /> : <BellOff size={14} />}
              {permission === "granted" ? "Notifs On" : "Enable Notifs"}
            </button>
          )}
          
        </div> */}
      </div>

      {/* Main type tabs */}
      <div className="flex gap-2 mb-6 bg-muted/40 rounded-2xl p-1 border border-border">
        <button onClick={() => handleTabChange("inperson")}
          className={cn("flex-1 py-2.5 text-sm font-semibold rounded-xl transition-all flex items-center justify-center gap-2",
            mainTab === "inperson" ? "bg-white shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground")}>
          <MapPin size={14} /> Offline
          {pendingCount > 0 && (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700">{pendingCount} new</span>
          )}
        </button>
        <button onClick={() => handleTabChange("online")}
          className={cn("flex-1 py-2.5 text-sm font-semibold rounded-xl transition-all flex items-center justify-center gap-2",
            mainTab === "online" ? "bg-white shadow-sm text-blue-700" : "text-muted-foreground hover:text-foreground")}>
          <Video size={14} /> Online
          {onlinePendingCount > 0 && (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700">{onlinePendingCount} new</span>
          )}
          {onlineLiveCount > 0 && (
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          )}
        </button>
      </div>

      {/* ── ONLINE TAB ───────────────────────────────────────────── */}
      {mainTab === "online" && (
        <div className="space-y-4">
          {/* Status bar */}
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            {/* <span>Auto-refresh disabled</span> */}
            {/* <span>Last: {lastRefresh.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span> */}
          </div>

          {/* Prescription pending alert */}
          {prescriptionPending.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-2xl px-4 py-3 flex items-start gap-3">
              <AlertCircle size={18} className="text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-bold text-amber-800">
                  {prescriptionPending.length === 1
                    ? "1 completed appointment has no prescription uploaded yet"
                    : `${prescriptionPending.length} completed appointments have no prescription uploaded yet`}
                </p>
                <p className="text-xs text-amber-700 mt-0.5">
                  {prescriptionPending.map(a => a.patient.name).join(", ")} — please upload the prescription photo in the table below.
                </p>
              </div>
            </div>
          )}

          {/* Live session badge */}
          {onlineLiveCount > 0 && (
            <div className="bg-emerald-600 text-white rounded-2xl px-4 py-3 flex items-center gap-3">
              <Video size={16} className="animate-pulse shrink-0" />
              <div>
                <p className="font-bold text-sm">{onlineLiveCount === 1 ? "1 Session Live Now" : `${onlineLiveCount} Sessions Live Now`}</p>
                <p className="text-white/70 text-xs">{onlineAppts.filter(a => a.joinEnabled).map(a => a.patient.name).join(", ")}</p>
              </div>
            </div>
          )}

          {/* Scheduling Type Sub-Tabs (Time-Based vs Token-Based) & Online Date Filter */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 p-1.5 bg-muted/40 rounded-2xl border border-border w-fit">
              <button
                type="button"
                onClick={() => handleConsultationTypeChange("all")}
                className={cn(
                  "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  consultationType === "all"
                    ? "bg-white text-foreground shadow-sm border border-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>All</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  consultationType === "all" ? "bg-muted text-foreground" : "bg-muted/70 text-muted-foreground"
                )}>
                  {onlineAppts.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleConsultationTypeChange("time")}
                className={cn(
                  "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  consultationType === "time"
                    ? "bg-white text-emerald-800 shadow-sm border border-emerald-200"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Clock size={13} className={consultationType === "time" ? "text-emerald-700" : "text-muted-foreground"} />
                <span>Time-Based Consultation</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  consultationType === "time" ? "bg-emerald-100 text-emerald-800" : "bg-muted/70 text-muted-foreground"
                )}>
                  {onlineTimeCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleConsultationTypeChange("token")}
                className={cn(
                  "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  consultationType === "token"
                    ? "bg-white text-[#D95B2F] shadow-sm border border-orange-200"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Ticket size={13} className={consultationType === "token" ? "text-[#D95B2F]" : "text-muted-foreground"} />
                <span>Token-Based Consultation</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  consultationType === "token" ? "bg-orange-100 text-[#D95B2F]" : "bg-muted/70 text-muted-foreground"
                )}>
                  {onlineTokenCount}
                </span>
              </button>
            </div>

            {/* Online Date Filter */}
            <div className="flex items-center gap-1.5 p-1.5 bg-muted/40 rounded-2xl border border-border w-fit">
              <button
                type="button"
                onClick={() => { setOnlineDateFilter(""); setOnlinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  !onlineDateFilter
                    ? "bg-white text-foreground shadow-sm border border-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>All</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  !onlineDateFilter ? "bg-muted text-foreground" : "bg-muted/70 text-muted-foreground"
                )}>
                  {typeFilteredOnline.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => { setOnlineDateFilter(todayStr); setOnlinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  onlineDateFilter === todayStr
                    ? "bg-white text-emerald-800 shadow-sm border border-emerald-300"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>Today</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  onlineDateFilter === todayStr ? "bg-emerald-100 text-emerald-800" : "bg-muted/70 text-muted-foreground"
                )}>
                  {typeFilteredOnline.filter(a => a.slot?.date === todayStr).length}
                </span>
              </button>

              <div className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold transition-all border",
                onlineDateFilter && onlineDateFilter !== todayStr
                  ? "bg-white text-[#D95B2F] shadow-sm border-orange-300"
                  : "bg-transparent border-transparent text-muted-foreground hover:text-foreground"
              )}>
                <label htmlFor="online-date-filter" className="cursor-pointer flex items-center gap-1 text-xs">
                  <Calendar size={12} />
                  <span>Select Date:</span>
                </label>
                <input
                  id="online-date-filter"
                  type="date"
                  value={onlineDateFilter}
                  onChange={(e) => { setOnlineDateFilter(e.target.value); setOnlinePage(1); }}
                  className="bg-transparent text-xs font-bold text-foreground focus:outline-none cursor-pointer"
                />
                {onlineDateFilter && (
                  <button
                    type="button"
                    onClick={() => { setOnlineDateFilter(""); setOnlinePage(1); }}
                    className="text-muted-foreground hover:text-foreground p-0.5 rounded-full hover:bg-muted cursor-pointer"
                    title="Clear date filter"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Online Filter tabs & Reschedule button */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {["all", "pending", "rescheduled", "completed", "cancelled"].map(s => (
                <button key={s} onClick={() => handleFilterChange(s)}
                  className={cn("px-3.5 py-1.5 rounded-xl text-sm font-medium transition-all border capitalize cursor-pointer",
                    filter === s
                      ? "bg-[#D95B2F] text-white border-[#D95B2F]/5"
                      : "bg-white border-border text-muted-foreground")}>
                  {ONLINE_STATUS_LABELS[s] || s}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                setBulkRescheduleTarget({
                  isOnline: true,
                  items: pendingOnlineForBulk.map((a) => ({
                    id: a.id,
                    patientName: a.patient.name,
                    patientCode: a.patient.patientCode || `A00${a.patient.id}`,
                    date: a.slot?.date || "",
                    timeSlot: a.slot ? `${fmtTime(a.slot.startTime)} – ${fmtTime(a.slot.endTime)}` : "",
                  })),
                })
              }
              className="inline-flex items-center gap-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold px-4 py-2 rounded-full shadow-xs transition-colors cursor-pointer shrink-0"
            >
              <CalendarClock size={13} />
              <span>Reschedule</span>
              {pendingOnlineForBulk.length > 0 && (
                <span className="bg-white/25 text-white text-[11px] px-1.5 py-0.5 rounded-full leading-none">
                  {pendingOnlineForBulk.length}
                </span>
              )}
            </button>
          </div>

          {onlineLoading && onlineAppts.length === 0 ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 size={24} className="animate-spin text-muted-foreground" />
            </div>
          ) : shownOnline.length === 0 ? (
            <div className="bg-white rounded-2xl border border-border p-12 text-center">
              <Video size={40} className="text-muted-foreground/20 mx-auto mb-3" />
              <p className="font-semibold text-muted-foreground">No appointments found</p>
            </div>
          ) : (
            <OnlineAppointmentsTable
              appts={paginatedOnline}
              showTokenColumn={consultationType !== "time"}
              onAppointmentsVisible={markOnlineSeen}
              onJoinToggle={toggleJoin}
              onRenotify={renotify}
              onNextNotify={openNextNotifyModal}
              notifyingId={notifyingId}
              onJoinCall={appt => setAdminCall({ apptId: appt.id, patientName: appt.patient.name })}
              onPrescriptionClick={appt => setUploadModalAppt(appt)}
              onCancel={(onlineAppt) => {
                const code = onlineAppt.patient.patientCode || `A00${onlineAppt.patient.id}`;
                setCancellingAppt({
                  id: onlineAppt.id,
                  patientName: onlineAppt.patient.name,
                  patientCode: code,
                  status: onlineAppt.status,
                  isOnline: true,
                  date: onlineAppt.slot?.date,
                });
              }}
              onReschedule={(onlineAppt) => {
                setRescheduleModal({
                  id: onlineAppt.id,
                  patientName: onlineAppt.patient.name,
                  patientPhone: onlineAppt.patient.phone || "",
                  patientEmail: onlineAppt.patient.email || "",
                  date: onlineAppt.slot?.date || "",
                  timeSlot: onlineAppt.slot ? `${fmtTime(onlineAppt.slot.startTime)} – ${fmtTime(onlineAppt.slot.endTime)}` : "",
                  status: onlineAppt.status,
                  followUpConfirmed: false,
                  paymentStatus: "paid",
                  createdAt: onlineAppt.createdAt,
                  isOnline: true,
                } as any);
              }}
              onDelete={deleteAppt}
              onResetToPending={resetToPending}
              onMarkDone={markDone}
              currentPage={onlinePage}
              totalItems={shownOnline.length}
              pageSize={PAGE_SIZE}
              onPageChange={setOnlinePage}
            />
          )}
        </div>
      )}

      {/* ── IN-PERSON TAB ────────────────────────────────────────── */}
      {mainTab === "inperson" && (
        <div className="space-y-5">

          {/* Row 1: Consultation Type Filters on left, Date Filters on right */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 p-1.5 bg-muted/40 rounded-2xl border border-border w-fit">
              <button
                type="button"
                onClick={() => handleConsultationTypeChange("all")}
                className={cn(
                  "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  consultationType === "all"
                    ? "bg-white text-foreground shadow-sm border border-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>All</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  consultationType === "all" ? "bg-muted text-foreground" : "bg-muted/70 text-muted-foreground"
                )}>
                  {appts.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleConsultationTypeChange("time")}
                className={cn(
                  "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  consultationType === "time"
                    ? "bg-white text-emerald-800 shadow-sm border border-emerald-200"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Clock size={13} className={consultationType === "time" ? "text-emerald-700" : "text-muted-foreground"} />
                <span>Time-Based Consultation</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  consultationType === "time" ? "bg-emerald-100 text-emerald-800" : "bg-muted/70 text-muted-foreground"
                )}>
                  {offlineTimeCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleConsultationTypeChange("token")}
                className={cn(
                  "px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  consultationType === "token"
                    ? "bg-white text-[#D95B2F] shadow-sm border border-orange-200"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Ticket size={13} className={consultationType === "token" ? "text-[#D95B2F]" : "text-muted-foreground"} />
                <span>Token-Based Consultation</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  consultationType === "token" ? "bg-orange-100 text-[#D95B2F]" : "bg-muted/70 text-muted-foreground"
                )}>
                  {offlineTokenCount}
                </span>
              </button>
            </div>

            {/* Offline Date Filter */}
            <div className="flex items-center gap-1.5 p-1.5 bg-muted/40 rounded-2xl border border-border w-fit shrink-0">
              <button
                type="button"
                onClick={() => { setOfflineDateFilter(""); setOfflinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  !offlineDateFilter
                    ? "bg-white text-foreground shadow-sm border border-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>All</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  !offlineDateFilter ? "bg-muted text-foreground" : "bg-muted/70 text-muted-foreground"
                )}>
                  {typeFilteredOffline.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => { setOfflineDateFilter(todayStr); setOfflinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  offlineDateFilter === todayStr
                    ? "bg-white text-emerald-800 shadow-sm border border-emerald-300"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>Today</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  offlineDateFilter === todayStr ? "bg-emerald-100 text-emerald-800" : "bg-muted/70 text-muted-foreground"
                )}>
                  {typeFilteredOffline.filter(a => a.date === todayStr).length}
                </span>
              </button>

              <div className={cn(
                "flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold transition-all border",
                offlineDateFilter && offlineDateFilter !== todayStr
                  ? "bg-white text-[#D95B2F] shadow-sm border-orange-300"
                  : "bg-transparent border-transparent text-muted-foreground hover:text-foreground"
              )}>
                <label htmlFor="offline-date-filter" className="cursor-pointer flex items-center gap-1 text-xs">
                  <Calendar size={12} />
                  <span>Select Date:</span>
                </label>
                <input
                  id="offline-date-filter"
                  type="date"
                  value={offlineDateFilter}
                  onChange={(e) => { setOfflineDateFilter(e.target.value); setOfflinePage(1); }}
                  className="bg-transparent text-xs font-bold text-foreground focus:outline-none cursor-pointer"
                />
                {offlineDateFilter && (
                  <button
                    type="button"
                    onClick={() => { setOfflineDateFilter(""); setOfflinePage(1); }}
                    className="text-muted-foreground hover:text-foreground p-0.5 rounded-full hover:bg-muted cursor-pointer"
                    title="Clear date filter"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Row 2: Status Filters on left, Session Filters on right */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Filter tabs */}
            <div className="flex flex-wrap items-center gap-2">
              {["all", "pending", "in_queue", "in_progress", "completed", "rescheduled", "cancelled"].map(s => (
                <button key={s} onClick={() => handleFilterChange(s)}
                  className={cn("px-3.5 py-1.5 rounded-xl text-sm font-medium transition-all border capitalize cursor-pointer",
                    filter === s
                      ? "bg-[#D95B2F] text-white border-[#D95B2F]/5"
                      : "bg-white border-border text-muted-foreground hover:text-foreground")}>
                  {STATUS_LABELS[s] || s}
                </button>
              ))}
            </div>

            {/* Offline Morning & Evening Session Filter Toggle */}
            <div className="flex items-center gap-1.5 p-1.5 bg-muted/40 rounded-2xl border border-border w-fit shrink-0">
              <button
                type="button"
                onClick={() => { setOfflineSessionFilter("all"); setOfflinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  offlineSessionFilter === "all"
                    ? "bg-white text-foreground shadow-sm border border-border"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>All</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  offlineSessionFilter === "all" ? "bg-muted text-foreground" : "bg-muted/70 text-muted-foreground"
                )}>
                  {dateFilteredOfflineForSessions.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => { setOfflineSessionFilter("morning"); setOfflinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  offlineSessionFilter === "morning"
                    ? "bg-white text-amber-800 shadow-sm border border-amber-300"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Sun size={13} className={offlineSessionFilter === "morning" ? "text-amber-600" : "text-muted-foreground"} />
                <span>Morning Session</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  offlineSessionFilter === "morning" ? "bg-amber-100 text-amber-800" : "bg-muted/70 text-muted-foreground"
                )}>
                  {dateFilteredOfflineForSessions.filter(a => getSessionForAppointment(a) === "morning").length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => { setOfflineSessionFilter("evening"); setOfflinePage(1); }}
                className={cn(
                  "px-3 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer",
                  offlineSessionFilter === "evening"
                    ? "bg-white text-indigo-800 shadow-sm border border-indigo-300"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Moon size={13} className={offlineSessionFilter === "evening" ? "text-indigo-600" : "text-muted-foreground"} />
                <span>Evening Session</span>
                <span className={cn(
                  "text-[10px] px-1.5 py-0.5 rounded-full font-bold",
                  offlineSessionFilter === "evening" ? "bg-indigo-100 text-indigo-800" : "bg-muted/70 text-muted-foreground"
                )}>
                  {dateFilteredOfflineForSessions.filter(a => getSessionForAppointment(a) === "evening").length}
                </span>
              </button>
            </div>
          </div>

          {/* Row 3: Bulk Reschedule button above the table */}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() =>
                setBulkRescheduleTarget({
                  isOnline: false,
                  items: pendingOfflineForBulk.map((a) => ({
                    id: a.id,
                    patientName: a.patientName,
                    patientCode: (a as any).patientCode || "—",
                    date: a.date,
                    timeSlot: a.timeSlot,
                  })),
                })
              }
              className="inline-flex items-center gap-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold px-4 py-2 rounded-full shadow-xs transition-colors cursor-pointer shrink-0"
            >
              <CalendarClock size={13} />
              <span>Reschedule</span>
              {pendingOfflineForBulk.length > 0 && (
                <span className="bg-white/25 text-white text-[11px] px-1.5 py-0.5 rounded-full leading-none">
                  {pendingOfflineForBulk.length}
                </span>
              )}
            </button>
          </div>

          {/* Table List with Pagination */}
          <div>
            {loading && appts.length === 0 ? (
              <div className="py-16 text-center text-muted-foreground flex items-center justify-center gap-2">
                <Loader2 size={16} className="animate-spin" /> Loading…
              </div>
            ) : shownOffline.length === 0 ? (
              <div className="py-16 text-center text-muted-foreground bg-white rounded-2xl border border-border">
                {offlineDateFilter ? (
                  <div className="space-y-1">
                    <p className="font-semibold text-foreground">No appointments found for {fmtFull(offlineDateFilter)}</p>
                    <button
                      type="button"
                      onClick={() => setOfflineDateFilter("")}
                      className="text-xs text-[#D95B2F] underline hover:opacity-80 cursor-pointer"
                    >
                      Clear date filter
                    </button>
                  </div>
                ) : (
                  "No appointments found"
                )}
              </div>
            ) : (
              <>
                {offlineErr && (
                  <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-xs font-medium text-black shadow-xs">
                    <span>{offlineErr}</span>
                    <button type="button" onClick={() => setOfflineErr("")} className="text-gray-500 hover:text-black cursor-pointer">
                      <X size={14} />
                    </button>
                  </div>
                )}
                <OfflineAppointmentsTable
                appts={paginatedOffline}
                showTokenColumn={consultationType !== "time"}
                onAppointmentsVisible={markOfflineSeen}
                onApprove={approve}
                onReschedule={setRescheduleModal}
                onCancel={(appt) => setCancellingAppt({
                id: appt.id,
                patientName: appt.patientName,
                patientCode: (appt as any).patientCode || "—",
                status: appt.status,
                isOnline: false,
                date: appt.date,
              })}
                onDelete={(appt) => setDeletingOfflineAppt(appt)}
                onPay={setPayModal}
                onSendToDoctor={sendToDoctor}
                updatingId={updatingId}
                onFollowUp={setFollowUpModal}
                onPrintReceipt={setReceiptModalAppt}
                currentPage={offlinePage}
                totalItems={shownOffline.length}
                pageSize={PAGE_SIZE}
                onPageChange={setOfflinePage}
              />
              </>
            )}
          </div>
        </div>
      )}

      <AdminToastContainer toasts={toasts} onDismiss={dismissToast} />

      {/* Print CSS styling */}
      <style>{`
        @page {
          size: auto;
          margin: 8mm auto;
        }
        @media print {
          .grecaptcha-badge {
            visibility: hidden !important;
            opacity: 0 !important;
            display: none !important;
          }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            width: 100% !important;
            height: auto !important;
          }
          body * {
            visibility: hidden;
          }
          #printable-receipt, #printable-receipt * {
            visibility: visible;
          }
          #printable-receipt {
            position: absolute;
            left: 50%;
            top: 10px;
            transform: translateX(-50%);
            width: 320px;
            max-width: 80mm;
            padding: 20px !important;
            margin: 0 auto !important;
            border: 1px solid #CBD5E1 !important;
            border-radius: 16px !important;
            background: #ffffff !important;
            box-shadow: none !important;
            page-break-inside: avoid;
            break-inside: avoid;
          }
          #printable-receipt .receipt-info-table {
            width: 100% !important;
          }
          #printable-receipt .receipt-row {
            display: flex !important;
            justify-content: space-between !important;
            align-items: center !important;
            width: 100% !important;
            margin-bottom: 8px !important;
          }
          #printable-receipt .receipt-label {
            text-align: left !important;
            white-space: nowrap !important;
            font-weight: 700 !important;
          }
          #printable-receipt .receipt-value {
            text-align: right !important;
            font-weight: 700 !important;
          }
        }
      `}</style>
    <OnlineNotifyModal
      appt={
        notifyModalAppt
          ? {
              id: notifyModalAppt.id,
              patientName: notifyModalAppt.patient.name,
              dateLabel: fmt(notifyModalAppt.slot.date),
            }
          : null
      }
      onClose={() => setNotifyModalAppt(null)}
      onSuccess={(apptId, nextNotifiedAt) => {
        setOnlineAppts(prev =>
          prev.map(a => (a.id === apptId ? { ...a, nextNotifiedAt } : a))
        );
        setNotifyModalAppt(null);
        toast({ title: "Notification sent successfully." });
      }}
    />
    </AdminLayout>
  );
}
