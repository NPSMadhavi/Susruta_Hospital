import { Router } from "express";
import { db, blockedDatesTable, openMonthsTable, appointmentsTable, customDayTimingsTable, onlineSlotSessionsTable, onlineSlotsTable, onlineAppointmentsTable, siteSettingsTable, patientsTable } from "@workspace/db";
import { eq, and, sql, ne, inArray, isNotNull } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";
import {
  type AffectedAppointmentItem,
  dispatchDateBlockedNotifications,
  dispatchScheduleChangeNotifications,
} from "../lib/notification-service";
import { ensureSiteSettingsAndInhouseSchema } from "../migrations/ensure_site_settings_and_inhouse_schema";

const router = Router();

// Ensure custom_day_timings and offline scheduling tables/columns exist in PostgreSQL database
async function ensureCustomDayTimingsTable() {
  try {
    await ensureSiteSettingsAndInhouseSchema();
  } catch (err: any) {
    console.error("⚠️ Failed to ensure site_settings schema:", err?.message || err);
  }
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS public.custom_day_timings (
        id SERIAL PRIMARY KEY,
        date VARCHAR(10) NOT NULL UNIQUE,
        morning_enabled BOOLEAN NOT NULL DEFAULT true,
        morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM',
        morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM',
        evening_enabled BOOLEAN NOT NULL DEFAULT true,
        evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM',
        evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM',
        slot_interval_minutes INTEGER NOT NULL DEFAULT 30,
        morning_max_tokens INTEGER NOT NULL DEFAULT 30,
        evening_max_tokens INTEGER NOT NULL DEFAULT 40,
        note TEXT,
        delete_column INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      ALTER TABLE public.custom_day_timings ADD COLUMN IF NOT EXISTS delete_column INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE public.custom_day_timings ADD COLUMN IF NOT EXISTS morning_max_tokens INTEGER NOT NULL DEFAULT 30;
      ALTER TABLE public.custom_day_timings ADD COLUMN IF NOT EXISTS evening_max_tokens INTEGER NOT NULL DEFAULT 40;
      ALTER TABLE public.custom_day_timings ALTER COLUMN morning_end SET DEFAULT '01:30 PM';

      -- site_settings offline configuration
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS offline_scheduling_type VARCHAR(30) NOT NULL DEFAULT 'TIME_BASED';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_morning_enabled BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_evening_enabled BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS time_slot_interval_minutes INTEGER NOT NULL DEFAULT 15;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_enabled BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_morning_max_tokens INTEGER NOT NULL DEFAULT 30;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_enabled BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS token_evening_max_tokens INTEGER NOT NULL DEFAULT 40;

      -- appointments token fields
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS delete_column INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS payment_through VARCHAR(20);
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED';
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS session_name VARCHAR(20);
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS token_number INTEGER;
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS token_status VARCHAR(20) NOT NULL DEFAULT 'waiting';

      -- site_settings online configuration
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_enabled BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_start VARCHAR(10) NOT NULL DEFAULT '10:00 AM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_end VARCHAR(10) NOT NULL DEFAULT '01:30 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_morning_max_tokens INTEGER NOT NULL DEFAULT 30;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_enabled BOOLEAN NOT NULL DEFAULT true;
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_start VARCHAR(10) NOT NULL DEFAULT '06:00 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_end VARCHAR(10) NOT NULL DEFAULT '10:00 PM';
      ALTER TABLE public.site_settings ADD COLUMN IF NOT EXISTS online_token_evening_max_tokens INTEGER NOT NULL DEFAULT 40;

      -- online_slot_sessions dual scheduling fields
      ALTER TABLE public.online_slot_sessions ADD COLUMN IF NOT EXISTS scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED';
      ALTER TABLE public.online_slot_sessions ADD COLUMN IF NOT EXISTS session_name VARCHAR(10);
      ALTER TABLE public.online_slot_sessions ADD COLUMN IF NOT EXISTS max_tokens INTEGER;

      -- online_appointments dual scheduling fields
      ALTER TABLE public.online_appointments ADD COLUMN IF NOT EXISTS scheduling_type VARCHAR(20) NOT NULL DEFAULT 'TIME_BASED';
      ALTER TABLE public.online_appointments ADD COLUMN IF NOT EXISTS session_name VARCHAR(10);
      ALTER TABLE public.online_appointments ADD COLUMN IF NOT EXISTS token_number INTEGER;
      ALTER TABLE public.online_appointments ADD COLUMN IF NOT EXISTS token_status VARCHAR(20) NOT NULL DEFAULT 'waiting';
      ALTER TABLE public.online_appointments ALTER COLUMN slot_id DROP NOT NULL;
    `);
  } catch (err: any) {
    console.error("⚠️ Failed to ensure offline scheduling schema:", err.message);
  }
}
ensureCustomDayTimingsTable();

export const MORNING_SLOTS_WEEKDAY = [
  "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
  "12:00 PM", "12:30 PM", "01:00 PM"
];

export const MORNING_SLOTS_SUNDAY = [
  "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
  "12:00 PM", "12:30 PM"
];

export const MORNING_SLOTS = MORNING_SLOTS_WEEKDAY;

const EVENING_SLOTS = [
  "06:00 PM", "06:30 PM", "07:00 PM", "07:30 PM",
  "08:00 PM", "08:30 PM", "09:00 PM", "09:30 PM", "10:00 PM"
];

export function parseTimeString(timeStr: string): number {
  if (!timeStr) return 0;
  const [time, period] = timeStr.trim().split(/\s+/);
  let [h, m] = (time || "").split(":").map(Number);
  if (isNaN(h)) h = 0;
  if (isNaN(m)) m = 0;
  if (period?.toUpperCase() === "PM" && h < 12) h += 12;
  if (period?.toUpperCase() === "AM" && h === 12) h = 0;
  return h * 60 + m;
}

export function formatMinutesToTimeString(mins: number): string {
  let h = Math.floor(mins / 60);
  const m = mins % 60;
  const period = h >= 12 ? "PM" : "AM";
  if (h > 12) h -= 12;
  if (h === 0) h = 12;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`;
}

export function generateTimeSlots(startStr: string, endStr: string, intervalMins: number = 30): string[] {
  const startMins = parseTimeString(startStr);
  const endMins = parseTimeString(endStr);
  if (endMins <= startMins) return [];
  const slots: string[] = [];
  const step = intervalMins > 0 ? intervalMins : 30;
  for (let current = startMins; current + step <= endMins; current += step) {
    slots.push(formatMinutesToTimeString(current));
  }
  return slots;
}

function getDaysInMonth(year: number, month: number): string[] {
  const daysInMonth = new Date(year, month, 0).getDate();
  const days: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    days.push(`${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  return days;
}

router.get("/", async (req, res) => {
  const { month } = req.query as { month: string };
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    res.status(400).json({ error: "invalid_month", message: "Month must be in YYYY-MM format" });
    return;
  }

  const [year, monthNum] = month.split("-").map(Number);

  const openMonthRecord = await db
    .select()
    .from(openMonthsTable)
    .where(and(eq(openMonthsTable.month, month), eq(openMonthsTable.deleteColumn, 0)));

  const isOpen = openMonthRecord.length > 0 ? openMonthRecord[0].isOpen : true;

  const blocked = await db.select().from(blockedDatesTable).where(eq(blockedDatesTable.deleteColumn, 0));
  const blockedSet = new Set(blocked.map((b) => b.date));

  const allDays = getDaysInMonth(year, monthNum);
  const today = new Date().toISOString().split("T")[0];
  const availableDates = isOpen
    ? allDays.filter((d) => d >= today && !blockedSet.has(d))
    : [];

  res.json({
    month,
    isOpen,
    availableDates,
    blockedDates: blocked.filter((b) => b.date.startsWith(month)).map((b) => b.date),
  });
});

router.get("/slots", async (req, res) => {
  const { date } = req.query as { date: string };
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "invalid_date", message: "Date must be in YYYY-MM-DD format" });
    return;
  }

  const blocked = await db.select().from(blockedDatesTable).where(and(eq(blockedDatesTable.date, date), eq(blockedDatesTable.deleteColumn, 0)));
  if (blocked.length > 0) {
    const dayOfWeek = new Date(date + "T12:00:00+05:30").getDay();
    const isSunday = dayOfWeek === 0;
    const morningList = isSunday ? MORNING_SLOTS_SUNDAY : MORNING_SLOTS_WEEKDAY;
    const allSlots = isSunday ? morningList : [...morningList, ...EVENING_SLOTS];
    res.json(allSlots.map((t) => ({ time: t, available: false })));
    return;
  }

  const [customTiming] = await db
    .select()
    .from(customDayTimingsTable)
    .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));

  const onlineSessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(and(eq(onlineSlotSessionsTable.date, date), eq(onlineSlotSessionsTable.deleteColumn, 0)));

  let allSlots: string[] = [];

  if (customTiming) {
    const morningSlots = customTiming.morningEnabled
      ? generateTimeSlots(customTiming.morningStart, customTiming.morningEnd, customTiming.slotIntervalMinutes)
      : [];
    const eveningSlots = customTiming.eveningEnabled
      ? generateTimeSlots(customTiming.eveningStart, customTiming.eveningEnd, customTiming.slotIntervalMinutes)
      : [];
    allSlots = [...morningSlots, ...eveningSlots];
  } else if (onlineSessions.length > 0) {
    function formatHHMMTo12Hour(hhmm: string): string {
      if (!hhmm) return "";
      const [hStr, mStr] = hhmm.split(":");
      let h = parseInt(hStr, 10);
      const m = parseInt(mStr || "0", 10);
      const period = h >= 12 ? "PM" : "AM";
      if (h > 12) h -= 12;
      if (h === 0) h = 12;
      return `${h}:${String(m).padStart(2, "0")} ${period}`;
    }

    const sessionSlots: string[] = [];
    for (const session of onlineSessions) {
      const startStr = formatHHMMTo12Hour(session.startTime);
      const endStr = formatHHMMTo12Hour(session.endTime);
      const slots = generateTimeSlots(startStr, endStr, session.intervalMinutes || 30);
      sessionSlots.push(...slots);
    }
    const dayOfWeek = new Date(date + "T12:00:00+05:30").getDay();
    const isSunday = dayOfWeek === 0;
    if (isSunday && !onlineSessions.some((s) => parseInt(s.startTime.split(":")[0], 10) < 12)) {
      sessionSlots.unshift(...MORNING_SLOTS_SUNDAY);
    }
    allSlots = Array.from(new Set(sessionSlots));
  } else {
    const dayOfWeek = new Date(date + "T12:00:00+05:30").getDay(); // 0 = Sunday
    const isSunday = dayOfWeek === 0;
    const [settings] = await db.select().from(siteSettingsTable);
    const mEnabled = settings ? (settings.timeMorningEnabled ?? true) : true;
    const mStart = settings?.timeMorningStart || "10:00 AM";
    const mEnd = isSunday ? "01:00 PM" : (settings?.timeMorningEnd || "01:30 PM");
    const interval = settings?.timeSlotIntervalMinutes || 15;

    const eEnabled = isSunday ? false : (settings ? (settings.timeEveningEnabled ?? true) : true);
    const eStart = settings?.timeEveningStart || "06:00 PM";
    const eEnd = settings?.timeEveningEnd || "10:00 PM";

    const morningList = mEnabled ? generateTimeSlots(mStart, mEnd, interval) : [];
    const eveningList = eEnabled ? generateTimeSlots(eStart, eEnd, interval) : [];
    allSlots = isSunday ? morningList : [...morningList, ...eveningList];
  }

  const bookedAppts = await db
    .select()
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.date, date), eq(appointmentsTable.status, "confirmed"), eq(appointmentsTable.deleteColumn, 0)));

  const bookedSlots = new Set(bookedAppts.map((a) => a.timeSlot));

  res.json(allSlots.map((t) => ({ time: t, available: !bookedSlots.has(t) })));
});

// ── WEEKLY SCHEDULE (PUBLIC WORKING HOURS DROPDOWN) ─────────
router.get("/weekly-schedule", async (_req, res) => {
  await ensureCustomDayTimingsTable();
  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const todayMidnight = new Date(`${todayStr}T12:00:00+05:30`);
  const dayOfWeek = todayMidnight.getDay(); // 0=Sun..6=Sat
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;

  const weekDates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(todayMidnight.getTime() + (mondayOffset + i) * 86_400_000);
    weekDates.push(d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
  }

  const [settings] = await db.select().from(siteSettingsTable).limit(1);
  const customRows = await db
    .select()
    .from(customDayTimingsTable)
    .where(and(inArray(customDayTimingsTable.date, weekDates), eq(customDayTimingsTable.deleteColumn, 0)));
  const blockedRows = await db
    .select()
    .from(blockedDatesTable)
    .where(and(inArray(blockedDatesTable.date, weekDates), eq(blockedDatesTable.deleteColumn, 0)));

  const customByDate = new Map(customRows.map((r) => [r.date, r]));
  const blockedByDate = new Map(blockedRows.map((r) => [r.date, r]));

  const isToken = settings?.offlineSchedulingType === "TOKEN_BASED";
  const defMEnabled = isToken ? settings?.tokenMorningEnabled !== false : settings?.timeMorningEnabled !== false;
  const defMStart = (isToken ? settings?.tokenMorningStart : settings?.timeMorningStart) || "10:00 AM";
  const defMEnd = (isToken ? settings?.tokenMorningEnd : settings?.timeMorningEnd) || "01:30 PM";
  const defEEnabled = isToken ? settings?.tokenEveningEnabled !== false : settings?.timeEveningEnabled !== false;
  const defEStart = (isToken ? settings?.tokenEveningStart : settings?.timeEveningStart) || "06:00 PM";
  const defEEnd = (isToken ? settings?.tokenEveningEnd : settings?.timeEveningEnd) || "10:00 PM";

  const dayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  const days = weekDates.map((dateStr, idx) => {
    const dayName = dayNames[idx];
    const isSunday = idx === 6;
    const blocked = blockedByDate.get(dateStr);
    const custom = customByDate.get(dateStr);

    if (blocked) {
      return {
        date: dateStr,
        dayName,
        isToday: dateStr === todayStr,
        isOpen: false,
        isBlocked: true,
        hasCustomTiming: false,
        timings: isSunday ? ["10:00 AM – 01:00 PM"] : [],
        reason: blocked.reason?.trim() || null,
      };
    }

    if (custom) {
      const timings: string[] = [];
      if (custom.morningEnabled) timings.push(`${custom.morningStart} – ${custom.morningEnd}`);
      if (custom.eveningEnabled) timings.push(`${custom.eveningStart} – ${custom.eveningEnd}`);
      return {
        date: dateStr,
        dayName,
        isToday: dateStr === todayStr,
        isOpen: timings.length > 0,
        isBlocked: false,
        hasCustomTiming: true,
        timings,
        reason: custom.note?.trim() || null,
      };
    }

    if (isSunday) {
      return {
        date: dateStr,
        dayName,
        isToday: dateStr === todayStr,
        isOpen: true,
        isBlocked: false,
        hasCustomTiming: false,
        timings: ["10:00 AM – 01:00 PM"],
        reason: null,
      };
    }

    const timings: string[] = [];
    if (defMEnabled) timings.push(`${defMStart} – ${defMEnd}`);
    if (defEEnabled) timings.push(`${defEStart} – ${defEEnd}`);
    return {
      date: dateStr,
      dayName,
      isToday: dateStr === todayStr,
      isOpen: timings.length > 0,
      isBlocked: false,
      hasCustomTiming: false,
      timings,
      reason: null,
    };
  });

  res.json({ today: todayStr, days });
});

// ── CUSTOM DAY TIMINGS ──────────────────────────────────────
router.get("/custom-timings", async (_req, res) => {
  await ensureCustomDayTimingsTable();
  const timings = await db
    .select()
    .from(customDayTimingsTable)
    .where(eq(customDayTimingsTable.deleteColumn, 0))
    .orderBy(customDayTimingsTable.date);
  res.json(
    timings.map((t) => ({
      ...t,
      createdAt: t.createdAt.toISOString(),
    }))
  );
});

router.post("/custom-timings", requireAdmin, async (req, res) => {
  await ensureCustomDayTimingsTable();
  const {
    date,
    morningEnabled = true,
    morningStart = "10:00 AM",
    morningEnd = "01:30 PM",
    eveningEnabled = true,
    eveningStart = "06:00 PM",
    eveningEnd = "10:00 PM",
    slotIntervalMinutes = 30,
    morningMaxTokens = 30,
    eveningMaxTokens = 40,
    note = null,
  } = req.body;

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "invalid_date", message: "Date must be YYYY-MM-DD" });
    return;
  }

  const parsedMorningMax = Math.max(1, parseInt(String(morningMaxTokens), 10) || 30);
  const parsedEveningMax = Math.max(1, parseInt(String(eveningMaxTokens), 10) || 40);

  // Validate token capacity against existing active bookings for that date
  const existingAppts = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.date, date),
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  const existingMorningBooked = existingAppts.filter((a) =>
    a.sessionName === "morning" ||
    a.timeSlot.includes("10 AM") ||
    a.timeSlot.includes("1:30 PM") ||
    a.timeSlot.includes("1 PM") ||
    a.timeSlot.includes("9 AM") ||
    a.timeSlot.includes("Morning") ||
    a.timeSlot.startsWith("08:") ||
    a.timeSlot.startsWith("09:") ||
    a.timeSlot.startsWith("10:") ||
    a.timeSlot.startsWith("11:") ||
    a.timeSlot.startsWith("12:") ||
    a.timeSlot.startsWith("13:") ||
    a.timeSlot.startsWith("01:") ||
    a.timeSlot.startsWith("1:")
  ).length;

  const existingEveningBooked = existingAppts.filter((a) =>
    a.sessionName === "evening" ||
    a.timeSlot.includes("6 PM") ||
    a.timeSlot.includes("4 PM") ||
    a.timeSlot.includes("5 PM") ||
    a.timeSlot.includes("Evening") ||
    a.timeSlot.startsWith("16:") ||
    a.timeSlot.startsWith("17:") ||
    a.timeSlot.startsWith("18:") ||
    a.timeSlot.startsWith("19:") ||
    a.timeSlot.startsWith("20:") ||
    a.timeSlot.startsWith("21:") ||
    a.timeSlot.startsWith("04:") ||
    a.timeSlot.startsWith("05:") ||
    a.timeSlot.startsWith("06:") ||
    a.timeSlot.startsWith("07:") ||
    a.timeSlot.startsWith("08:") ||
    a.timeSlot.startsWith("09:")
  ).length;

  if (Boolean(morningEnabled) && parsedMorningMax < existingMorningBooked) {
    res.status(400).json({
      error: "capacity_below_booked",
      message: `Cannot set Morning capacity to ${parsedMorningMax} tokens because ${existingMorningBooked} appointments are already booked on ${date}.`,
    });
    return;
  }

  if (Boolean(eveningEnabled) && parsedEveningMax < existingEveningBooked) {
    res.status(400).json({
      error: "capacity_below_booked",
      message: `Cannot set Evening capacity to ${parsedEveningMax} tokens because ${existingEveningBooked} appointments are already booked on ${date}.`,
    });
    return;
  }

  const [existing] = await db
    .select()
    .from(customDayTimingsTable)
    .where(eq(customDayTimingsTable.date, date));

  // Capture previous timings before saving
  const [settingsRow] = await db.select().from(siteSettingsTable).limit(1);
  const prevMorningEnabled = existing ? existing.morningEnabled : (settingsRow?.timeMorningEnabled ?? true);
  const prevMorningStart = existing ? existing.morningStart : (settingsRow?.timeMorningStart ?? "10:00 AM");
  const prevMorningEnd = existing ? existing.morningEnd : (settingsRow?.timeMorningEnd ?? "01:30 PM");
  const prevEveningEnabled = existing ? existing.eveningEnabled : (settingsRow?.timeEveningEnabled ?? true);
  const prevEveningStart = existing ? existing.eveningStart : (settingsRow?.timeEveningStart ?? "06:00 PM");
  const prevEveningEnd = existing ? existing.eveningEnd : (settingsRow?.timeEveningEnd ?? "10:00 PM");

  let resultRecord: any;

  if (existing) {
    const [updated] = await db
      .update(customDayTimingsTable)
      .set({
        morningEnabled: Boolean(morningEnabled),
        morningStart,
        morningEnd,
        eveningEnabled: Boolean(eveningEnabled),
        eveningStart,
        eveningEnd,
        slotIntervalMinutes: Number(slotIntervalMinutes) || 30,
        morningMaxTokens: parsedMorningMax,
        eveningMaxTokens: parsedEveningMax,
        note: note || null,
        deleteColumn: 0,
      })
      .where(eq(customDayTimingsTable.date, date))
      .returning();

    resultRecord = updated;
  } else {
    const [created] = await db
      .insert(customDayTimingsTable)
      .values({
        date,
        morningEnabled: Boolean(morningEnabled),
        morningStart,
        morningEnd,
        eveningEnabled: Boolean(eveningEnabled),
        eveningStart,
        eveningEnd,
        slotIntervalMinutes: Number(slotIntervalMinutes) || 30,
        morningMaxTokens: parsedMorningMax,
        eveningMaxTokens: parsedEveningMax,
        note: note || null,
        deleteColumn: 0,
      })
      .returning();

    resultRecord = created;
  }

  // Build previous & new timing summaries and identify affected appointments
  const prevMorningLabel = prevMorningEnabled ? `Morning ${prevMorningStart} – ${prevMorningEnd}` : "Morning Closed";
  const prevEveningLabel = prevEveningEnabled ? `Evening ${prevEveningStart} – ${prevEveningEnd}` : "Evening Closed";
  const newMorningLabel = morningEnabled ? `Morning ${morningStart} – ${morningEnd}` : "Morning Closed";
  const newEveningLabel = eveningEnabled ? `Evening ${eveningStart} – ${eveningEnd}` : "Evening Closed";

  const morningBlocked = prevMorningEnabled && !Boolean(morningEnabled);
  const eveningBlocked = prevEveningEnabled && !Boolean(eveningEnabled);
  const morningTimingChanged =
    Boolean(morningEnabled) && (prevMorningStart !== morningStart || prevMorningEnd !== morningEnd || !prevMorningEnabled);
  const eveningTimingChanged =
    Boolean(eveningEnabled) && (prevEveningStart !== eveningStart || prevEveningEnd !== eveningEnd || !prevEveningEnabled);

  const isMorningAppt = (a: typeof existingAppts[number]) =>
    a.sessionName === "morning" ||
    a.timeSlot.includes("10 AM") ||
    a.timeSlot.includes("1:30 PM") ||
    a.timeSlot.includes("1 PM") ||
    a.timeSlot.includes("9 AM") ||
    a.timeSlot.includes("Morning") ||
    a.timeSlot.startsWith("08:") ||
    a.timeSlot.startsWith("09:") ||
    a.timeSlot.startsWith("10:") ||
    a.timeSlot.startsWith("11:") ||
    a.timeSlot.startsWith("12:") ||
    a.timeSlot.startsWith("13:") ||
    a.timeSlot.startsWith("01:") ||
    a.timeSlot.startsWith("1:");

  const affectedAppointments: AffectedAppointmentItem[] = [];
  for (const a of existingAppts) {
    if (a.status === "completed") continue;
    const inMorning = isMorningAppt(a);
    const affected =
      (inMorning && (morningBlocked || morningTimingChanged)) ||
      (!inMorning && (eveningBlocked || eveningTimingChanged));
    if (affected) {
      affectedAppointments.push({
        patientId: a.patientId,
        patientName: a.patientName,
        patientEmail: a.patientEmail,
        appointmentId: a.id,
        appointmentType: "offline",
        date: a.date,
        timeSlot: a.timeSlot,
        sessionName: inMorning ? "Morning" : "Evening",
      });
    }
  }

  const blockedSession =
    morningBlocked && !eveningBlocked
      ? { sessionName: "Morning", blockedTiming: `${prevMorningStart} – ${prevMorningEnd}` }
      : eveningBlocked && !morningBlocked
      ? { sessionName: "Evening", blockedTiming: `${prevEveningStart} – ${prevEveningEnd}` }
      : null;

  const affectedSessions: string[] = [];
  if (morningBlocked || morningTimingChanged) affectedSessions.push("Morning");
  if (eveningBlocked || eveningTimingChanged) affectedSessions.push("Evening");

  setImmediate(() => {
    dispatchScheduleChangeNotifications({
      date,
      previousTiming: `${prevMorningLabel} | ${prevEveningLabel}`,
      newTiming: `${newMorningLabel} | ${newEveningLabel}`,
      affectedSessionsLabel: affectedSessions.join(", ") || undefined,
      blockedSession,
      affectedAppointments,
    }).catch((err) => {
      console.error("[custom-timings] Notification dispatch error:", err?.message || err);
    });
  });

  res.status(existing ? 200 : 201).json({ ...resultRecord, createdAt: resultRecord.createdAt.toISOString() });
});

router.delete("/custom-timings/:id", requireAdmin, async (req, res) => {
  await ensureCustomDayTimingsTable();
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  await db.update(customDayTimingsTable).set({ deleteColumn: 1 }).where(and(eq(customDayTimingsTable.id, id), eq(customDayTimingsTable.deleteColumn, 0)));
  res.status(204).send();
});

// ── BLOCKED DATES ───────────────────────────────────────────
router.get("/blocked-dates", requireAdmin, async (_req, res) => {
  const blocked = await db.select().from(blockedDatesTable).where(eq(blockedDatesTable.deleteColumn, 0)).orderBy(blockedDatesTable.date);
  res.json(blocked.map((b) => ({ ...b, createdAt: b.createdAt.toISOString() })));
});

router.post("/blocked-dates", requireAdmin, async (req, res) => {
  const { date, dates, reason } = req.body || {};
  const targetDates: string[] = Array.isArray(dates)
    ? Array.from(new Set(dates.map((d: any) => String(d || "").trim().slice(0, 10)).filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))))
    : date && /^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())
    ? [String(date).trim().slice(0, 10)]
    : [];

  if (targetDates.length === 0) {
    res.status(400).json({ error: "missing_date", message: "At least one valid date (YYYY-MM-DD) is required." });
    return;
  }

  const savedRecords: any[] = [];
  let hadExisting = false;

  for (const d of targetDates) {
    const [existing] = await db.select().from(blockedDatesTable).where(eq(blockedDatesTable.date, d));
    if (existing) {
      hadExisting = true;
      const [updated] = await db
        .update(blockedDatesTable)
        .set({ reason: reason ?? null, deleteColumn: 0 })
        .where(eq(blockedDatesTable.date, d))
        .returning();
      savedRecords.push(updated);
    } else {
      const [blocked] = await db
        .insert(blockedDatesTable)
        .values({ date: d, reason: reason ?? null, deleteColumn: 0 })
        .returning();
      savedRecords.push(blocked);
    }
  }

  // Collect affected offline & online appointments on all blocked dates (never auto-cancel/reschedule)
  const offlineAppts = await db
    .select({
      id: appointmentsTable.id,
      patientName: appointmentsTable.patientName,
      patientEmail: appointmentsTable.patientEmail,
      patientId: appointmentsTable.patientId,
      date: appointmentsTable.date,
      timeSlot: appointmentsTable.timeSlot,
      sessionName: appointmentsTable.sessionName,
      status: appointmentsTable.status,
    })
    .from(appointmentsTable)
    .where(
      and(
        inArray(appointmentsTable.date, targetDates),
        eq(appointmentsTable.deleteColumn, 0),
        ne(appointmentsTable.status, "cancelled"),
        ne(appointmentsTable.status, "completed")
      )
    );

  const onlineAppts = await db
    .select({
      id: onlineAppointmentsTable.id,
      patientId: onlineAppointmentsTable.patientId,
      sessionName: onlineAppointmentsTable.sessionName,
      slotDate: onlineSlotsTable.date,
      slotStartTime: onlineSlotsTable.startTime,
      slotEndTime: onlineSlotsTable.endTime,
      patientName: patientsTable.name,
      patientEmail: patientsTable.email,
      status: onlineAppointmentsTable.status,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
    .innerJoin(patientsTable, eq(onlineAppointmentsTable.patientId, patientsTable.id))
    .where(
      and(
        inArray(onlineSlotsTable.date, targetDates),
        eq(onlineAppointmentsTable.deleteColumn, 0),
        eq(onlineSlotsTable.deleteColumn, 0),
        ne(onlineAppointmentsTable.status, "cancelled"),
        ne(onlineAppointmentsTable.status, "completed")
      )
    );

  const affectedAppointments: AffectedAppointmentItem[] = [
    ...offlineAppts.map((a) => ({
      patientId: a.patientId,
      patientName: a.patientName,
      patientEmail: a.patientEmail,
      appointmentId: a.id,
      appointmentType: "offline" as const,
      date: a.date,
      timeSlot: a.timeSlot,
      sessionName: a.sessionName,
    })),
    ...onlineAppts.map((a) => ({
      patientId: a.patientId,
      patientName: a.patientName || "Patient",
      patientEmail: a.patientEmail,
      appointmentId: a.id,
      appointmentType: "online" as const,
      date: a.slotDate,
      timeSlot: a.slotStartTime && a.slotEndTime ? `${a.slotStartTime} – ${a.slotEndTime}` : "Online Video Consultation",
      sessionName: a.sessionName,
    })),
  ];

  // Dispatch general notifications+emails to ALL registered patients and personalized ones to affected patients in background
  setImmediate(() => {
    dispatchDateBlockedNotifications({
      dates: targetDates,
      reason: reason ?? undefined,
      affectedAppointments,
    }).catch((err) => {
      console.error("[blocked-dates] Notification dispatch error:", err?.message || err);
    });
  });

  const primary = savedRecords[0];
  res.status(hadExisting && savedRecords.length === 1 ? 200 : 201).json({
    ...primary,
    dates: targetDates,
    blockedRecords: savedRecords.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
    createdAt: primary.createdAt.toISOString(),
    affectedCount: affectedAppointments.length,
    message: `Blocked ${targetDates.length} date(s). General notifications and emails are being sent to all registered patients, and ${affectedAppointments.length} affected appointment(s) will receive personalized reschedule instructions.`,
  });
});

router.delete("/blocked-dates/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  await db.update(blockedDatesTable).set({ deleteColumn: 1 }).where(and(eq(blockedDatesTable.id, id), eq(blockedDatesTable.deleteColumn, 0)));
  res.status(204).send();
});

// ── OPEN MONTHS ─────────────────────────────────────────────
router.get("/months", async (_req, res) => {
  const months = await db.select().from(openMonthsTable).where(eq(openMonthsTable.deleteColumn, 0)).orderBy(openMonthsTable.month);
  res.json(months.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })));
});

router.post("/months", requireAdmin, async (req, res) => {
  const { month, isOpen } = req.body;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    res.status(400).json({ error: "invalid_month", message: "Month must be YYYY-MM format" });
    return;
  }

  const targetIsOpen = typeof isOpen === "boolean" ? isOpen : true;
  const [existing] = await db.select().from(openMonthsTable).where(eq(openMonthsTable.month, month));
  if (existing) {
    const [updated] = await db
      .update(openMonthsTable)
      .set({ isOpen: targetIsOpen, deleteColumn: 0 })
      .where(eq(openMonthsTable.month, month))
      .returning();
    res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
    return;
  }

  const [record] = await db
    .insert(openMonthsTable)
    .values({ month, isOpen: targetIsOpen, deleteColumn: 0 })
    .returning();
  res.status(201).json({ ...record, createdAt: record.createdAt.toISOString() });
});

router.delete("/months/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  await db.update(openMonthsTable).set({ deleteColumn: 1 }).where(and(eq(openMonthsTable.id, id), eq(openMonthsTable.deleteColumn, 0)));
  res.status(204).send();
});

// ── OFFLINE CONSULTATION SCHEDULING CONFIG (TIME_BASED vs TOKEN_BASED) ──
router.get("/offline-config", async (_req, res) => {
  try {
    await ensureCustomDayTimingsTable();
    let [settings] = await db.select().from(siteSettingsTable);
    if (!settings) {
      const [created] = await db.insert(siteSettingsTable).values({}).returning();
      settings = created;
    }

    res.json({
      schedulingType: settings.offlineSchedulingType || "TIME_BASED",
      tokenMorningEnabled: settings.tokenMorningEnabled ?? true,
      tokenMorningStart: settings.tokenMorningStart || "10:00 AM",
      tokenMorningEnd: settings.tokenMorningEnd || "01:30 PM",
      tokenMorningMaxTokens: settings.tokenMorningMaxTokens || 30,
      tokenEveningEnabled: settings.tokenEveningEnabled ?? true,
      tokenEveningStart: settings.tokenEveningStart || "06:00 PM",
      tokenEveningEnd: settings.tokenEveningEnd || "10:00 PM",
      tokenEveningMaxTokens: settings.tokenEveningMaxTokens || 40,
      timeMorningEnabled: settings.timeMorningEnabled ?? true,
      timeMorningStart: settings.timeMorningStart || "10:00 AM",
      timeMorningEnd: settings.timeMorningEnd || "01:30 PM",
      timeEveningEnabled: settings.timeEveningEnabled ?? true,
      timeEveningStart: settings.timeEveningStart || "06:00 PM",
      timeEveningEnd: settings.timeEveningEnd || "10:00 PM",
      timeSlotIntervalMinutes: settings.timeSlotIntervalMinutes || 15,
    });
  } catch (err: any) {
    console.error("GET /offline-config error:", err);
    res.status(500).json({ error: "server_error", message: "Failed to fetch offline configuration." });
  }
});

router.put("/offline-config", requireAdmin, async (req, res) => {
  try {
    await ensureCustomDayTimingsTable();
    const {
      schedulingType,
      tokenMorningEnabled,
      tokenMorningStart,
      tokenMorningEnd,
      tokenMorningMaxTokens,
      tokenEveningEnabled,
      tokenEveningStart,
      tokenEveningEnd,
      tokenEveningMaxTokens,
      timeMorningEnabled,
      timeMorningStart,
      timeMorningEnd,
      timeEveningEnabled,
      timeEveningStart,
      timeEveningEnd,
      timeSlotIntervalMinutes,
    } = req.body;

    let [existing] = await db.select().from(siteSettingsTable);
    if (!existing) {
      const [created] = await db.insert(siteSettingsTable).values({}).returning();
      existing = created;
    }

    const updates: Record<string, any> = {};

    if (schedulingType !== undefined) {
      if (schedulingType !== "TIME_BASED" && schedulingType !== "TOKEN_BASED") {
        res.status(400).json({ error: "invalid_scheduling_type", message: "Scheduling type must be TIME_BASED or TOKEN_BASED" });
        return;
      }
      updates.offlineSchedulingType = schedulingType;
    }

    if (tokenMorningEnabled !== undefined) updates.tokenMorningEnabled = Boolean(tokenMorningEnabled);
    if (tokenMorningStart !== undefined) updates.tokenMorningStart = String(tokenMorningStart).trim();
    if (tokenMorningEnd !== undefined) updates.tokenMorningEnd = String(tokenMorningEnd).trim();
    if (tokenMorningMaxTokens !== undefined) {
      const num = Number(tokenMorningMaxTokens);
      if (!Number.isInteger(num) || num <= 0) {
        res.status(400).json({ error: "invalid_max_tokens", message: "Morning maximum tokens must be a positive integer" });
        return;
      }
      updates.tokenMorningMaxTokens = num;
    }

    if (tokenEveningEnabled !== undefined) updates.tokenEveningEnabled = Boolean(tokenEveningEnabled);
    if (tokenEveningStart !== undefined) updates.tokenEveningStart = String(tokenEveningStart).trim();
    if (tokenEveningEnd !== undefined) updates.tokenEveningEnd = String(tokenEveningEnd).trim();
    if (tokenEveningMaxTokens !== undefined) {
      const num = Number(tokenEveningMaxTokens);
      if (!Number.isInteger(num) || num <= 0) {
        res.status(400).json({ error: "invalid_max_tokens", message: "Evening maximum tokens must be a positive integer" });
        return;
      }
      updates.tokenEveningMaxTokens = num;
    }

    if (timeMorningEnabled !== undefined) updates.timeMorningEnabled = Boolean(timeMorningEnabled);
    if (timeMorningStart !== undefined) updates.timeMorningStart = String(timeMorningStart).trim();
    if (timeMorningEnd !== undefined) updates.timeMorningEnd = String(timeMorningEnd).trim();
    if (timeEveningEnabled !== undefined) updates.timeEveningEnabled = Boolean(timeEveningEnabled);
    if (timeEveningStart !== undefined) updates.timeEveningStart = String(timeEveningStart).trim();
    if (timeEveningEnd !== undefined) updates.timeEveningEnd = String(timeEveningEnd).trim();
    if (timeSlotIntervalMinutes !== undefined) {
      const interval = Number(timeSlotIntervalMinutes);
      if (interval > 0) updates.timeSlotIntervalMinutes = interval;
    }

    const [updated] = await db
      .update(siteSettingsTable)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(siteSettingsTable.id, existing.id))
      .returning();

    res.json({
      schedulingType: updated.offlineSchedulingType || "TIME_BASED",
      tokenMorningEnabled: updated.tokenMorningEnabled ?? true,
      tokenMorningStart: updated.tokenMorningStart || "10:00 AM",
      tokenMorningEnd: updated.tokenMorningEnd || "01:30 PM",
      tokenMorningMaxTokens: updated.tokenMorningMaxTokens || 30,
      tokenEveningEnabled: updated.tokenEveningEnabled ?? true,
      tokenEveningStart: updated.tokenEveningStart || "06:00 PM",
      tokenEveningEnd: updated.tokenEveningEnd || "10:00 PM",
      tokenEveningMaxTokens: updated.tokenEveningMaxTokens || 40,
      timeMorningEnabled: updated.timeMorningEnabled ?? true,
      timeMorningStart: updated.timeMorningStart || "10:00 AM",
      timeMorningEnd: updated.timeMorningEnd || "01:30 PM",
      timeEveningEnabled: updated.timeEveningEnabled ?? true,
      timeEveningStart: updated.timeEveningStart || "06:00 PM",
      timeEveningEnd: updated.timeEveningEnd || "10:00 PM",
      timeSlotIntervalMinutes: updated.timeSlotIntervalMinutes || 15,
    });
  } catch (err: any) {
    console.error("PUT /offline-config error:", err);
    res.status(500).json({ error: "server_error", message: "Failed to update offline configuration." });
  }
});

router.get("/offline-config/active-appointments-check", requireAdmin, async (_req, res) => {
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const futureAppts = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        sql`${appointmentsTable.date} >= ${todayStr}`,
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

  res.json({
    futureAppointmentsCount: futureAppts.length,
    hasFutureAppointments: futureAppts.length > 0,
    timeBasedCount: futureAppts.filter((a) => a.schedulingType === "TIME_BASED" || !a.schedulingType).length,
    tokenBasedCount: futureAppts.filter((a) => a.schedulingType === "TOKEN_BASED").length,
  });
});

// ── ONLINE CONSULTATION SCHEDULING CONFIG (TIME_BASED vs TOKEN_BASED) ──
router.get("/online-config", async (_req, res) => {
  try {
    await ensureCustomDayTimingsTable();
    let [settings] = await db.select().from(siteSettingsTable);
    if (!settings) {
      const [created] = await db.insert(siteSettingsTable).values({}).returning();
      settings = created;
    }

    const effectiveType = settings.onlineSchedulingType || "TIME_BASED";

    res.json({
      schedulingType: effectiveType,
      onlineSchedulingType: effectiveType,
      tokenMorningEnabled: settings.onlineTokenMorningEnabled ?? true,
      onlineTokenMorningEnabled: settings.onlineTokenMorningEnabled ?? true,
      tokenMorningStart: settings.onlineTokenMorningStart || "10:00 AM",
      onlineTokenMorningStart: settings.onlineTokenMorningStart || "10:00 AM",
      tokenMorningEnd: settings.onlineTokenMorningEnd || "01:30 PM",
      onlineTokenMorningEnd: settings.onlineTokenMorningEnd || "01:30 PM",
      tokenMorningMaxTokens: settings.onlineTokenMorningMaxTokens || 30,
      onlineTokenMorningMaxTokens: settings.onlineTokenMorningMaxTokens || 30,
      tokenEveningEnabled: settings.onlineTokenEveningEnabled ?? true,
      onlineTokenEveningEnabled: settings.onlineTokenEveningEnabled ?? true,
      tokenEveningStart: settings.onlineTokenEveningStart || "06:00 PM",
      onlineTokenEveningStart: settings.onlineTokenEveningStart || "06:00 PM",
      tokenEveningEnd: settings.onlineTokenEveningEnd || "10:00 PM",
      onlineTokenEveningEnd: settings.onlineTokenEveningEnd || "10:00 PM",
      tokenEveningMaxTokens: settings.onlineTokenEveningMaxTokens || 40,
      onlineTokenEveningMaxTokens: settings.onlineTokenEveningMaxTokens || 40,
    });
  } catch (err: any) {
    console.error("GET /online-config error:", err);
    res.status(500).json({ error: "server_error", message: "Failed to fetch online configuration." });
  }
});

router.put("/online-config", requireAdmin, async (req, res) => {
  try {
    await ensureCustomDayTimingsTable();
    const schedulingType = req.body.schedulingType !== undefined ? req.body.schedulingType : req.body.onlineSchedulingType;
    const tokenMorningEnabled = req.body.tokenMorningEnabled !== undefined ? req.body.tokenMorningEnabled : req.body.onlineTokenMorningEnabled;
    const tokenMorningStart = req.body.tokenMorningStart !== undefined ? req.body.tokenMorningStart : req.body.onlineTokenMorningStart;
    const tokenMorningEnd = req.body.tokenMorningEnd !== undefined ? req.body.tokenMorningEnd : req.body.onlineTokenMorningEnd;
    const tokenMorningMaxTokens = req.body.tokenMorningMaxTokens !== undefined ? req.body.tokenMorningMaxTokens : req.body.onlineTokenMorningMaxTokens;
    const tokenEveningEnabled = req.body.tokenEveningEnabled !== undefined ? req.body.tokenEveningEnabled : req.body.onlineTokenEveningEnabled;
    const tokenEveningStart = req.body.tokenEveningStart !== undefined ? req.body.tokenEveningStart : req.body.onlineTokenEveningStart;
    const tokenEveningEnd = req.body.tokenEveningEnd !== undefined ? req.body.tokenEveningEnd : req.body.onlineTokenEveningEnd;
    const tokenEveningMaxTokens = req.body.tokenEveningMaxTokens !== undefined ? req.body.tokenEveningMaxTokens : req.body.onlineTokenEveningMaxTokens;

    let [existing] = await db.select().from(siteSettingsTable);
    if (!existing) {
      const [created] = await db.insert(siteSettingsTable).values({}).returning();
      existing = created;
    }

    const updates: Record<string, any> = {};

    if (schedulingType !== undefined) {
      if (schedulingType !== "TIME_BASED" && schedulingType !== "TOKEN_BASED") {
        res.status(400).json({ error: "invalid_scheduling_type", message: "Scheduling type must be TIME_BASED or TOKEN_BASED" });
        return;
      }
      updates.onlineSchedulingType = schedulingType;
    }

    if (tokenMorningEnabled !== undefined) updates.onlineTokenMorningEnabled = Boolean(tokenMorningEnabled);
    if (tokenMorningStart !== undefined) updates.onlineTokenMorningStart = String(tokenMorningStart).trim();
    if (tokenMorningEnd !== undefined) updates.onlineTokenMorningEnd = String(tokenMorningEnd).trim();
    if (tokenMorningMaxTokens !== undefined) {
      const num = Number(tokenMorningMaxTokens);
      if (!Number.isInteger(num) || num <= 0) {
        res.status(400).json({ error: "invalid_max_tokens", message: "Morning maximum tokens must be a positive integer" });
        return;
      }
      updates.onlineTokenMorningMaxTokens = num;
    }

    if (tokenEveningEnabled !== undefined) updates.onlineTokenEveningEnabled = Boolean(tokenEveningEnabled);
    if (tokenEveningStart !== undefined) updates.onlineTokenEveningStart = String(tokenEveningStart).trim();
    if (tokenEveningEnd !== undefined) updates.onlineTokenEveningEnd = String(tokenEveningEnd).trim();
    if (tokenEveningMaxTokens !== undefined) {
      const num = Number(tokenEveningMaxTokens);
      if (!Number.isInteger(num) || num <= 0) {
        res.status(400).json({ error: "invalid_max_tokens", message: "Evening maximum tokens must be a positive integer" });
        return;
      }
      updates.onlineTokenEveningMaxTokens = num;
    }

    const [updated] = await db
      .update(siteSettingsTable)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(siteSettingsTable.id, existing.id))
      .returning();

    const effectiveType = updated.onlineSchedulingType || "TIME_BASED";

    res.json({
      schedulingType: effectiveType,
      onlineSchedulingType: effectiveType,
      tokenMorningEnabled: updated.onlineTokenMorningEnabled ?? true,
      onlineTokenMorningEnabled: updated.onlineTokenMorningEnabled ?? true,
      tokenMorningStart: updated.onlineTokenMorningStart || "10:00 AM",
      onlineTokenMorningStart: updated.onlineTokenMorningStart || "10:00 AM",
      tokenMorningEnd: updated.onlineTokenMorningEnd || "01:30 PM",
      onlineTokenMorningEnd: updated.onlineTokenMorningEnd || "01:30 PM",
      tokenMorningMaxTokens: updated.onlineTokenMorningMaxTokens || 30,
      onlineTokenMorningMaxTokens: updated.onlineTokenMorningMaxTokens || 30,
      tokenEveningEnabled: updated.onlineTokenEveningEnabled ?? true,
      onlineTokenEveningEnabled: updated.onlineTokenEveningEnabled ?? true,
      tokenEveningStart: updated.onlineTokenEveningStart || "06:00 PM",
      onlineTokenEveningStart: updated.onlineTokenEveningStart || "06:00 PM",
      tokenEveningEnd: updated.onlineTokenEveningEnd || "10:00 PM",
      onlineTokenEveningEnd: updated.onlineTokenEveningEnd || "10:00 PM",
      tokenEveningMaxTokens: updated.onlineTokenEveningMaxTokens || 40,
      onlineTokenEveningMaxTokens: updated.onlineTokenEveningMaxTokens || 40,
    });
  } catch (err: any) {
    console.error("PUT /online-config error:", err);
    res.status(500).json({ error: "server_error", message: "Failed to update online configuration." });
  }
});

router.get("/online-config/active-appointments-check", requireAdmin, async (_req, res) => {
  try {
    const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    
    // Find all active non-cancelled online appointments with session/slot dates today or in the future
    const futureAppts = await db
      .select({
        id: onlineAppointmentsTable.id,
        schedulingType: onlineAppointmentsTable.schedulingType,
        status: onlineAppointmentsTable.status,
        slotDate: onlineSlotsTable.date,
      })
      .from(onlineAppointmentsTable)
      .leftJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
      .where(
        and(
          sql`COALESCE(${onlineSlotsTable.date}, CURRENT_DATE) >= ${todayStr}::date`,
          ne(onlineAppointmentsTable.status, "cancelled"),
          eq(onlineAppointmentsTable.deleteColumn, 0)
        )
      );

    res.json({
      futureAppointmentsCount: futureAppts.length,
      futureCount: futureAppts.length,
      hasFutureAppointments: futureAppts.length > 0,
      timeBasedCount: futureAppts.filter((a) => a.schedulingType === "TIME_BASED" || !a.schedulingType).length,
      tokenBasedCount: futureAppts.filter((a) => a.schedulingType === "TOKEN_BASED").length,
    });
  } catch (err: any) {
    console.error("GET /online-config/active-appointments-check error:", err);
    res.status(500).json({ error: "server_error", message: err.message || "Failed to check active online appointments" });
  }
});

export default router;
