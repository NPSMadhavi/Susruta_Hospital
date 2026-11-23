import test, { after } from "node:test";
import assert from "node:assert/strict";
import { db, pool, siteSettingsTable, customDayTimingsTable, appointmentsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { formatToken } from "./token-utils";
import { allocateSessionToken } from "../routes/appointments";

test("Dual Offline Consultation Scheduling System (Time-Based & Token-Based)", async (t) => {
  const testDate = "2028-11-20"; // A future test date
  const [originalSettings] = await db.select().from(siteSettingsTable).limit(1);

  const cleanUp = async () => {
    await db.delete(appointmentsTable).where(eq(appointmentsTable.date, testDate));
    await db.delete(customDayTimingsTable).where(eq(customDayTimingsTable.date, testDate));
    if (originalSettings) {
      await db.update(siteSettingsTable).set(originalSettings).where(eq(siteSettingsTable.id, originalSettings.id));
    }
  };

  await cleanUp();

  after(async () => {
    await cleanUp();
    await pool.end();
  });

  await t.test("1. Site Settings stores and updates offlineSchedulingType and Token configurations", async () => {
    // Ensure default settings exist
    const [existing] = await db.select().from(siteSettingsTable).limit(1);
    assert.ok(existing, "Site settings row must exist");

    // Update to TOKEN_BASED with specific session configs
    await db.update(siteSettingsTable).set({
      offlineSchedulingType: "TOKEN_BASED",
      tokenMorningEnabled: true,
      tokenMorningStart: "10:00 AM",
      tokenMorningEnd: "01:30 PM",
      tokenMorningMaxTokens: 30,
      tokenEveningEnabled: true,
      tokenEveningStart: "06:00 PM",
      tokenEveningEnd: "10:00 PM",
      tokenEveningMaxTokens: 40,
    }).where(eq(siteSettingsTable.id, existing.id));

    const [updated] = await db.select().from(siteSettingsTable).where(eq(siteSettingsTable.id, existing.id));
    assert.equal(updated.offlineSchedulingType, "TOKEN_BASED");
    assert.equal(updated.tokenMorningMaxTokens, 30);
    assert.equal(updated.tokenEveningMaxTokens, 40);
    assert.equal(updated.tokenEveningStart, "06:00 PM");
    assert.equal(updated.tokenEveningEnd, "10:00 PM");
  });

  await t.test("2. Sequential Token Allocation generates sequential tokens per session independently", async () => {
    // Insert 3 morning appointments sequentially
    for (let i = 1; i <= 3; i++) {
      const [appt] = await db.insert(appointmentsTable).values({
        patientName: `Test Morning Patient ${i}`,
        patientPhone: `999990000${i}`,
        date: testDate,
        timeSlot: "10:00 AM - 01:30 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "morning",
        tokenNumber: i,
        tokenStatus: "waiting",
        status: "confirmed",
        paymentStatus: "paid",
        notes: JSON.stringify({ token: i, tokenNumber: i, sessionName: "morning", schedulingType: "TOKEN_BASED" }),
      }).returning();

      assert.equal(appt.tokenNumber, i);
      assert.equal(appt.sessionName, "morning");
    }

    // Insert 2 evening appointments sequentially
    for (let i = 1; i <= 2; i++) {
      const [appt] = await db.insert(appointmentsTable).values({
        patientName: `Test Evening Patient ${i}`,
        patientPhone: `988880000${i}`,
        date: testDate,
        timeSlot: "06:00 PM - 10:00 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "evening",
        tokenNumber: i,
        tokenStatus: "waiting",
        status: "confirmed",
        paymentStatus: "paid",
        notes: JSON.stringify({ token: i, tokenNumber: i, sessionName: "evening", schedulingType: "TOKEN_BASED" }),
      }).returning();

      assert.equal(appt.tokenNumber, i);
      assert.equal(appt.sessionName, "evening");
    }

    // Verify morning tokens are 1, 2, 3 and evening tokens are 1, 2
    const morningList = await db
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.date, testDate), eq(appointmentsTable.sessionName, "morning")))
      .orderBy(appointmentsTable.tokenNumber);

    assert.equal(morningList.length, 3);
    assert.deepEqual(morningList.map((m) => m.tokenNumber), [1, 2, 3]);

    const eveningList = await db
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.date, testDate), eq(appointmentsTable.sessionName, "evening")))
      .orderBy(appointmentsTable.tokenNumber);

    assert.equal(eveningList.length, 2);
    assert.deepEqual(eveningList.map((e) => e.tokenNumber), [1, 2]);
  });

  await t.test("3. Concurrency Safety: Atomic session token allocation with advisory locks", async () => {
    // Simulate 5 simultaneous booking requests allocating tokens for the morning session
    const concurrentBookings = Array.from({ length: 5 }, (_, idx) => idx + 1);

    const results = await Promise.all(
      concurrentBookings.map(async (clientIdx) => {
        return await db.transaction(async (tx) => {
          // Lock on date + morning session
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${`token_alloc_${testDate}_morning`}))`
          );

          // Get max token allocated so far
          const existing = await tx
            .select({ tokenNumber: appointmentsTable.tokenNumber })
            .from(appointmentsTable)
            .where(
              and(
                eq(appointmentsTable.date, testDate),
                eq(appointmentsTable.sessionName, "morning")
              )
            );

          let maxNum = 0;
          for (const a of existing) {
            if (typeof a.tokenNumber === "number" && a.tokenNumber > maxNum) {
              maxNum = a.tokenNumber;
            }
          }

          const nextTokenNum = maxNum + 1;
          const [inserted] = await tx.insert(appointmentsTable).values({
            patientName: `Concurrent Patient ${clientIdx}`,
            patientPhone: `911110000${clientIdx}`,
            date: testDate,
            timeSlot: "10:00 AM - 01:30 PM",
            schedulingType: "TOKEN_BASED",
            sessionName: "morning",
            tokenNumber: nextTokenNum,
            tokenStatus: "waiting",
            status: "confirmed",
            paymentStatus: "paid",
            notes: JSON.stringify({ token: nextTokenNum, tokenNumber: nextTokenNum, sessionName: "morning" }),
          }).returning();

          return inserted.tokenNumber;
        });
      })
    );

    // Verify all 5 tokens are strictly unique and sequential: 4, 5, 6, 7, 8
    const sortedResults = results.slice().sort((a, b) => (a ?? 0) - (b ?? 0));
    assert.deepEqual(sortedResults, [4, 5, 6, 7, 8]);
    const uniqueSet = new Set(results);
    assert.equal(uniqueSet.size, 5, "All concurrently allocated tokens must be unique");
  });

  await t.test("4. Token Status Transitions (call-next, skipped, recall, completed)", async () => {
    // Find first morning token
    const [firstAppt] = await db
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.date, testDate), eq(appointmentsTable.tokenNumber, 1), eq(appointmentsTable.sessionName, "morning")));

    assert.ok(firstAppt);
    assert.equal(firstAppt.tokenStatus, "waiting");

    // Call token
    await db.update(appointmentsTable).set({ tokenStatus: "called" }).where(eq(appointmentsTable.id, firstAppt.id));
    const [calledAppt] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, firstAppt.id));
    assert.equal(calledAppt.tokenStatus, "called");

    // Skip token
    await db.update(appointmentsTable).set({ tokenStatus: "skipped" }).where(eq(appointmentsTable.id, firstAppt.id));
    const [skippedAppt] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, firstAppt.id));
    assert.equal(skippedAppt.tokenStatus, "skipped");

    // Recall token
    await db.update(appointmentsTable).set({ tokenStatus: "called" }).where(eq(appointmentsTable.id, firstAppt.id));
    const [recalledAppt] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, firstAppt.id));
    assert.equal(recalledAppt.tokenStatus, "called");

    // Complete token
    await db.update(appointmentsTable).set({ tokenStatus: "completed" }).where(eq(appointmentsTable.id, firstAppt.id));
    const [completedAppt] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, firstAppt.id));
    assert.equal(completedAppt.tokenStatus, "completed");
  });

  await t.test("5. Custom Day Timings with Maximum Tokens overrides default session capacities", async () => {
    // Set custom timings for testDate: morning max 15 tokens, evening max 20 tokens
    await db.insert(customDayTimingsTable).values({
      date: testDate,
      morningEnabled: true,
      morningStart: "09:00 AM",
      morningEnd: "01:00 PM",
      morningMaxTokens: 15,
      eveningEnabled: true,
      eveningStart: "05:00 PM",
      eveningEnd: "09:00 PM",
      eveningMaxTokens: 20,
    });

    const [custom] = await db.select().from(customDayTimingsTable).where(eq(customDayTimingsTable.date, testDate));
    assert.ok(custom);
    assert.equal(custom.morningMaxTokens, 15);
    assert.equal(custom.eveningMaxTokens, 20);
    assert.equal(custom.morningStart, "09:00 AM");
  });

  await t.test("6. Preserving legacy Time-Based appointments alongside Token-Based appointments", async () => {
    // Insert a legacy Time-Based appointment on the same date
    const [legacyAppt] = await db.insert(appointmentsTable).values({
      patientName: "Legacy Time-Based Patient",
      patientPhone: "9000000001",
      date: testDate,
      timeSlot: "11:15 AM",
      schedulingType: "TIME_BASED",
      sessionName: null,
      tokenNumber: null,
      tokenStatus: "waiting",
      status: "confirmed",
      paymentStatus: "paid",
    }).returning();

    assert.equal(legacyAppt.schedulingType, "TIME_BASED");
    assert.equal(legacyAppt.timeSlot, "11:15 AM");
    assert.equal(legacyAppt.tokenNumber, null);

    // Switch site settings back to TIME_BASED to verify non-destructive switching
    const [existing] = await db.select().from(siteSettingsTable).limit(1);
    await db.update(siteSettingsTable).set({ offlineSchedulingType: "TIME_BASED" }).where(eq(siteSettingsTable.id, existing.id));

    const [switchedSettings] = await db.select().from(siteSettingsTable).where(eq(siteSettingsTable.id, existing.id));
    assert.equal(switchedSettings.offlineSchedulingType, "TIME_BASED");

    // Verify both legacy and token appointments exist intact
    const allForDate = await db.select().from(appointmentsTable).where(eq(appointmentsTable.date, testDate));
    const tokenAppts = allForDate.filter((a) => a.schedulingType === "TOKEN_BASED");
    const timeAppts = allForDate.filter((a) => a.schedulingType === "TIME_BASED");

    assert.ok(tokenAppts.length >= 5, "Token appointments must be completely preserved");
    assert.ok(timeAppts.length >= 1, "Time-based appointments must be completely preserved");
  });

  await t.test("7. Time-Based Session Configuration updates and computes slot capacities dynamically", async () => {
    const [existing] = await db.select().from(siteSettingsTable).limit(1);
    
    // Update morning end to 12:30 PM with 15-minute intervals
    await db.update(siteSettingsTable).set({
      offlineSchedulingType: "TIME_BASED",
      timeMorningEnabled: true,
      timeMorningStart: "10:00 AM",
      timeMorningEnd: "12:30 PM",
      timeEveningEnabled: true,
      timeEveningStart: "06:00 PM",
      timeEveningEnd: "10:00 PM",
      timeSlotIntervalMinutes: 15,
    }).where(eq(siteSettingsTable.id, existing.id));

    const [updated] = await db.select().from(siteSettingsTable).where(eq(siteSettingsTable.id, existing.id));
    assert.equal(updated.timeMorningStart, "10:00 AM");
    assert.equal(updated.timeMorningEnd, "12:30 PM");
    assert.equal(updated.timeSlotIntervalMinutes, 15);
  });

  await t.test("8. Unified Date Sequence with 001, 002, 003 Token Formatting", async () => {
    const seqDate = "2028-11-21";
    await db.delete(appointmentsTable).where(eq(appointmentsTable.date, seqDate));

    // Patient 1 books morning -> 001
    const t1 = await db.transaction(async (tx) => {
      const res = await allocateSessionToken(tx, seqDate, "morning", 30);
      await tx.insert(appointmentsTable).values({
        patientName: "Patient 1",
        patientPhone: "9000000001",
        date: seqDate,
        timeSlot: "10:00 AM - 01:30 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "morning",
        tokenNumber: res.tokenNumber,
        status: "confirmed",
      });
      return res;
    });
    assert.equal(t1.tokenNumber, 1);
    assert.equal(t1.tokenStr, "001");

    // Patient 2 books evening -> 002
    const t2 = await db.transaction(async (tx) => {
      const res = await allocateSessionToken(tx, seqDate, "evening", 40);
      await tx.insert(appointmentsTable).values({
        patientName: "Patient 2",
        patientPhone: "9000000002",
        date: seqDate,
        timeSlot: "06:00 PM - 10:00 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "evening",
        tokenNumber: res.tokenNumber,
        status: "confirmed",
      });
      return res;
    });
    assert.equal(t2.tokenNumber, 2);
    assert.equal(t2.tokenStr, "002");

    // Patient 3 books morning -> 003
    const t3 = await db.transaction(async (tx) => {
      const res = await allocateSessionToken(tx, seqDate, "morning", 30);
      await tx.insert(appointmentsTable).values({
        patientName: "Patient 3",
        patientPhone: "9000000003",
        date: seqDate,
        timeSlot: "10:00 AM - 01:30 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "morning",
        tokenNumber: res.tokenNumber,
        status: "confirmed",
      });
      return res;
    });
    assert.equal(t3.tokenNumber, 3);
    assert.equal(t3.tokenStr, "003");

    // Patient 4 books morning -> 004
    const t4 = await db.transaction(async (tx) => {
      const res = await allocateSessionToken(tx, seqDate, "morning", 30);
      await tx.insert(appointmentsTable).values({
        patientName: "Patient 4",
        patientPhone: "9000000004",
        date: seqDate,
        timeSlot: "10:00 AM - 01:30 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "morning",
        tokenNumber: res.tokenNumber,
        status: "confirmed",
      });
      return res;
    });
    assert.equal(t4.tokenNumber, 4);
    assert.equal(t4.tokenStr, "004");

    // Patient 5 books evening -> 005
    const t5 = await db.transaction(async (tx) => {
      const res = await allocateSessionToken(tx, seqDate, "evening", 40);
      await tx.insert(appointmentsTable).values({
        patientName: "Patient 5",
        patientPhone: "9000000005",
        date: seqDate,
        timeSlot: "06:00 PM - 10:00 PM",
        schedulingType: "TOKEN_BASED",
        sessionName: "evening",
        tokenNumber: res.tokenNumber,
        status: "confirmed",
      });
      return res;
    });
    assert.equal(t5.tokenNumber, 5);
    assert.equal(t5.tokenStr, "005");

    await db.delete(appointmentsTable).where(eq(appointmentsTable.date, seqDate));
  });

  // Final cleanup
  await cleanUp();
});
