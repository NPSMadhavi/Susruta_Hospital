import { Router } from "express";
import { db, siteSettingsTable, onlineSlotSessionsTable, onlineSlotsTable, onlineAppointmentsTable, appointmentsTable } from "@workspace/db";
import { eq, desc, asc, and, or, gte, gt, inArray, ne } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";
import { sendSlotAvailabilityUpdateBroadcastEmail } from "../lib/email";
import { z } from "zod/v4";

const router = Router();

// ── Helpers ───────────────────────────────────────────────────
function generateSlots(
  startTime: string,
  endTime: string,
  intervalMinutes: number,
  startSlotIndex: number = 0
): Array<{ startTime: string; endTime: string }> {
  const slots: Array<{ startTime: string; endTime: string }> = [];
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  const startMins = sh * 60 + sm;
  const endMins = eh * 60 + em;
  let i = 0;
  while (startMins + (i + 1) * intervalMinutes <= endMins) {
    const globalSlotIndex = startSlotIndex + i;
    const slotStartMins = globalSlotIndex === 0 ? startMins : startMins + i * intervalMinutes + 1;
    const slotEndMins = startMins + (i + 1) * intervalMinutes;
    const s = `${String(Math.floor(slotStartMins / 60)).padStart(2, "0")}:${String(slotStartMins % 60).padStart(2, "0")}`;
    const e = `${String(Math.floor(slotEndMins / 60)).padStart(2, "0")}:${String(slotEndMins % 60).padStart(2, "0")}`;
    slots.push({ startTime: s, endTime: e });
    i++;
  }
  return slots;
}

function timeToMinutes(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function parseSessionId(value: string | string[]): number {
  return parseInt(Array.isArray(value) ? value[0] : value, 10);
}

function normalizeTimeTo24H(t: string): string {
  if (!t) return "10:00";
  const trimmed = t.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!match) return trimmed;
  let h = parseInt(match[1], 10);
  const m = match[2];
  const ampm = match[3]?.toUpperCase();
  if (ampm) {
    if (ampm === "PM" && h < 12) h += 12;
    if (!ampm || ampm === "AM") {
      if (h === 12) h = 0;
    }
  }
  return `${String(h).padStart(2, "0")}:${m}`;
}

const TimeString = z.string()
  .transform(t => normalizeTimeTo24H(t))
  .refine((value) => {
    const [hours, minutes] = value.split(":").map(Number);
    return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
  }, "Time must be a valid clock time");

function normalizeTimeTo12H(t: string): string {
  if (!t) return "";
  const trimmed = t.trim();
  if (trimmed.toUpperCase().includes("AM") || trimmed.toUpperCase().includes("PM")) return trimmed;
  const [hStr, mStr] = trimmed.split(":");
  let h = parseInt(hStr, 10);
  const m = parseInt(mStr || "0", 10);
  if (isNaN(h)) return t;
  const ampm = h >= 12 ? "PM" : "AM";
  if (h > 12) h -= 12;
  if (h === 0) h = 12;
  return `${h}:${String(m).padStart(2, "0")} ${ampm}`;
}

function normalizeDateStr(d: string): string {
  if (!d) return "";
  const trimmed = d.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (match) {
    const [_, m, day, y] = match;
    return `${y}-${m.padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  return trimmed;
}

// ── Admin: POST /api/online-slots/sessions ────────────────────
const SessionConfigInput = z.object({
  enabled: z.boolean().optional().default(true),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  maxTokens: z.coerce.number().int().positive().optional(),
});

const TokenSessionInput = z.object({
  sessionName: z.enum(["morning", "evening"]).optional(),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  maxTokens: z.coerce.number().int().positive().optional(),
  enabled: z.boolean().optional().default(true),
});

const CreateSessionBody = z.object({
  date: z.string().transform(normalizeDateStr).refine(d => /^\d{4}-\d{2}-\d{2}$/.test(d), { message: "Date must be YYYY-MM-DD" }),
  schedulingType: z.enum(["TIME_BASED", "TOKEN_BASED"]).default("TIME_BASED"),
  // Common / Direct fields for both TIME_BASED and single TOKEN_BASED session creation:
  startTime: TimeString.optional(),
  endTime: TimeString.optional(),
  intervalMinutes: z.coerce.number().optional(), // For TIME_BASED
  maxTokens: z.coerce.number().int().positive().optional(), // For TOKEN_BASED
  // Backward compatibility fields:
  sessionName: z.string().optional(),
  sessions: z.array(TokenSessionInput).optional(),
  morning: SessionConfigInput.optional(),
  evening: SessionConfigInput.optional(),
});

const ExtendSessionBody = z.object({
  endTime: TimeString,
});

router.post("/sessions", requireAdmin, async (req, res): Promise<void> => {
  const parsed = CreateSessionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "validation_error", issues: parsed.error.issues }); return; }

  const { date, schedulingType } = parsed.data;

  // ── TOKEN-BASED SESSION CREATION ────────────────────────────
  if (schedulingType === "TOKEN_BASED") {
    // 1. Check if direct startTime, endTime, and maxTokens are provided
    if (parsed.data.startTime && parsed.data.endTime) {
      const normStart = normalizeTimeTo24H(parsed.data.startTime);
      const normEnd = normalizeTimeTo24H(parsed.data.endTime);
      const maxTokens = parsed.data.maxTokens || 30;

      if (timeToMinutes(normStart) >= timeToMinutes(normEnd)) {
        res.status(400).json({
          error: "invalid_range",
          message: "Session end time must be later than start time.",
        });
        return;
      }

      // Check for overlapping active sessions on this date
      const existingSessions = await db
        .select()
        .from(onlineSlotSessionsTable)
        .where(
          and(
            eq(onlineSlotSessionsTable.date, date),
            eq(onlineSlotSessionsTable.deleteColumn, 0)
          )
        );

      const overlap = existingSessions.find((s) =>
        timeToMinutes(normStart) < timeToMinutes(s.endTime) &&
        timeToMinutes(normEnd) > timeToMinutes(s.startTime)
      );

      if (overlap) {
        res.status(409).json({
          error: "overlap",
          message: `This time overlaps the existing ${overlap.startTime}–${overlap.endTime} session. Choose a different time range.`,
        });
        return;
      }

      // Insert new token session (sessionName is null - no morning/evening)
      const [newSession] = await db
        .insert(onlineSlotSessionsTable)
        .values({
          date,
          startTime: normStart,
          endTime: normEnd,
          intervalMinutes: 0,
          maxBookings: maxTokens,
          schedulingType: "TOKEN_BASED",
          sessionName: null,
          maxTokens: maxTokens,
          deleteColumn: 0,
        })
        .returning();

      // Insert 1 representative slot in onlineSlotsTable
      const [newSlot] = await db
        .insert(onlineSlotsTable)
        .values({
          sessionId: newSession.id,
          date,
          startTime: normStart,
          endTime: normEnd,
          isBooked: false,
          deleteColumn: 0,
        })
        .returning();

      sendSlotAvailabilityUpdateBroadcastEmail({
        date,
        type: "online",
        startTime: normStart,
        endTime: normEnd,
        intervalMinutes: 0,
      }).catch(() => {});

      res.status(201).json({
        schedulingType: "TOKEN_BASED",
        date,
        session: newSession,
        sessions: [newSession],
        slot: newSlot,
        slots: [newSlot],
      });
      return;
    }

    // 2. Legacy / Batch fallback (if sessions array or morning/evening passed)
    let rawSessions: Array<{
      sessionName?: string | null;
      startTime: string;
      endTime: string;
      maxTokens: number;
      enabled: boolean;
    }> = parsed.data.sessions ? parsed.data.sessions.map(s => ({
      sessionName: s.sessionName ?? null,
      startTime: s.startTime || "10:00",
      endTime: s.endTime || "13:30",
      maxTokens: s.maxTokens || 30,
      enabled: s.enabled !== false,
    })) : [];

    if (rawSessions.length === 0) {
      if (parsed.data.morning && parsed.data.morning.enabled !== false) {
        rawSessions.push({
          sessionName: "morning",
          startTime: parsed.data.morning.startTime || "10:00",
          endTime: parsed.data.morning.endTime || "13:30",
          maxTokens: parsed.data.morning.maxTokens || 30,
          enabled: true,
        });
      }
      if (parsed.data.evening && parsed.data.evening.enabled !== false) {
        rawSessions.push({
          sessionName: "evening",
          startTime: parsed.data.evening.startTime || "18:00",
          endTime: parsed.data.evening.endTime || "22:00",
          maxTokens: parsed.data.evening.maxTokens || 40,
          enabled: true,
        });
      }
    }

    rawSessions = rawSessions.filter(s => s.enabled);

    if (rawSessions.length === 0) {
      res.status(400).json({ error: "no_sessions", message: "Please specify session start time, end time, and maximum tokens." });
      return;
    }

    const createdSessions: any[] = [];

    for (const sess of rawSessions) {
      if (!sess.enabled) continue;

      const normStart = normalizeTimeTo24H(sess.startTime);
      const normEnd = normalizeTimeTo24H(sess.endTime);

      if (timeToMinutes(normStart) >= timeToMinutes(normEnd)) {
        res.status(400).json({
          error: "invalid_range",
          message: `Session end time must be later than start time.`,
        });
        return;
      }

      // Check if session already exists for this date and sessionName
      const existing = sess.sessionName ? await db
        .select()
        .from(onlineSlotSessionsTable)
        .where(
          and(
            eq(onlineSlotSessionsTable.date, date),
            eq(onlineSlotSessionsTable.sessionName, sess.sessionName),
            eq(onlineSlotSessionsTable.deleteColumn, 0)
          )
        ).then(r => r[0]) : null;

      if (existing) {
        // Validate capacity against booked appointments
        const booked = await db
          .select({ id: onlineAppointmentsTable.id })
          .from(onlineAppointmentsTable)
          .innerJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
          .where(
            and(
              eq(onlineSlotsTable.sessionId, existing.id),
              ne(onlineAppointmentsTable.status, "cancelled"),
              eq(onlineAppointmentsTable.deleteColumn, 0)
            )
          );

        if (sess.maxTokens < booked.length) {
          res.status(400).json({
            error: "capacity_too_low",
            message: `Cannot reduce session tokens to ${sess.maxTokens} because ${booked.length} appointments are already booked.`,
          });
          return;
        }

        const [updated] = await db
          .update(onlineSlotSessionsTable)
          .set({
            startTime: normStart,
            endTime: normEnd,
            maxTokens: sess.maxTokens,
            maxBookings: sess.maxTokens,
          })
          .where(eq(onlineSlotSessionsTable.id, existing.id))
          .returning();

        // Update representative slot if exists
        await db
          .update(onlineSlotsTable)
          .set({ startTime: normStart, endTime: normEnd })
          .where(and(eq(onlineSlotsTable.sessionId, existing.id), eq(onlineSlotsTable.deleteColumn, 0)));

        createdSessions.push(updated);
      } else {
        const [inserted] = await db
          .insert(onlineSlotSessionsTable)
          .values({
            date,
            startTime: normStart,
            endTime: normEnd,
            intervalMinutes: 0,
            maxBookings: sess.maxTokens,
            schedulingType: "TOKEN_BASED",
            sessionName: sess.sessionName ?? null,
            maxTokens: sess.maxTokens,
            deleteColumn: 0,
          })
          .returning();

        // Insert 1 representative slot in onlineSlotsTable
        await db.insert(onlineSlotsTable).values({
          sessionId: inserted.id,
          date,
          startTime: normStart,
          endTime: normEnd,
          isBooked: false,
          deleteColumn: 0,
        });

        createdSessions.push(inserted);
      }
    }

    sendSlotAvailabilityUpdateBroadcastEmail({
      date,
      type: "online",
      startTime: createdSessions[0]?.startTime || "10:00",
      endTime: createdSessions[createdSessions.length - 1]?.endTime || "22:00",
      intervalMinutes: 0,
    }).catch(() => {});

    res.status(201).json({
      schedulingType: "TOKEN_BASED",
      date,
      sessions: createdSessions,
    });
    return;
  }

  // ── TIME-BASED SESSION CREATION (Existing) ───────────────────
  const startTime = parsed.data.startTime;
  const endTime = parsed.data.endTime;
  const intervalMinutes = parsed.data.intervalMinutes;

  if (!startTime || !endTime || !intervalMinutes) {
    res.status(400).json({ error: "missing_fields", message: "startTime, endTime, and intervalMinutes (15 or 30) are required for Time-Based sessions." });
    return;
  }

  if (timeToMinutes(startTime) >= timeToMinutes(endTime)) {
    res.status(400).json({ error: "invalid_range", message: "Session end time must be later than the start time." });
    return;
  }

  // Multiple sessions may share a date, but their time ranges must not overlap.
  const existing = await db.select().from(onlineSlotSessionsTable).where(and(eq(onlineSlotSessionsTable.date, date), eq(onlineSlotSessionsTable.deleteColumn, 0)));
  const overlaps = existing.find((session) =>
    timeToMinutes(startTime) < timeToMinutes(session.endTime) &&
    timeToMinutes(endTime) > timeToMinutes(session.startTime)
  );
  if (overlaps) {
    res.status(409).json({
      error: "overlap",
      message: `This time overlaps the existing ${overlaps.startTime}–${overlaps.endTime} session. Choose a different time range.`,
    });
    return;
  }

  const slots = generateSlots(startTime, endTime, intervalMinutes);
  if (slots.length === 0) {
    res.status(400).json({ error: "no_slots", message: "The selected time range and interval produce no slots." });
    return;
  }

  const [session] = await db
    .insert(onlineSlotSessionsTable)
    .values({
      date,
      startTime,
      endTime,
      intervalMinutes,
      maxBookings: slots.length,
      schedulingType: "TIME_BASED",
      deleteColumn: 0,
    })
    .returning();

  // Insert all individual slots
  await db.insert(onlineSlotsTable).values(
    slots.map((s) => ({ sessionId: session.id, date, startTime: s.startTime, endTime: s.endTime, deleteColumn: 0 }))
  );

  const createdSlots = await db.select().from(onlineSlotsTable).where(and(eq(onlineSlotsTable.sessionId, session.id), eq(onlineSlotsTable.deleteColumn, 0)));

  // Notify registered patients via email about updated online slots
  sendSlotAvailabilityUpdateBroadcastEmail({
    date,
    type: "online",
    startTime,
    endTime,
    intervalMinutes,
  }).catch(() => {});

  res.status(201).json({ session, slots: createdSlots });
});

// ── Admin: PATCH /api/online-slots/sessions/:id ────────────────
// Extends a session by appending slots after its current end time.
// Existing slots, including booked ones, are never changed.
router.patch("/sessions/:id", requireAdmin, async (req, res): Promise<void> => {
  const id = parseSessionId(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const parsed = ExtendSessionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "validation_error", issues: parsed.error.issues }); return; }

  const [session] = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(eq(onlineSlotSessionsTable.id, id));

  if (!session) {
    res.status(404).json({ error: "not_found", message: "Slot session not found." });
    return;
  }

  const { endTime } = parsed.data;
  if (timeToMinutes(endTime) <= timeToMinutes(session.endTime)) {
    res.status(400).json({
      error: "invalid_extension",
      message: `The new end time must be later than the current end time (${session.endTime}).`,
    });
    return;
  }

  const otherSessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(eq(onlineSlotSessionsTable.date, session.date));
  const conflictingSession = otherSessions.find((other) =>
    other.id !== session.id &&
    timeToMinutes(session.startTime) < timeToMinutes(other.endTime) &&
    timeToMinutes(endTime) > timeToMinutes(other.startTime)
  );
  if (conflictingSession) {
    res.status(409).json({
      error: "overlap",
      message: `The extension overlaps the existing ${conflictingSession.startTime}–${conflictingSession.endTime} session.`,
    });
    return;
  }

  const existingSlots = await db
    .select()
    .from(onlineSlotsTable)
    .where(eq(onlineSlotsTable.sessionId, session.id));

  const newSlots = generateSlots(session.endTime, endTime, session.intervalMinutes, existingSlots.length);
  if (newSlots.length === 0) {
    res.status(400).json({
      error: "no_slots",
      message: `The extension must be at least ${session.intervalMinutes} minutes long.`,
    });
    return;
  }

  await db.insert(onlineSlotsTable).values(
    newSlots.map((slot) => ({
      sessionId: session.id,
      date: session.date,
      startTime: slot.startTime,
      endTime: slot.endTime,
      deleteColumn: 0,
    }))
  );

  const [updatedSession] = await db
    .update(onlineSlotSessionsTable)
    .set({
      endTime,
      maxBookings: existingSlots.length + newSlots.length,
    })
    .where(and(eq(onlineSlotSessionsTable.id, session.id), eq(onlineSlotSessionsTable.deleteColumn, 0)))
    .returning();

  const updatedSlots = await db
    .select()
    .from(onlineSlotsTable)
    .where(and(eq(onlineSlotsTable.sessionId, session.id), eq(onlineSlotsTable.deleteColumn, 0)));

  res.json({ session: updatedSession, slots: updatedSlots, addedSlots: newSlots.length });
});

// ── Admin: GET /api/online-slots/sessions ────────────────────
router.get("/sessions", requireAdmin, async (_req, res): Promise<void> => {
  const sessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(eq(onlineSlotSessionsTable.deleteColumn, 0))
    .orderBy(desc(onlineSlotSessionsTable.date), asc(onlineSlotSessionsTable.startTime));

  const allSlots = await db
    .select()
    .from(onlineSlotsTable)
    .where(eq(onlineSlotsTable.deleteColumn, 0))
    .orderBy(asc(onlineSlotsTable.startTime), asc(onlineSlotsTable.id));
  const allAppts = await db
    .select()
    .from(onlineAppointmentsTable)
    .where(eq(onlineAppointmentsTable.deleteColumn, 0));

  const slotsBySession = allSlots.reduce<Record<number, typeof allSlots>>((acc, s) => {
    (acc[s.sessionId] ||= []).push(s);
    return acc;
  }, {});

  const slotDateById = allSlots.reduce<Record<number, string>>((acc, s) => {
    acc[s.id] = s.date;
    return acc;
  }, {});

  const apptsBySlot = allAppts.reduce<Record<number, typeof allAppts>>((acc, a) => {
    if (a.slotId) (acc[a.slotId] ||= []).push(a);
    return acc;
  }, {});

  res.json(sessions.map((sess) => {
    const slots = slotsBySession[sess.id] ?? [];
    const isTokenBased = sess.schedulingType === "TOKEN_BASED";
    const slotIds = slots.map(s => s.id);

    // Count appointments booked for this session (must belong to this session's slots and date)
    const sessionAppts = allAppts.filter(a =>
      a.status !== "cancelled" && (
        (a.slotId && slotIds.includes(a.slotId)) ||
        (isTokenBased && sess.sessionName != null && a.sessionName === sess.sessionName && a.schedulingType === "TOKEN_BASED" && a.slotId && slotDateById[a.slotId] === sess.date)
      )
    );
    const bookedCount = sessionAppts.length;
    const maxCapacity = sess.maxTokens || sess.maxBookings || 0;
    const availableCount = Math.max(0, maxCapacity - bookedCount);

    return {
      ...sess,
      schedulingType: sess.schedulingType || "TIME_BASED",
      sessionName: sess.sessionName || null,
      maxTokens: maxCapacity,
      bookedCount,
      availableCount,
      slots: slots.map((sl) => ({
        ...sl,
        bookingCount: (apptsBySlot[sl.id] ?? []).filter((a) => a.status !== "cancelled").length,
      })),
    };
  }));
});

// ── Public / Admin: GET /api/online-slots/slots-status?date=YYYY-MM-DD ────
router.get("/slots-status", async (req, res): Promise<void> => {
  const date = (req.query.date as string)?.trim();
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: "invalid_date", message: "A valid date (YYYY-MM-DD) is required." });
    return;
  }

  let [settings] = await db.select().from(siteSettingsTable);
  const schedulingType = settings?.onlineSchedulingType || "TIME_BASED";

  if (settings && settings.appointmentBookingEnabled === false) {
    res.json({
      schedulingType,
      date,
      morning: { isAvailable: false, total: 0, booked: 0, remaining: 0, label: "Closed" },
      evening: { isAvailable: false, total: 0, booked: 0, remaining: 0, label: "Closed" },
    });
    return;
  }

  const now = new Date();
  const dateStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;

  const sessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(and(eq(onlineSlotSessionsTable.date, date), eq(onlineSlotSessionsTable.deleteColumn, 0)));

  const dateSchedulingType = sessions[0]?.schedulingType || settings?.onlineSchedulingType || "TIME_BASED";

  const morningSession = sessions.find(s => s.sessionName === "morning" || timeToMinutes(s.startTime) < 12 * 60);
  const eveningSession = sessions.find(s => s.sessionName === "evening" || timeToMinutes(s.startTime) >= 12 * 60);

  const allApptsForDate = await db
    .select({
      id: onlineAppointmentsTable.id,
      status: onlineAppointmentsTable.status,
      sessionName: onlineAppointmentsTable.sessionName,
      tokenNumber: onlineAppointmentsTable.tokenNumber,
      slotId: onlineAppointmentsTable.slotId,
      startTime: onlineSlotsTable.startTime,
    })
    .from(onlineAppointmentsTable)
    .leftJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
    .where(
      and(
        eq(onlineAppointmentsTable.deleteColumn, 0),
        eq(onlineSlotsTable.date, date)
      )
    );

  const activeAppts = allApptsForDate.filter(a => a.status !== "cancelled");

  // Fetch slots for this date to link each session to its representative slot
  const allSlotsForDate = await db
    .select()
    .from(onlineSlotsTable)
    .where(and(eq(onlineSlotsTable.date, date), eq(onlineSlotsTable.deleteColumn, 0)));

  const slotsBySession = allSlotsForDate.reduce<Record<number, typeof allSlotsForDate[0]>>((acc, s) => {
    if (!acc[s.sessionId]) acc[s.sessionId] = s;
    return acc;
  }, {});

  const tokenSessions = sessions.filter(s => s.schedulingType === "TOKEN_BASED" || s.intervalMinutes === 0);
  const targetSessions = (dateSchedulingType === "TOKEN_BASED" && tokenSessions.length > 0)
    ? tokenSessions
    : sessions;

  const dynamicSessions = targetSessions
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
    .map(s => {
      const repSlot = slotsBySession[s.id];
      const sessionSlotIds = allSlotsForDate.filter(sl => sl.sessionId === s.id).map(sl => sl.id);
      const sessionAppts = allApptsForDate.filter(a =>
        a.slotId && sessionSlotIds.includes(a.slotId)
      );
      const booked = sessionAppts.filter(a => a.status !== "cancelled").length;
      const total = s.maxTokens || s.maxBookings || 30;
      const remaining = Math.max(0, total - booked);
      const isPast = date < dateStr || (date === dateStr && timeToMinutes(s.endTime) <= currentMinutes);

      let maxTok = 0;
      for (const a of sessionAppts) {
        if (typeof a.tokenNumber === "number" && a.tokenNumber > maxTok) maxTok = a.tokenNumber;
      }

      return {
        id: s.id,
        slotId: repSlot?.id ?? null,
        startTime: s.startTime,
        endTime: s.endTime,
        label: `${normalizeTimeTo12H(s.startTime)} \u2013 ${normalizeTimeTo12H(s.endTime)}`,
        total,
        maxTokens: total,
        booked,
        remaining,
        isAvailable: !isPast && remaining > 0,
        isExceeded: isPast,
        nextToken: maxTok + 1,
        nextAvailableToken: maxTok + 1,
      };
    });

  // Morning calculations
  const morningStart = morningSession ? morningSession.startTime : normalizeTimeTo24H(settings?.onlineTokenMorningStart || "10:00 AM");
  const morningEnd = morningSession ? morningSession.endTime : normalizeTimeTo24H(settings?.onlineTokenMorningEnd || "01:30 PM");
  const morningStartMins = timeToMinutes(morningStart);
  const morningEndMins = timeToMinutes(morningEnd);
  const isPastMorning = date < dateStr || (date === dateStr && morningEndMins <= currentMinutes);
  const morningTotal = morningSession?.maxTokens || morningSession?.maxBookings || settings?.onlineTokenMorningMaxTokens || 30;
  const morningBooked = activeAppts.filter(a =>
    a.sessionName === "morning" ||
    (a.startTime && timeToMinutes(a.startTime) < 12 * 60)
  ).length;
  const morningRemaining = Math.max(0, morningTotal - morningBooked);
  const morningEnabled = settings?.onlineTokenMorningEnabled ?? true;
  const morningAvailable = morningEnabled && !isPastMorning && morningRemaining > 0 && Boolean(morningSession || schedulingType === "TOKEN_BASED");

  // Evening calculations
  const eveningStart = eveningSession ? eveningSession.startTime : normalizeTimeTo24H(settings?.onlineTokenEveningStart || "06:00 PM");
  const eveningEnd = eveningSession ? eveningSession.endTime : normalizeTimeTo24H(settings?.onlineTokenEveningEnd || "10:00 PM");
  const eveningStartMins = timeToMinutes(eveningStart);
  const eveningEndMins = timeToMinutes(eveningEnd);
  const isPastEvening = date < dateStr || (date === dateStr && eveningEndMins <= currentMinutes);
  const eveningTotal = eveningSession?.maxTokens || eveningSession?.maxBookings || settings?.onlineTokenEveningMaxTokens || 40;
  const eveningBooked = activeAppts.filter(a =>
    a.sessionName === "evening" ||
    (a.startTime && timeToMinutes(a.startTime) >= 12 * 60)
  ).length;
  const eveningRemaining = Math.max(0, eveningTotal - eveningBooked);
  const eveningEnabled = settings?.onlineTokenEveningEnabled ?? true;
  const eveningAvailable = eveningEnabled && !isPastEvening && eveningRemaining > 0 && Boolean(eveningSession || schedulingType === "TOKEN_BASED");

  let maxMorningToken = 0;
  let maxEveningToken = 0;
  for (const a of allApptsForDate) {
    if (typeof a.tokenNumber === "number") {
      if (a.sessionName === "morning" && a.tokenNumber > maxMorningToken) maxMorningToken = a.tokenNumber;
      if (a.sessionName === "evening" && a.tokenNumber > maxEveningToken) maxEveningToken = a.tokenNumber;
    }
  }

  res.json({
    schedulingType: dateSchedulingType,
    date,
    sessions: dynamicSessions,
    morning: {
      sessionName: "morning",
      label: `${normalizeTimeTo12H(morningStart)} \u2013 ${normalizeTimeTo12H(morningEnd)}`,
      startTime: morningStart,
      endTime: morningEnd,
      total: morningTotal,
      booked: morningBooked,
      remaining: morningRemaining,
      isAvailable: morningAvailable,
      isExceeded: isPastMorning,
      nextAvailableToken: maxMorningToken + 1,
    },
    evening: {
      sessionName: "evening",
      label: `${normalizeTimeTo12H(eveningStart)} \u2013 ${normalizeTimeTo12H(eveningEnd)}`,
      startTime: eveningStart,
      endTime: eveningEnd,
      total: eveningTotal,
      booked: eveningBooked,
      remaining: eveningRemaining,
      isAvailable: eveningAvailable,
      isExceeded: isPastEvening,
      nextAvailableToken: maxEveningToken + 1,
    },
  });
});

// ── Admin: DELETE /api/online-slots/sessions/:id ──────────────
// Soft deletes a session and all its slots and associated appointments.
router.delete("/sessions/:id", requireAdmin, async (req, res): Promise<void> => {
  const id = parseSessionId(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  try {
    // 1. Find all slots belonging to this session
    const slots = await db
      .select({ id: onlineSlotsTable.id })
      .from(onlineSlotsTable)
      .where(and(eq(onlineSlotsTable.sessionId, id), eq(onlineSlotsTable.deleteColumn, 0)));

    if (slots.length > 0) {
      const slotIds = slots.map(s => s.id);
      // Soft-delete all appointment records for these slots
      await db.update(onlineAppointmentsTable).set({ deleteColumn: 1 }).where(and(inArray(onlineAppointmentsTable.slotId, slotIds), eq(onlineAppointmentsTable.deleteColumn, 0)));
      // Soft-delete all slots for this session
      await db.update(onlineSlotsTable).set({ deleteColumn: 1 }).where(and(inArray(onlineSlotsTable.id, slotIds), eq(onlineSlotsTable.deleteColumn, 0)));
    }

    // Soft-delete the session
    await db.update(onlineSlotSessionsTable).set({ deleteColumn: 1 }).where(and(eq(onlineSlotSessionsTable.id, id), eq(onlineSlotSessionsTable.deleteColumn, 0)));
    res.status(204).send();
  } catch (err: any) {
    console.error("[DELETE session] error:", err?.message ?? err);
    res.status(500).json({ error: "delete_failed", message: err?.message ?? "Unknown error" });
  }
});

// ── Public: GET /api/online-slots/token-dates ─────────────────
// Returns available future dates that have active TOKEN_BASED online sessions
router.get("/token-dates", async (_req, res): Promise<void> => {
  const [settings] = await db.select().from(siteSettingsTable);
  if (settings && settings.appointmentBookingEnabled === false) {
    res.json([]);
    return;
  }

  const now = new Date();
  const dateStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

  const sessions = await db
    .select({ date: onlineSlotSessionsTable.date })
    .from(onlineSlotSessionsTable)
    .where(and(
      gte(onlineSlotSessionsTable.date, dateStr),
      eq(onlineSlotSessionsTable.deleteColumn, 0),
      eq(onlineSlotSessionsTable.schedulingType, "TOKEN_BASED")
    ))
    .orderBy(asc(onlineSlotSessionsTable.date));

  const uniqueDates = Array.from(new Set(sessions.map(s => s.date))).sort();
  res.json(uniqueDates);
});

// ── Public: GET /api/online-slots/available ───────────────────
// Returns slots for today and future dates (including booked ones so UI can render them disabled)
// ONLY includes TIME_BASED sessions with actual time slots (intervalMinutes > 0)
router.get("/available", async (_req, res) => {
  const [settings] = await db.select().from(siteSettingsTable);
  if (settings && settings.appointmentBookingEnabled === false) {
    res.json([]);
    return;
  }

  const now = new Date();
  const dateStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;

  const activeSessions = await db
    .select()
    .from(onlineSlotSessionsTable)
    .where(and(
      gte(onlineSlotSessionsTable.date, dateStr),
      eq(onlineSlotSessionsTable.deleteColumn, 0),
      eq(onlineSlotSessionsTable.schedulingType, "TIME_BASED"),
      gt(onlineSlotSessionsTable.intervalMinutes, 0)
    ))
    .orderBy(asc(onlineSlotSessionsTable.date), asc(onlineSlotSessionsTable.startTime));

  const byDate: Record<string, any[]> = {};
  for (const s of activeSessions) {
    byDate[s.date] ||= [];
  }

  const slots = await db
    .select({
      slot: onlineSlotsTable,
      session: onlineSlotSessionsTable,
    })
    .from(onlineSlotsTable)
    .innerJoin(onlineSlotSessionsTable, eq(onlineSlotsTable.sessionId, onlineSlotSessionsTable.id))
    .where(and(
      gte(onlineSlotsTable.date, dateStr),
      eq(onlineSlotsTable.deleteColumn, 0),
      eq(onlineSlotSessionsTable.deleteColumn, 0),
      eq(onlineSlotSessionsTable.schedulingType, "TIME_BASED"),
      gt(onlineSlotSessionsTable.intervalMinutes, 0)
    ))
    .orderBy(asc(onlineSlotsTable.startTime), asc(onlineSlotsTable.id));

  const offlineAppts = await db
    .select()
    .from(appointmentsTable)
    .where(and(gte(appointmentsTable.date, dateStr), ne(appointmentsTable.status, "cancelled"), eq(appointmentsTable.deleteColumn, 0)));

  function to12Hour(t: string): string {
    const [h, m] = t.split(":").map(Number);
    if (isNaN(h) || isNaN(m)) return t;
    const ampm = h >= 12 ? "PM" : "AM";
    return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
  }

  // Group by date
  for (const r of slots) {
    const d = r.slot.date as string;
    if (!(d in byDate)) continue;

    const sessionStartMinutes = timeToMinutes(r.session.startTime);
    const slotStartMinutes = timeToMinutes(r.slot.startTime);
    const slotNumber = Math.max(1, Math.round((slotStartMinutes - sessionStartMinutes) / r.session.intervalMinutes) + 1);

    const isExceeded = d < dateStr || (d === dateStr && slotStartMinutes <= currentMinutes);

    const time12 = to12Hour(r.slot.startTime);
    const isOfflineBooked = offlineAppts.some((a) =>
      a.date === d && (
        a.timeSlot.includes(r.slot.startTime) ||
        a.timeSlot.includes(time12)
      )
    );

    byDate[d].push({
      id: r.slot.id,
      date: r.slot.date,
      startTime: r.slot.startTime,
      endTime: r.slot.endTime,
      intervalMinutes: r.session.intervalMinutes,
      slotNumber,
      isBooked: Boolean(r.slot.isBooked || isOfflineBooked),
      isExceeded,
    });
  }

  res.json(
    Object.entries(byDate)
      .filter(([_, slots]) => slots.length > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, slots]) => ({ date, slots }))
  );
});

export default router;
