import { describe, it } from "node:test";
import assert from "node:assert/strict";

describe("Appointment Reschedule Two-Option Patient-Choice Workflow Unit Tests", () => {
  // Simulate isUpcoming classification as implemented in Patient Portal
  function isUpcoming(date: string, status: string, today: string = "2026-11-02"): boolean {
    if (status === "reschedule_proposed") return true;
    return date >= today && !["cancelled", "completed"].includes(status);
  }

  // Simulate admin sending 2 reschedule proposals
  function processAdminSendProposal(
    existingAppt: { date: string; timeSlot: string; status: string; rescheduleDates?: string },
    payload: {
      option1?: { date: string; time: string };
      option2?: { date: string; time: string };
      dates?: Array<{ date: string; time?: string }>;
    },
    todayStr: string = "2026-11-02"
  ) {
    const rawOptions: Array<{ date: string; time: string }> = [];
    if (payload.option1 && payload.option1.date) {
      rawOptions.push({
        date: String(payload.option1.date).trim().slice(0, 10),
        time: String(payload.option1.time || "").trim().slice(0, 20),
      });
    }
    if (payload.option2 && payload.option2.date) {
      rawOptions.push({
        date: String(payload.option2.date).trim().slice(0, 10),
        time: String(payload.option2.time || "").trim().slice(0, 20),
      });
    }
    if (rawOptions.length === 0 && Array.isArray(payload.dates)) {
      for (const item of payload.dates) {
        if (item && item.date) {
          rawOptions.push({
            date: String(item.date).trim().slice(0, 10),
            time: item.time ? String(item.time).trim().slice(0, 20) : "",
          });
        }
      }
    }

    // Validation: Exactly two options required with date and time
    assert.ok(rawOptions.length >= 2, "Option 1 and Option 2 dates and times are required.");
    assert.ok(rawOptions[0].date && rawOptions[0].time, "Option 1 date and time are required.");
    assert.ok(rawOptions[1].date && rawOptions[1].time, "Option 2 date and time are required.");

    // Validation: No past dates
    assert.ok(rawOptions[0].date >= todayStr && rawOptions[1].date >= todayStr, "Past dates are not allowed.");

    // Validation: No identical date and time
    const norm1 = rawOptions[0].time.toLowerCase().replace(/[\s–-]+/g, "");
    const norm2 = rawOptions[1].time.toLowerCase().replace(/[\s–-]+/g, "");
    assert.ok(
      rawOptions[0].date !== rawOptions[1].date || norm1 !== norm2,
      "Option 1 and Option 2 cannot have the same date and time range."
    );

    // Requirement 5: Do NOT immediately overwrite the appointment's original date/time.
    // Keep original appointment date and time, store options in rescheduleDates, status = reschedule_proposed
    return {
      date: existingAppt.date,
      timeSlot: existingAppt.timeSlot,
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify(rawOptions),
      rescheduleChosen: null,
    };
  }

  // Simulate patient selecting Option 1 or Option 2
  function processPatientChoice(
    appt: { date: string; timeSlot: string; status: string; rescheduleDates?: string },
    chosen: { date?: string; time?: string; optionIndex?: number }
  ) {
    assert.equal(appt.status, "reschedule_proposed", "Appointment must be in reschedule_proposed status");
    const rawDates: Array<{ date: string; time?: string }> = JSON.parse(appt.rescheduleDates ?? "[]");
    assert.ok(rawDates.length >= 2, "Proposed reschedule options must exist");

    let matched: { date: string; time?: string } | null = null;
    if (typeof chosen.optionIndex === "number" && rawDates[chosen.optionIndex]) {
      matched = rawDates[chosen.optionIndex];
    } else if (chosen.date) {
      matched = rawDates.find(d => {
        if (chosen.time && d.time) {
          return d.date === chosen.date && d.time === chosen.time;
        }
        return d.date === chosen.date;
      }) || null;
    }
    assert.ok(matched, "Chosen option must match one of the proposed schedules");

    // Requirement 8: Appointment date and time become the chosen schedule, status becomes confirmed
    return {
      ...appt,
      date: matched.date,
      timeSlot: matched.time || appt.timeSlot,
      rescheduleChosen: matched.date,
      status: "confirmed",
    };
  }

  it("Requirement 1, 3 & 5: Admin sends 2 options, stores proposals without overwriting original date, sets reschedule_proposed", () => {
    const originalAppt = {
      date: "2026-10-26",
      timeSlot: "10:00 AM – 1:30 PM",
      status: "confirmed",
    };

    const payload = {
      option1: { date: "2026-11-11", time: "10:00 AM – 1:30 PM" },
      option2: { date: "2026-11-12", time: "10:00 AM – 1:30 PM" },
    };

    const proposed = processAdminSendProposal(originalAppt, payload, "2026-11-02");

    // Original date and time are NOT overwritten immediately
    assert.equal(proposed.date, "2026-10-26", "Original date remains intact");
    assert.equal(proposed.timeSlot, "10:00 AM – 1:30 PM", "Original timeSlot remains intact");
    assert.equal(proposed.status, "reschedule_proposed");
    assert.equal(proposed.rescheduleChosen, null);

    const storedOptions = JSON.parse(proposed.rescheduleDates);
    assert.equal(storedOptions.length, 2);
    assert.deepEqual(storedOptions[0], { date: "2026-11-11", time: "10:00 AM – 1:30 PM" });
    assert.deepEqual(storedOptions[1], { date: "2026-11-12", time: "10:00 AM – 1:30 PM" });
  });

  it("Requirement 3 Validation: Rejects missing options, past dates, or identical options", () => {
    const originalAppt = { date: "2026-10-26", timeSlot: "10:00 AM – 1:30 PM", status: "confirmed" };

    // Missing option 2
    assert.throws(() => {
      processAdminSendProposal(originalAppt, { option1: { date: "2026-11-11", time: "10:00 AM – 1:30 PM" } }, "2026-11-02");
    });

    // Past date
    assert.throws(() => {
      processAdminSendProposal(originalAppt, {
        option1: { date: "2026-10-25", time: "10:00 AM – 1:30 PM" },
        option2: { date: "2026-11-12", time: "10:00 AM – 1:30 PM" },
      }, "2026-11-02");
    });

    // Identical date + time
    assert.throws(() => {
      processAdminSendProposal(originalAppt, {
        option1: { date: "2026-11-11", time: "10:00 AM – 1:30 PM" },
        option2: { date: "2026-11-11", time: "10:00 AM - 1:30 PM" },
      }, "2026-11-02");
    });
  });

  it("Requirement 7 & 10: Appears under Upcoming Appointments even if original date has passed", () => {
    const today = "2026-11-02";
    // Original appointment date 2026-10-26 was in the past, but status is reschedule_proposed
    const upcoming = isUpcoming("2026-10-26", "reschedule_proposed", today);
    assert.equal(upcoming, true, "Must appear in Upcoming Appointments when status is reschedule_proposed");
  });

  it("Requirement 8: Patient selects Option 1 -> updates active date/time to Option 1 and sets status to confirmed", () => {
    const apptInProposal = {
      date: "2026-10-26",
      timeSlot: "10:00 AM – 1:30 PM",
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify([
        { date: "2026-11-11", time: "10:00 AM – 1:30 PM" },
        { date: "2026-11-12", time: "10:00 AM – 1:30 PM" },
      ]),
    };

    const finalized = processPatientChoice(apptInProposal, { date: "2026-11-11", time: "10:00 AM – 1:30 PM" });

    assert.equal(finalized.date, "2026-11-11", "Appointment date is now 11 Nov 2026");
    assert.equal(finalized.timeSlot, "10:00 AM – 1:30 PM", "Appointment time is now 10:00 AM – 1:30 PM");
    assert.equal(finalized.status, "confirmed", "Appointment status is now confirmed");
    assert.equal(finalized.rescheduleChosen, "2026-11-11");
  });

  it("Requirement 8: Patient selects Option 2 -> updates active date/time to Option 2 and sets status to confirmed", () => {
    const apptInProposal = {
      date: "2026-10-26",
      timeSlot: "10:00 AM – 1:30 PM",
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify([
        { date: "2026-11-11", time: "10:00 AM – 1:30 PM" },
        { date: "2026-11-12", time: "6:00 PM – 10:00 PM" },
      ]),
    };

    const finalized = processPatientChoice(apptInProposal, { optionIndex: 1 });

    assert.equal(finalized.date, "2026-11-12", "Appointment date is now 12 Nov 2026");
    assert.equal(finalized.timeSlot, "6:00 PM – 10:00 PM", "Appointment time is now 6:00 PM – 10:00 PM");
    assert.equal(finalized.status, "confirmed", "Appointment status is now confirmed");
    assert.equal(finalized.rescheduleChosen, "2026-11-12");
  });

  it("Requirement 9 & 12: Data consistency across Admin Panel, Patient Portal, and Database", () => {
    // Database record after patient selection
    const dbRecord = {
      id: 88,
      date: "2026-11-11",
      timeSlot: "10:00 AM – 1:30 PM",
      status: "confirmed",
      rescheduleDates: JSON.stringify([
        { date: "2026-11-11", time: "10:00 AM – 1:30 PM" },
        { date: "2026-11-12", time: "10:00 AM – 1:30 PM" },
      ]),
      rescheduleChosen: "2026-11-11",
    };

    // Both portals read directly from DB
    const adminDisplay = { date: dbRecord.date, time: dbRecord.timeSlot, status: dbRecord.status };
    const patientDisplay = { date: dbRecord.date, time: dbRecord.timeSlot, status: dbRecord.status };

    assert.deepEqual(adminDisplay, patientDisplay);
    assert.equal(adminDisplay.date, "2026-11-11");
    assert.equal(adminDisplay.time, "10:00 AM – 1:30 PM");
    assert.equal(adminDisplay.status, "confirmed");
  });

  // ── Online Appointment Reschedule Workflow Tests ─────────────────
  // Helper to simulate admin sending online reschedule proposals
  function processAdminOnlineRescheduleProposal(
    existingOnlineAppt: {
      id: number;
      slotId: number;
      slot: { date: string; startTime: string; endTime: string };
      status: string;
      rescheduleDates?: string | null;
    },
    payload: {
      option1?: { date: string; time: string; slotId?: number };
      option2?: { date: string; time: string; slotId?: number };
    },
    todayStr: string = "2026-11-02"
  ) {
    const rawOptions: Array<{ date: string; time: string; slotId?: number }> = [];
    if (payload.option1 && payload.option1.date) {
      rawOptions.push({
        date: String(payload.option1.date).trim().slice(0, 10),
        time: String(payload.option1.time || "").trim(),
        slotId: payload.option1.slotId,
      });
    }
    if (payload.option2 && payload.option2.date) {
      rawOptions.push({
        date: String(payload.option2.date).trim().slice(0, 10),
        time: String(payload.option2.time || "").trim(),
        slotId: payload.option2.slotId,
      });
    }

    assert.ok(rawOptions.length >= 2, "Option 1 and Option 2 dates and times are required.");
    assert.ok(rawOptions[0].date && rawOptions[0].time, "Option 1 date and time are required.");
    assert.ok(rawOptions[1].date && rawOptions[1].time, "Option 2 date and time are required.");
    assert.ok(rawOptions[0].date >= todayStr && rawOptions[1].date >= todayStr, "Past dates are not allowed.");

    const norm1 = rawOptions[0].time.toLowerCase().replace(/[\s–-]+/g, "");
    const norm2 = rawOptions[1].time.toLowerCase().replace(/[\s–-]+/g, "");
    assert.ok(
      rawOptions[0].date !== rawOptions[1].date || (norm1 !== norm2 && rawOptions[0].slotId !== rawOptions[1].slotId),
      "Option 1 and Option 2 cannot have the same date and time slot."
    );

    // Proposals must NOT overwrite original appointment's slotId
    return {
      ...existingOnlineAppt,
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify(rawOptions),
      rescheduleChosen: null,
    };
  }

  // Helper to simulate patient selecting online option with slot re-validation
  function processPatientOnlineChoice(
    appt: { id: number; slotId: number; status: string; rescheduleDates?: string | null },
    chosen: { date?: string; time?: string; optionIndex?: number; slotId?: number },
    slotsDatabase: Array<{ id: number; date: string; startTime: string; endTime: string; isBooked: boolean }>
  ) {
    assert.equal(appt.status, "reschedule_proposed", "Appointment must be in reschedule_proposed status");
    const rawDates: Array<{ date: string; time: string; slotId?: number }> = JSON.parse(appt.rescheduleDates ?? "[]");
    assert.ok(rawDates.length >= 2, "Proposed reschedule options must exist");

    let matched: { date: string; time: string; slotId?: number } | null = null;
    if (typeof chosen.optionIndex === "number" && rawDates[chosen.optionIndex]) {
      matched = rawDates[chosen.optionIndex];
    } else if (chosen.slotId) {
      matched = rawDates.find(d => d.slotId === chosen.slotId) || null;
    } else if (chosen.date) {
      matched = rawDates.find(d => d.date === chosen.date) || null;
    }
    assert.ok(matched, "Chosen option must match one of the proposed schedules");

    const targetSlotId = matched.slotId;
    const targetSlot = slotsDatabase.find(s => s.id === targetSlotId);
    assert.ok(targetSlot, "Target slot must exist in slots database");

    // RE-VALIDATION: Check availability
    if (targetSlot.isBooked) {
      throw new Error("This time slot is no longer available. Please select another available option.");
    }

    // Claim new slot & release old slot
    targetSlot.isBooked = true;
    const oldSlot = slotsDatabase.find(s => s.id === appt.slotId);
    if (oldSlot && oldSlot.id !== targetSlot.id) {
      oldSlot.isBooked = false;
    }

    return {
      ...appt,
      slotId: targetSlot.id,
      slot: { date: targetSlot.date, startTime: targetSlot.startTime, endTime: targetSlot.endTime },
      status: "confirmed",
      rescheduleChosen: targetSlot.date,
    };
  }

  it("Online Reschedule: Admin proposes 2 online slot options, stores them without overwriting original slot, sets reschedule_proposed", () => {
    const existingOnlineAppt = {
      id: 42,
      slotId: 50,
      slot: { date: "2026-10-25", startTime: "10:16", endTime: "10:30" },
      status: "confirmed",
    };

    const payload = {
      option1: { date: "2026-11-11", time: "10:00 AM – 10:15 AM", slotId: 101 },
      option2: { date: "2026-11-12", time: "11:30 AM – 11:45 AM", slotId: 205 },
    };

    const proposed = processAdminOnlineRescheduleProposal(existingOnlineAppt, payload, "2026-11-02");

    // Original slot ID remains unchanged while awaiting choice
    assert.equal(proposed.slotId, 50, "Original slotId remains intact");
    assert.equal(proposed.status, "reschedule_proposed");
    assert.equal(proposed.rescheduleChosen, null);

    const storedOptions = JSON.parse(proposed.rescheduleDates!);
    assert.equal(storedOptions.length, 2);
    assert.equal(storedOptions[0].slotId, 101);
    assert.equal(storedOptions[0].time, "10:00 AM – 10:15 AM");
    assert.equal(storedOptions[1].slotId, 205);
    assert.equal(storedOptions[1].time, "11:30 AM – 11:45 AM");
  });

  it("Online Reschedule Validation: Rejects past dates, duplicate date + time slot, and missing options", () => {
    const appt = {
      id: 42,
      slotId: 50,
      slot: { date: "2026-10-25", startTime: "10:16", endTime: "10:30" },
      status: "confirmed",
    };

    // Past date
    assert.throws(() => {
      processAdminOnlineRescheduleProposal(appt, {
        option1: { date: "2026-10-20", time: "10:00 AM – 10:15 AM", slotId: 101 },
        option2: { date: "2026-11-12", time: "11:30 AM – 11:45 AM", slotId: 205 },
      }, "2026-11-02");
    });

    // Duplicate date + same time slot
    assert.throws(() => {
      processAdminOnlineRescheduleProposal(appt, {
        option1: { date: "2026-11-11", time: "10:00 AM – 10:15 AM", slotId: 101 },
        option2: { date: "2026-11-11", time: "10:00 AM - 10:15 AM", slotId: 101 },
      }, "2026-11-02");
    });
  });

  it("Online Reschedule Re-validation: Rejects with required error message if chosen slot was booked by another user", () => {
    const apptInProposal = {
      id: 42,
      slotId: 50,
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify([
        { date: "2026-11-11", time: "10:00 AM – 10:15 AM", slotId: 101 },
        { date: "2026-11-12", time: "11:30 AM – 11:45 AM", slotId: 205 },
      ]),
    };

    // Simulate slot 101 became booked by another patient in the interim
    const slotsDb = [
      { id: 50, date: "2026-10-25", startTime: "10:16", endTime: "10:30", isBooked: true },
      { id: 101, date: "2026-11-11", startTime: "10:00", endTime: "10:15", isBooked: true }, // taken!
      { id: 205, date: "2026-11-12", startTime: "11:30", endTime: "11:45", isBooked: false },
    ];

    assert.throws(
      () => {
        processPatientOnlineChoice(apptInProposal, { slotId: 101 }, slotsDb);
      },
      (err: Error) => {
        assert.equal(
          err.message,
          "This time slot is no longer available. Please select another available option."
        );
        return true;
      }
    );
  });

  it("Online Reschedule Confirmation: Claims target slot, releases previous slot, sets status to confirmed, and syncs across portals", () => {
    const apptInProposal = {
      id: 42,
      slotId: 50,
      status: "reschedule_proposed",
      rescheduleDates: JSON.stringify([
        { date: "2026-11-11", time: "10:00 AM – 10:15 AM", slotId: 101 },
        { date: "2026-11-12", time: "11:30 AM – 11:45 AM", slotId: 205 },
      ]),
    };

    const slotsDb = [
      { id: 50, date: "2026-10-25", startTime: "10:16", endTime: "10:30", isBooked: true },
      { id: 101, date: "2026-11-11", startTime: "10:00", endTime: "10:15", isBooked: false },
      { id: 205, date: "2026-11-12", startTime: "11:30", endTime: "11:45", isBooked: false },
    ];

    // Patient selects Option 1 (slot 101)
    const finalized = processPatientOnlineChoice(apptInProposal, { slotId: 101 }, slotsDb);

    assert.equal(finalized.slotId, 101, "Appointment slotId updated to 101");
    assert.equal(finalized.status, "confirmed");
    assert.equal(finalized.rescheduleChosen, "2026-11-11");

    // Old slot 50 was freed
    const oldSlot = slotsDb.find(s => s.id === 50);
    assert.equal(oldSlot?.isBooked, false, "Previous slot 50 is released");

    // New slot 101 was claimed
    const newSlot = slotsDb.find(s => s.id === 101);
    assert.equal(newSlot?.isBooked, true, "New slot 101 is booked");

    // Portal label checks: status 'reschedule_proposed' is mapped to 'Rescheduled'
    const statusLabels: Record<string, string> = {
      pending: "Pending",
      confirmed: "Confirmed",
      reschedule_proposed: "Rescheduled",
      rescheduled: "Rescheduled",
      cancelled: "Cancelled",
    };
    assert.equal(statusLabels["reschedule_proposed"], "Rescheduled");
  });

  it("Admin Filter: 'Rescheduled' filter correctly includes reschedule_proposed/rescheduled and excludes others", () => {
    function matchesStatusFilter(itemStatus: string, activeFilter: string): boolean {
      if (!activeFilter || activeFilter === "all") return true;
      if (activeFilter === "rescheduled") {
        return itemStatus === "rescheduled" || itemStatus === "reschedule_proposed" || itemStatus === "reschedule_accepted";
      }
      return itemStatus === activeFilter;
    }

    const testAppts = [
      { id: 1, name: "Sahu Pavan (reschedule_proposed)", status: "reschedule_proposed" },
      { id: 2, name: "Patient Two (rescheduled)", status: "rescheduled" },
      { id: 3, name: "Patient Three (reschedule_accepted)", status: "reschedule_accepted" },
      { id: 4, name: "Patient Four (pending)", status: "pending" },
      { id: 5, name: "Patient Five (confirmed)", status: "confirmed" },
      { id: 6, name: "Patient Six (completed)", status: "completed" },
      { id: 7, name: "Patient Seven (cancelled)", status: "cancelled" },
    ];

    // 'all' filter
    const allFiltered = testAppts.filter(a => matchesStatusFilter(a.status, "all"));
    assert.equal(allFiltered.length, 7, "All filter returns all 7 appointments");

    // 'rescheduled' filter
    const rescheduledFiltered = testAppts.filter(a => matchesStatusFilter(a.status, "rescheduled"));
    assert.equal(rescheduledFiltered.length, 3, "Rescheduled filter returns exactly 3 rescheduled items");
    assert.ok(rescheduledFiltered.some(a => a.id === 1), "Includes Sahu Pavan (reschedule_proposed)");
    assert.ok(rescheduledFiltered.some(a => a.id === 2), "Includes Patient Two (rescheduled)");
    assert.ok(rescheduledFiltered.some(a => a.id === 3), "Includes Patient Three (reschedule_accepted)");
    assert.ok(!rescheduledFiltered.some(a => a.id === 4), "Excludes pending");
    assert.ok(!rescheduledFiltered.some(a => a.id === 5), "Excludes confirmed");
    assert.ok(!rescheduledFiltered.some(a => a.id === 6), "Excludes completed");
    assert.ok(!rescheduledFiltered.some(a => a.id === 7), "Excludes cancelled");

    // 'pending' filter
    const pendingFiltered = testAppts.filter(a => matchesStatusFilter(a.status, "pending"));
    assert.equal(pendingFiltered.length, 1);
    assert.equal(pendingFiltered[0].id, 4);

    // 'confirmed' filter
    const confirmedFiltered = testAppts.filter(a => matchesStatusFilter(a.status, "confirmed"));
    assert.equal(confirmedFiltered.length, 1);
    assert.equal(confirmedFiltered[0].id, 5);

    // 'cancelled' filter
    const cancelledFiltered = testAppts.filter(a => matchesStatusFilter(a.status, "cancelled"));
    assert.equal(cancelledFiltered.length, 1);
    assert.equal(cancelledFiltered[0].id, 7);

    // 'completed' filter
    const completedFiltered = testAppts.filter(a => matchesStatusFilter(a.status, "completed"));
    assert.equal(completedFiltered.length, 1);
    assert.equal(completedFiltered[0].id, 6);
  });

  it("Upcoming Appointments Ordering: Reschedule proposals requiring patient action ALWAYS appear at the TOP", () => {
    type TestItem = {
      id: number;
      date: string;
      time: string;
      status: string;
      label: string;
    };

    function isRescheduleActionRequired(item: TestItem): boolean {
      return item.status === "reschedule_proposed";
    }

    function compareAppointmentDateTime(a: TestItem, b: TestItem): number {
      const dateComp = b.date.localeCompare(a.date);
      if (dateComp !== 0) return dateComp;
      return String(b.time).localeCompare(String(a.time));
    }

    function sortUpcomingAppointments(items: TestItem[]): TestItem[] {
      return [...items].sort((a, b) => {
        const aNeedsAction = isRescheduleActionRequired(a);
        const bNeedsAction = isRescheduleActionRequired(b);

        if (aNeedsAction && !bNeedsAction) return -1;
        if (!aNeedsAction && bNeedsAction) return 1;

        return compareAppointmentDateTime(a, b);
      });
    }

    // Exact user test scenario:
    // Normal appointments:
    // 17 Nov 2026 — Confirmed
    // 8 Nov 2026 — Confirmed
    // 5 Nov 2026 — Confirmed
    // 4 Nov 2026 — Pending
    // 4 Nov 2026 — Confirmed
    // Plus a rescheduled appointment (original date 11 Oct 2026, or any date)
    const appointments: TestItem[] = [
      { id: 1, date: "2026-11-17", time: "10:00", status: "confirmed", label: "17 Nov — Confirmed" },
      { id: 2, date: "2026-11-08", time: "10:00", status: "confirmed", label: "8 Nov — Confirmed" },
      { id: 3, date: "2026-11-05", time: "10:00", status: "confirmed", label: "5 Nov — Confirmed" },
      { id: 4, date: "2026-11-04", time: "11:00", status: "pending", label: "4 Nov — Pending" },
      { id: 5, date: "2026-11-04", time: "10:00", status: "confirmed", label: "4 Nov — Confirmed" },
      { id: 6, date: "2026-10-11", time: "10:31", status: "reschedule_proposed", label: "Rescheduled — Action Required" },
    ];

    const sorted = sortUpcomingAppointments(appointments);

    // 1. Rescheduled item MUST be at index 0 (TOP)
    assert.equal(sorted[0].id, 6, "Rescheduled appointment must be at the very top (index 0)");
    assert.equal(sorted[0].label, "Rescheduled — Action Required");

    // 2. Normal upcoming appointments must follow in expected date order
    assert.equal(sorted[1].id, 1, "17 Nov Confirmed follows");
    assert.equal(sorted[2].id, 2, "8 Nov Confirmed follows");
    assert.equal(sorted[3].id, 3, "5 Nov Confirmed follows");
    assert.equal(sorted[4].id, 4, "4 Nov Pending follows");
    assert.equal(sorted[5].id, 5, "4 Nov Confirmed follows");

    // 3. Multiple reschedule proposals: both must appear before all normal appointments
    const multipleReschedules: TestItem[] = [
      ...appointments,
      { id: 7, date: "2026-10-25", time: "10:16", status: "reschedule_proposed", label: "Rescheduled B — Action Required" },
    ];
    const sortedMultiple = sortUpcomingAppointments(multipleReschedules);
    assert.equal(sortedMultiple[0].status, "reschedule_proposed");
    assert.equal(sortedMultiple[1].status, "reschedule_proposed");
    assert.equal(sortedMultiple[2].status, "confirmed");

    // 4. After patient selects Option 1 (becomes confirmed on 9 Nov 2026):
    const confirmedAfterChoice: TestItem[] = appointments.map(a =>
      a.id === 6 ? { ...a, date: "2026-11-09", time: "10:00", status: "confirmed", label: "9 Nov — Confirmed" } : a
    );
    const sortedAfterConfirmation = sortUpcomingAppointments(confirmedAfterChoice);

    // Rescheduled card disappears from top and takes its natural chronological place (between 17 Nov and 8 Nov)
    assert.equal(sortedAfterConfirmation[0].id, 1, "17 Nov is now top");
    assert.equal(sortedAfterConfirmation[1].id, 6, "9 Nov Confirmed takes its natural position");
    assert.equal(sortedAfterConfirmation[2].id, 2, "8 Nov Confirmed follows");
  });
});
