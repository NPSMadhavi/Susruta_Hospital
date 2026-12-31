import { patientLocale, patientLanguage } from './patient-i18n';
const TZ = "Asia/Kolkata";

/** User's local IANA timezone from the browser */
export function localTZ(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Given a date (YYYY-MM-DD) and HH:MM time (both in IST),
 * returns { ist: "8:00 AM", local: "2:30 AM" | null }.
 * `local` is null when the browser timezone matches IST or produces the same display string.
 */
export function dualSlotTime(date: string, hhmm: string): { ist: string; local: string | null } {
  const dt = new Date(`${date}T${hhmm}:00+05:30`);
  const istStr = dt.toLocaleTimeString(patientLocale('en-US'), { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true });
  const ltz = localTZ();
  if (ltz === TZ) return { ist: istStr, local: null };
  const localStr = dt.toLocaleTimeString(patientLocale('en-US'), { timeZone: ltz, hour: "numeric", minute: "2-digit", hour12: true });
  if (localStr === istStr) return { ist: istStr, local: null };
  return { ist: istStr, local: localStr };
}

/**
 * Parse an offline time-slot string (e.g. "10:00 AM - 10:15 AM") and return
 * { display: original string, local: local-time range | null }.
 * `local` is null when the user is in IST or the display would be the same.
 */
export function dualOfflineTime(date: string, timeSlotStr: string): { display: string; local: string | null } {
  const ltz = localTZ();
  if (ltz === TZ) return { display: timeSlotStr, local: null };
  const re = /(\d{1,2}):(\d{2})\s*([AaPp][Mm])/g;
  const matches = [...timeSlotStr.matchAll(re)];
  if (!matches.length) return { display: timeSlotStr, local: null };
  function to24(h: string, m: string, ampm: string): string {
    let hh = parseInt(h);
    if (ampm.toLowerCase() === "pm" && hh !== 12) hh += 12;
    if (ampm.toLowerCase() === "am" && hh === 12) hh = 0;
    return `${hh.toString().padStart(2, "0")}:${m}`;
  }
  const localTimes = matches.map(m => {
    const dt = new Date(`${date}T${to24(m[1], m[2], m[3])}:00+05:30`);
    return dt.toLocaleTimeString(patientLocale('en-US'), { timeZone: ltz, hour: "numeric", minute: "2-digit", hour12: true });
  });
  const localDisplay = localTimes.length === 2 ? `${localTimes[0]} – ${localTimes[1]}` : localTimes[0];
  return { display: timeSlotStr, local: localDisplay };
}

/** Today's date in IST as YYYY-MM-DD */
export function todayIST(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}

/** Format a date-only string (YYYY-MM-DD) for display in IST locale */
export function fmtDate(
  d: string,
  opts?: Intl.DateTimeFormatOptions
): string {
  const defaultOpts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    day: "numeric",
    month: patientLanguage() === "te" ? "long" : "short",
    year: "numeric",
  };
  return new Date(d + "T00:00:00+05:30").toLocaleDateString(patientLocale('en-IN'), { timeZone: TZ, ...(opts ?? defaultOpts) });
}

/** Format a UTC ISO timestamp for donation display in Asia/Kolkata locale */
export function fmtDonationDateTime(iso: string | Date | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(patientLocale('en-IN'), {
    timeZone: TZ,
    day: "numeric",
    month: patientLanguage() === "te" ? "long" : "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Format a UTC timestamp for IST display (date + time) */
export function fmtTimestamp(
  ts: string | Date,
  opts: Intl.DateTimeFormatOptions = {}
): string {
  return new Date(ts).toLocaleString(patientLocale('en-IN'), { timeZone: TZ, ...opts });
}

/** Format a UTC timestamp — time only — in IST */
export function fmtTimeIST(
  ts: string | Date,
  opts: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", second: "2-digit" }
): string {
  return new Date(ts).toLocaleTimeString(patientLocale('en-IN'), { timeZone: TZ, ...opts }) + " IST";
}

/** Format a UTC timestamp — date only — in IST */
export function fmtDateFromTs(
  ts: string | Date,
  opts?: Intl.DateTimeFormatOptions
): string {
  const defaultOpts: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: patientLanguage() === "te" ? "long" : "short",
  };
  return new Date(ts).toLocaleDateString(patientLocale('en-IN'), { timeZone: TZ, ...(opts ?? defaultOpts) });
}

/** Current time in IST in minutes from midnight (0 - 1439) */
export function nowISTMinutes(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  return hour * 60 + minute;
}

/**
 * Check whether an online slot has exceeded (passed) in IST.
 * @param date - YYYY-MM-DD
 * @param startTime - "HH:MM" (e.g. "10:00")
 */
export function isSlotExceeded(date: string, startTime: string): boolean {
  const today = todayIST();
  if (date < today) return true;
  if (date > today) return false;
  const [h, m] = startTime.split(":").map(Number);
  const slotMinutes = (h || 0) * 60 + (m || 0);
  return slotMinutes <= nowISTMinutes();
}

export interface OfflineSessionDefault {
  label: string;
  total: number;
  cutoffMinutes: number;
  isAvailable: boolean;
  booked: number;
  remaining: number;
}

/**
 * Single source of truth for default offline consultation session timings & slot counts.
 * Monday - Saturday:
 *   Morning: 10:00 AM - 1:30 PM (14 slots of 15 min, cutoff 13:30 / 810 mins)
 *   Evening: 6:00 PM - 10:00 PM (16 slots of 15 min, cutoff 22:00 / 1320 mins)
 * Sunday:
 *   Morning: 10:00 AM - 1:00 PM (12 slots of 15 min, cutoff 13:00 / 780 mins)
 *   Evening: Closed on Sunday (0 slots)
 */
export function getDefaultOfflineSession(dateStr?: string | null, session: "morning" | "evening" = "morning"): OfflineSessionDefault {
  const isSunday = dateStr ? new Date(dateStr + "T12:00:00+05:30").getDay() === 0 : false;
  if (session === "morning") {
    if (isSunday) {
      return {
        label: "10 AM - 1 PM",
        total: 12,
        cutoffMinutes: 13 * 60,
        isAvailable: true,
        booked: 0,
        remaining: 12,
      };
    }
    return {
      label: "10 AM - 1:30 PM",
      total: 14,
      cutoffMinutes: 13 * 60 + 30,
      isAvailable: true,
      booked: 0,
      remaining: 14,
    };
  } else {
    if (isSunday) {
      return {
        label: "Closed on Sunday",
        total: 0,
        cutoffMinutes: 0,
        isAvailable: false,
        booked: 0,
        remaining: 0,
      };
    }
    return {
      label: "6 PM - 10 PM",
      total: 16,
      cutoffMinutes: 22 * 60,
      isAvailable: true,
      booked: 0,
      remaining: 16,
    };
  }
}

/**
 * Check whether an offline session has exceeded (passed) in IST.
 * Morning session: Mon-Sat 10 AM - 1:30 PM (ends at 13:30 / 810 mins).
 * Sunday morning: 10 AM - 1 PM (ends at 13:00 / 780 mins).
 * Evening session: 6 PM - 10 PM (ends at 22:00 / 1320 mins).
 */
export function isOfflineSessionExceeded(date: string, session: "morning" | "evening"): boolean {
  const today = todayIST();
  if (date < today) return true;
  if (date > today) return false;
  const currentMins = nowISTMinutes();
  if (session === "morning") {
    const isSunday = new Date(date + "T12:00:00+05:30").getDay() === 0;
    return currentMins >= (isSunday ? 13 * 60 : 13 * 60 + 30);
  } else {
    // 22:00 (10:00 PM) cutoff
    return currentMins >= 22 * 60;
  }
}

/**
 * Check whether an appointment calendar date is strictly before today in IST (hospital timezone).
 * This is a DATE-ONLY check. It NEVER checks or compares time.
 * If the appointment date is today (regardless of time) or in the future, it returns false.
 */
export function isAppointmentDatePassed(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const today = todayIST();
  let apptDate = dateStr.trim();
  if (apptDate.includes("T")) {
    apptDate = new Date(apptDate).toLocaleDateString("en-CA", { timeZone: TZ });
  } else if (!/^\d{4}-\d{2}-\d{2}$/.test(apptDate)) {
    try {
      apptDate = new Date(apptDate + "T00:00:00+05:30").toLocaleDateString("en-CA", { timeZone: TZ });
    } catch {
      apptDate = apptDate.split("T")[0].trim();
    }
  }
  return apptDate < today;
}

