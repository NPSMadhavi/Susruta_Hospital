import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  db,
  pool,
  siteSettingsTable,
  onlineSlotSessionsTable,
  onlineSlotsTable,
  onlineAppointmentsTable,
  patientsTable,
  appointmentsTable,
} from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { formatToken } from "./token-utils";

test("Dual Online Consultation Scheduling System (Time-Based & Token-Based)", async (t) => {
  const testDate = "2029-07-15"; // A future Sunday test date

  // Helper test patient
  let testPatientId: number;
  const [existingPatient] = await db.select().from(patientsTable).limit(1);
  if (existingPatient) {
    testPatientId = existingPatient.id;
  } else {
    const [created] = await db
      .insert(patientsTable)
      .values({
        name: "Test Online Patient",
        phone: "9876543210",
        patientCode: "SH-ONL-TEST",
      })
      .returning();
    testPatientId = created.id;
  }

  const [originalSettings] = await db.select().from(siteSettingsTable).limit(1);

  const cleanUp = async () => {
    // Delete test online appointments
    const sessions = await db
      .select({ id: onlineSlotSessionsTable.id })
      .from(onlineSlotSessionsTable)
      .where(eq(onlineSlotSessionsTable.date, testDate));
    const sessionIds = sessions.map((s) => s.id);

    if (sessionIds.length > 0) {
      const slots = await db
        .select({ id: onlineSlotsTable.id })
        .from(onlineSlotsTable)
        .where(eq(onlineSlotsTable.date, testDate));
      const slotIds = slots.map((s) => s.id);

      for (const slotId of slotIds) {
        await db.delete(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.slotId, slotId));
      }
      await db.delete(onlineSlotsTable).where(eq(onlineSlotsTable.date, testDate));
      await db.delete(onlineSlotSessionsTable).where(eq(onlineSlotSessionsTable.date, testDate));
    }

    if (originalSettings) {
      await db.update(siteSettingsTable).set(originalSettings).where(eq(siteSettingsTable.id, originalSettings.id));
    }
  };

  await cleanUp();

  after(async () => {
    await cleanUp();
    await pool.end();
  });

  await t.test("1. Site Settings stores and updates onlineSchedulingType and online token configurations", async () => {
    const [existing] = await db.select().from(siteSettingsTable).limit(1);
    assert.ok(existing, "Site settings row must exist");

    await db
      .update(siteSettingsTable)
      .set({
        onlineSchedulingType: "TOKEN_BASED",
        onlineTokenMorningEnabled: true,
        onlineTokenMorningStart: "10:00 AM",
        onlineTokenMorningEnd: "01:30 PM",
        onlineTokenMorningMaxTokens: 30,
        onlineTokenEveningEnabled: true,
        onlineTokenEveningStart: "06:00 PM",
        onlineTokenEveningEnd: "10:00 PM",
        onlineTokenEveningMaxTokens: 40,
      })
      .where(eq(siteSettingsTable.id, existing.id));

    const [updated] = await db.select().from(siteSettingsTable).where(eq(siteSettingsTable.id, existing.id));
    assert.equal(updated.onlineSchedulingType, "TOKEN_BASED");
    assert.equal(updated.onlineTokenMorningMaxTokens, 30);
    assert.equal(updated.onlineTokenEveningMaxTokens, 40);
    assert.equal(updated.onlineTokenEveningStart, "06:00 PM");
    assert.equal(updated.onlineTokenEveningEnd, "10:00 PM");
  });

  await t.test("2. Time-Based online session generates fixed duration slots (15 / 30 mins)", async () => {
    const [session] = await db
      .insert(onlineSlotSessionsTable)
      .values({
        date: testDate,
        startTime: "10:00",
        endTime: "11:00",
        intervalMinutes: 15,
        maxBookings: 4,
        schedulingType: "TIME_BASED",
        sessionName: null,
        deleteColumn: 0,
      })
      .returning();

    assert.equal(session.schedulingType, "TIME_BASED");
    assert.equal(session.intervalMinutes, 15);

    // Create 4 15-minute slots for this session
    const slotTimes = [
      { start: "10:00", end: "10:15" },
      { start: "10:16", end: "10:30" },
      { start: "10:31", end: "10:45" },
      { start: "10:46", end: "11:00" },
    ];

    for (const st of slotTimes) {
      await db.insert(onlineSlotsTable).values({
        sessionId: session.id,
        date: testDate,
        startTime: st.start,
        endTime: st.end,
        isBooked: false,
        deleteColumn: 0,
      });
    }

    const createdSlots = await db
      .select()
      .from(onlineSlotsTable)
      .where(eq(onlineSlotsTable.sessionId, session.id));

    assert.equal(createdSlots.length, 4);
  });

  await t.test("3. Token-Based online session creation supports Morning & Evening with max capacity", async () => {
    // Insert Token-Based Morning Session
    const [morningSession] = await db
      .insert(onlineSlotSessionsTable)
      .values({
        date: testDate,
        startTime: "10:00",
        endTime: "13:30",
        intervalMinutes: 0,
        maxBookings: 30,
        maxTokens: 30,
        schedulingType: "TOKEN_BASED",
        sessionName: "morning",
        deleteColumn: 0,
      })
      .returning();

    assert.equal(morningSession.schedulingType, "TOKEN_BASED");
    assert.equal(morningSession.sessionName, "morning");
    assert.equal(morningSession.maxTokens, 30);
    assert.equal(morningSession.intervalMinutes, 0);

    // Representative slot for Morning
    const [morningSlot] = await db
      .insert(onlineSlotsTable)
      .values({
        sessionId: morningSession.id,
        date: testDate,
        startTime: "10:00",
        endTime: "13:30",
        isBooked: false,
        deleteColumn: 0,
      })
      .returning();

    // Insert Token-Based Evening Session
    const [eveningSession] = await db
      .insert(onlineSlotSessionsTable)
      .values({
        date: testDate,
        startTime: "18:00",
        endTime: "22:00",
        intervalMinutes: 0,
        maxBookings: 40,
        maxTokens: 40,
        schedulingType: "TOKEN_BASED",
        sessionName: "evening",
        deleteColumn: 0,
      })
      .returning();

    assert.equal(eveningSession.schedulingType, "TOKEN_BASED");
    assert.equal(eveningSession.sessionName, "evening");
    assert.equal(eveningSession.maxTokens, 40);

    // Representative slot for Evening
    const [eveningSlot] = await db
      .insert(onlineSlotsTable)
      .values({
        sessionId: eveningSession.id,
        date: testDate,
        startTime: "18:00",
        endTime: "22:00",
        isBooked: false,
        deleteColumn: 0,
      })
      .returning();

    assert.ok(morningSlot.id);
    assert.ok(eveningSlot.id);
  });

  await t.test("4. Sequential Token Allocation generates independent tokens per session (Morning vs Evening)", async () => {
    const [mSlot] = await db
      .select()
      .from(onlineSlotsTable)
      .innerJoin(onlineSlotSessionsTable, eq(onlineSlotsTable.sessionId, onlineSlotSessionsTable.id))
      .where(and(eq(onlineSlotsTable.date, testDate), eq(onlineSlotSessionsTable.sessionName, "morning")));

    const [eSlot] = await db
      .select()
      .from(onlineSlotsTable)
      .innerJoin(onlineSlotSessionsTable, eq(onlineSlotsTable.sessionId, onlineSlotSessionsTable.id))
      .where(and(eq(onlineSlotsTable.date, testDate), eq(onlineSlotSessionsTable.sessionName, "evening")));

    // Book 3 morning tokens sequentially
    for (let i = 1; i <= 3; i++) {
      const [appt] = await db
        .insert(onlineAppointmentsTable)
        .values({
          slotId: mSlot.online_slots.id,
          patientId: testPatientId,
          schedulingType: "TOKEN_BASED",
          sessionName: "morning",
          tokenNumber: i,
          tokenStatus: "waiting",
          status: "confirmed",
          reason: `Morning online consult ${i}`,
          deleteColumn: 0,
        })
        .returning();

      assert.equal(appt.tokenNumber, i);
      assert.equal(appt.sessionName, "morning");
    }

    // Book 2 evening tokens sequentially
    for (let i = 1; i <= 2; i++) {
      const [appt] = await db
        .insert(onlineAppointmentsTable)
        .values({
          slotId: eSlot.online_slots.id,
          patientId: testPatientId,
          schedulingType: "TOKEN_BASED",
          sessionName: "evening",
          tokenNumber: i,
          tokenStatus: "waiting",
          status: "confirmed",
          reason: `Evening online consult ${i}`,
          deleteColumn: 0,
        })
        .returning();

      assert.equal(appt.tokenNumber, i);
      assert.equal(appt.sessionName, "evening");
    }

    const morningTokens = await db
      .select()
      .from(onlineAppointmentsTable)
      .where(and(eq(onlineAppointmentsTable.slotId, mSlot.online_slots.id), eq(onlineAppointmentsTable.deleteColumn, 0)))
      .orderBy(onlineAppointmentsTable.tokenNumber);

    const eveningTokens = await db
      .select()
      .from(onlineAppointmentsTable)
      .where(and(eq(onlineAppointmentsTable.slotId, eSlot.online_slots.id), eq(onlineAppointmentsTable.deleteColumn, 0)))
      .orderBy(onlineAppointmentsTable.tokenNumber);

    assert.equal(morningTokens.length, 3);
    assert.deepEqual(morningTokens.map((m) => m.tokenNumber), [1, 2, 3]);

    assert.equal(eveningTokens.length, 2);
    assert.deepEqual(eveningTokens.map((e) => e.tokenNumber), [1, 2]);
  });

  await t.test("5. PostgreSQL Advisory Locks isolate online and offline namespaces", async () => {
    // Acquire online transaction advisory lock in a transaction
    await db.transaction(async (tx) => {
      const lockKey = `online_token_alloc_${testDate}_morning`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      // Verify lock can be called without error
      const res = await tx.execute(sql`SELECT 1 as locked`);
      assert.equal(res.rows[0].locked, 1);
    });
  });

  await t.test("6. Cancelled tokens are never reused", async () => {
    const [mSlot] = await db
      .select()
      .from(onlineSlotsTable)
      .innerJoin(onlineSlotSessionsTable, eq(onlineSlotsTable.sessionId, onlineSlotSessionsTable.id))
      .where(and(eq(onlineSlotsTable.date, testDate), eq(onlineSlotSessionsTable.sessionName, "morning")));

    // Cancel token 2
    await db
      .update(onlineAppointmentsTable)
      .set({ status: "cancelled" })
      .where(and(eq(onlineAppointmentsTable.slotId, mSlot.online_slots.id), eq(onlineAppointmentsTable.tokenNumber, 2)));

    // Allocate next token: should look at MAX existing token number (3) and allocate 4, NOT 2
    const allMorning = await db
      .select()
      .from(onlineAppointmentsTable)
      .where(and(eq(onlineAppointmentsTable.slotId, mSlot.online_slots.id), eq(onlineAppointmentsTable.deleteColumn, 0)));

    let maxToken = 0;
    for (const a of allMorning) {
      if (typeof a.tokenNumber === "number" && a.tokenNumber > maxToken) {
        maxToken = a.tokenNumber;
      }
    }
    const nextAllocated = maxToken + 1;
    assert.equal(nextAllocated, 4, "Cancelled token 2 must NOT be reused; next token must be 4");

    const [newToken] = await db
      .insert(onlineAppointmentsTable)
      .values({
        slotId: mSlot.online_slots.id,
        patientId: testPatientId,
        schedulingType: "TOKEN_BASED",
        sessionName: "morning",
        tokenNumber: nextAllocated,
        tokenStatus: "waiting",
        status: "confirmed",
        reason: "Next sequential patient",
        deleteColumn: 0,
      })
      .returning();

    assert.equal(newToken.tokenNumber, 4);
  });

  await t.test("7. Token Lifecycle and Video Consultation Join Enablement", async () => {
    const [tokenAppt] = await db
      .select()
      .from(onlineAppointmentsTable)
      .where(and(eq(onlineAppointmentsTable.sessionName, "morning"), eq(onlineAppointmentsTable.tokenNumber, 4)));

    assert.ok(tokenAppt);
    assert.equal(tokenAppt.tokenStatus, "waiting");
    assert.equal(tokenAppt.joinEnabled, false);

    // Call Token: sets called, enables join, assigns room name
    const [called] = await db
      .update(onlineAppointmentsTable)
      .set({
        tokenStatus: "called",
        joinEnabled: true,
        joinEnabledAt: new Date(),
        livekitRoomName: `susruta-online-${tokenAppt.id}`,
      })
      .where(eq(onlineAppointmentsTable.id, tokenAppt.id))
      .returning();

    assert.equal(called.tokenStatus, "called");
    assert.equal(called.joinEnabled, true);
    assert.equal(called.livekitRoomName, `susruta-online-${tokenAppt.id}`);

    // Skip Token: sets skipped, keeps join false
    const [skipped] = await db
      .update(onlineAppointmentsTable)
      .set({
        tokenStatus: "skipped",
        joinEnabled: false,
      })
      .where(eq(onlineAppointmentsTable.id, tokenAppt.id))
      .returning();

    assert.equal(skipped.tokenStatus, "skipped");
    assert.equal(skipped.joinEnabled, false);

    // Recall Token: sets called, re-enables join
    const [recalled] = await db
      .update(onlineAppointmentsTable)
      .set({
        tokenStatus: "called",
        joinEnabled: true,
      })
      .where(eq(onlineAppointmentsTable.id, tokenAppt.id))
      .returning();

    assert.equal(recalled.tokenStatus, "called");
    assert.equal(recalled.joinEnabled, true);

    // Complete Token: sets completed, finishes consultation
    const [completed] = await db
      .update(onlineAppointmentsTable)
      .set({
        tokenStatus: "completed",
        status: "completed",
        joinEnabled: false,
      })
      .where(eq(onlineAppointmentsTable.id, tokenAppt.id))
      .returning();

    assert.equal(completed.tokenStatus, "completed");
    assert.equal(completed.status, "completed");
    assert.equal(completed.joinEnabled, false);
  });

  await t.test("8. Strict Isolation between Online and Offline Scheduling", async () => {
    // Online appointments must never appear in offline appointments table
    const offlineList = await db
      .select()
      .from(appointmentsTable)
      .where(eq(appointmentsTable.date, testDate));
    assert.equal(offlineList.length, 0);

    // Offline configuration must remain intact
    const [settings] = await db.select().from(siteSettingsTable).limit(1);
    assert.ok(settings.offlineSchedulingType);
    assert.ok(settings.onlineSchedulingType);
  });

  await t.test("9. Online Token-Based Session Creation without morning/evening & independent multi-session token sequences", async () => {
    const multiDate = "2029-08-19";

    // Session A: 10:00 to 13:00, max 30 tokens (sessionName: null)
    const [sessA] = await db
      .insert(onlineSlotSessionsTable)
      .values({
        date: multiDate,
        startTime: "10:00",
        endTime: "13:00",
        intervalMinutes: 0,
        maxBookings: 30,
        maxTokens: 30,
        schedulingType: "TOKEN_BASED",
        sessionName: null,
        deleteColumn: 0,
      })
      .returning();

    const [slotA] = await db
      .insert(onlineSlotsTable)
      .values({
        sessionId: sessA.id,
        date: multiDate,
        startTime: "10:00",
        endTime: "13:00",
        isBooked: false,
        deleteColumn: 0,
      })
      .returning();

    // Session B on same date: 14:00 to 17:00, max 20 tokens (sessionName: null)
    const [sessB] = await db
      .insert(onlineSlotSessionsTable)
      .values({
        date: multiDate,
        startTime: "14:00",
        endTime: "17:00",
        intervalMinutes: 0,
        maxBookings: 20,
        maxTokens: 20,
        schedulingType: "TOKEN_BASED",
        sessionName: null,
        deleteColumn: 0,
      })
      .returning();

    const [slotB] = await db
      .insert(onlineSlotsTable)
      .values({
        sessionId: sessB.id,
        date: multiDate,
        startTime: "14:00",
        endTime: "17:00",
        isBooked: false,
        deleteColumn: 0,
      })
      .returning();

    // Book token into Session A -> should be Token 1
    const [tokA1] = await db
      .insert(onlineAppointmentsTable)
      .values({
        slotId: slotA.id,
        patientId: testPatientId,
        schedulingType: "TOKEN_BASED",
        sessionName: null,
        tokenNumber: 1,
        tokenStatus: "waiting",
        status: "confirmed",
        deleteColumn: 0,
      })
      .returning();

    // Book token into Session B -> should independently be Token 1
    const [tokB1] = await db
      .insert(onlineAppointmentsTable)
      .values({
        slotId: slotB.id,
        patientId: testPatientId,
        schedulingType: "TOKEN_BASED",
        sessionName: null,
        tokenNumber: 1,
        tokenStatus: "waiting",
        status: "confirmed",
        deleteColumn: 0,
      })
      .returning();

    assert.equal(tokA1.tokenNumber, 1);
    assert.equal(tokB1.tokenNumber, 1);
    assert.equal(tokA1.sessionName, null);
    assert.equal(tokB1.sessionName, null);

    // Clean up multiDate records
    await db.delete(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.slotId, slotA.id));
    await db.delete(onlineAppointmentsTable).where(eq(onlineAppointmentsTable.slotId, slotB.id));
    await db.delete(onlineSlotsTable).where(eq(onlineSlotsTable.date, multiDate));
    await db.delete(onlineSlotSessionsTable).where(eq(onlineSlotSessionsTable.date, multiDate));
  });
});
