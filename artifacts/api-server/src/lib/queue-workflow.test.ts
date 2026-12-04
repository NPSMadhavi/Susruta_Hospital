import test from "node:test";
import assert from "node:assert/strict";

type PaymentStatus = "unpaid" | "paid";
type AppointmentStatus = "pending" | "arrived" | "in_queue" | "in_progress" | "completed" | "cancelled";

interface SimAppt {
  id: number;
  patientName: string;
  date: string;
  sessionName: "morning" | "evening";
  paymentStatus: PaymentStatus;
  paymentMode: "cash" | "upi" | null;
  status: AppointmentStatus;
  tokenNumber: number | null;
  queuePosition: number | null;
  queueEnteredAt: number | null;
  arrivedAt: number | null;
  paidAt: number | null;
  sentToDoctorAt: number | null;
  completedAt: number | null;
}

class QueueWorkflowSimulator {
  private appts: SimAppt[] = [];
  private nextId = 1;
  private clock = 1000;

  registerOffline(input: {
    patientName: string;
    date: string;
    today: string;
    sessionName: "morning" | "evening";
    paid: boolean;
    mode?: "cash" | "upi";
  }): SimAppt {
    const isToday = input.date === input.today;
    const now = ++this.clock;
    const status: AppointmentStatus = input.paid && isToday ? "in_queue" : "pending";
    const queuePosition =
      input.paid && isToday ? this.nextQueuePos(input.date, input.sessionName) : null;
    const tokenNumber = input.paid ? this.nextTokenForDate(input.date) : null;

    const appt: SimAppt = {
      id: this.nextId++,
      patientName: input.patientName,
      date: input.date,
      sessionName: input.sessionName,
      paymentStatus: input.paid ? "paid" : "unpaid",
      paymentMode: input.paid ? input.mode || "upi" : null,
      status,
      tokenNumber,
      queuePosition,
      queueEnteredAt: input.paid && isToday ? now : null,
      arrivedAt: input.paid && isToday ? now : null,
      paidAt: input.paid ? now : null,
      sentToDoctorAt: null,
      completedAt: null,
    };
    this.appts.push(appt);
    return appt;
  }

  markArrived(id: number): SimAppt {
    const appt = this.mustGet(id);
    if (appt.status === "arrived") return appt;
    if (appt.status !== "pending") {
      throw new Error(`Cannot mark arrived from ${appt.status}`);
    }
    appt.status = "arrived";
    appt.arrivedAt = ++this.clock;
    return appt;
  }

  reschedule(id: number, newDate: string, newSession: "morning" | "evening"): SimAppt {
    const appt = this.mustGet(id);
    if (appt.status !== "pending") {
      throw new Error(`Only pending appointments can be rescheduled`);
    }
    appt.date = newDate;
    appt.sessionName = newSession;
    return appt;
  }

  cancel(id: number): SimAppt {
    const appt = this.mustGet(id);
    if (appt.status === "completed") throw new Error("Cannot cancel completed");
    appt.status = "cancelled";
    return appt;
  }

  markAsPaid(id: number, today: string, mode: "cash" | "upi"): SimAppt {
    const appt = this.mustGet(id);
    if (appt.status === "cancelled" || appt.status === "completed") {
      throw new Error(`Cannot pay ${appt.status} appointment`);
    }
    if (appt.paymentStatus === "paid") {
      return appt; // idempotent, no duplicate token
    }
    const now = ++this.clock;
    const isTodayOrPast = appt.date <= today;
    appt.paymentStatus = "paid";
    appt.paymentMode = mode;
    appt.paidAt = now;
    if (!appt.tokenNumber) {
      appt.tokenNumber = this.nextTokenForDate(appt.date);
    }
    if (isTodayOrPast) {
      appt.status = "in_queue";
      appt.arrivedAt = appt.arrivedAt ?? now;
      appt.queueEnteredAt = now;
      appt.queuePosition = this.nextQueuePos(appt.date, appt.sessionName);
    } else {
      appt.status = "pending";
    }
    return appt;
  }

  addToQueue(id: number, today: string): SimAppt {
    const appt = this.mustGet(id);
    if (appt.date > today) {
      throw new Error("Future appointments cannot enter today's queue");
    }
    if (appt.paymentStatus !== "paid") {
      throw new Error("Payment required before adding to queue");
    }
    if (appt.status === "in_progress") {
      throw new Error("Already in progress");
    }
    if (appt.status === "cancelled" || appt.status === "completed") {
      throw new Error(`Invalid status ${appt.status}`);
    }
    if (appt.status === "in_queue") {
      return appt; // idempotent
    }
    const now = ++this.clock;
    appt.status = "in_queue";
    appt.queueEnteredAt = now;
    appt.queuePosition = this.nextQueuePos(appt.date, appt.sessionName);
    return appt;
  }

  sendToDoctor(id: number, today: string): SimAppt {
    const appt = this.mustGet(id);
    if (appt.date > today) {
      throw new Error("Future appointments cannot be sent to doctor");
    }
    if (appt.paymentStatus !== "paid") {
      throw new Error("Payment required");
    }
    if (appt.status === "in_progress") {
      throw new Error("Already sent to doctor");
    }
    if (appt.status !== "in_queue") {
      throw new Error("Must be in_queue");
    }
    appt.status = "in_progress";
    appt.sentToDoctorAt = ++this.clock;
    return appt;
  }

  visitCompleted(id: number): SimAppt {
    const appt = this.mustGet(id);
    if (appt.status === "completed") return appt;
    if (appt.status !== "in_progress") {
      throw new Error("Only in_progress appointments can be completed");
    }
    appt.status = "completed";
    appt.completedAt = ++this.clock;
    return appt;
  }

  getTodayQueue(today: string): SimAppt[] {
    return this.appts
      .filter((a) => a.date === today && a.status === "in_queue")
      .sort((a, b) => (a.queuePosition ?? 999) - (b.queuePosition ?? 999));
  }

  getDoctorVisible(): SimAppt[] {
    return this.appts.filter((a) => a.status === "in_progress" || a.status === "completed");
  }

  private mustGet(id: number): SimAppt {
    const found = this.appts.find((a) => a.id === id);
    if (!found) throw new Error(`Not found: ${id}`);
    return found;
  }

  private nextTokenForDate(date: string): number {
    const max = this.appts
      .filter((a) => a.date === date && a.tokenNumber !== null)
      .reduce((m, a) => Math.max(m, a.tokenNumber!), 0);
    return max + 1;
  }

  private nextQueuePos(date: string, sessionName: "morning" | "evening"): number {
    const max = this.appts
      .filter((a) => a.date === date && a.sessionName === sessionName && a.queuePosition !== null)
      .reduce((m, a) => Math.max(m, a.queuePosition!), 0);
    return max + 1;
  }
}

test("Test 1: Same-day unpaid booking full lifecycle (Pending -> Arrived -> Paid -> In Queue -> In Progress -> Completed)", () => {
  const sim = new QueueWorkflowSimulator();
  const today = "2026-12-03";

  const a = sim.registerOffline({
    patientName: "Patient A",
    date: today,
    today,
    sessionName: "morning",
    paid: false,
  });
  assert.equal(a.paymentStatus, "unpaid");
  assert.equal(a.status, "pending");
  assert.equal(a.tokenNumber, null);
  assert.equal(sim.getDoctorVisible().length, 0);

  sim.markArrived(a.id);
  assert.equal(a.status, "arrived");
  assert.equal(a.tokenNumber, null);
  assert.equal(sim.getTodayQueue(today).length, 0);

  sim.markAsPaid(a.id, today, "upi");
  assert.equal(a.paymentStatus, "paid");
  assert.equal(a.status, "in_queue");
  assert.equal(a.tokenNumber, 1);
  assert.equal(a.queuePosition, 1);

  sim.sendToDoctor(a.id, today);
  assert.equal(a.status, "in_progress");
  assert.equal(sim.getDoctorVisible().length, 1);

  sim.visitCompleted(a.id);
  assert.equal(a.status, "completed");
});

test("Test 2: Same-day immediate payment enters In Queue directly", () => {
  const sim = new QueueWorkflowSimulator();
  const today = "2026-12-02";

  const a = sim.registerOffline({
    patientName: "Patient B",
    date: today,
    today,
    sessionName: "morning",
    paid: true,
    mode: "cash",
  });
  assert.equal(a.paymentStatus, "paid");
  assert.equal(a.status, "in_queue");

  sim.sendToDoctor(a.id, today);
  sim.visitCompleted(a.id);
  assert.equal(a.status, "completed");
});

test("Test 3: Advance booking with immediate payment stays Pending until arrival date", () => {
  const sim = new QueueWorkflowSimulator();
  const regDay = "2026-12-03";
  const apptDay = "2026-12-05";

  const a = sim.registerOffline({
    patientName: "Advance Paid",
    date: apptDay,
    today: regDay,
    sessionName: "evening",
    paid: true,
    mode: "upi",
  });
  assert.equal(a.paymentStatus, "paid");
  assert.equal(a.status, "pending");
  assert.equal(a.tokenNumber, 1);
  assert.equal(sim.getTodayQueue(regDay).length, 0);
  assert.throws(() => sim.addToQueue(a.id, regDay));
  assert.throws(() => sim.sendToDoctor(a.id, regDay));

  // On 5 December, patient arrives and is added to queue
  sim.markArrived(a.id);
  assert.equal(a.status, "arrived");
  sim.addToQueue(a.id, apptDay);
  assert.equal(a.status, "in_queue");
  sim.sendToDoctor(a.id, apptDay);
  assert.equal(a.status, "in_progress");
  sim.visitCompleted(a.id);
  assert.equal(a.status, "completed");
});

test("Test 4: Advance booking with pending payment does not auto-enter queue on payment", () => {
  const sim = new QueueWorkflowSimulator();
  const regDay = "2026-12-03";
  const apptDay = "2026-12-05";

  const a = sim.registerOffline({
    patientName: "Advance Unpaid",
    date: apptDay,
    today: regDay,
    sessionName: "morning",
    paid: false,
  });
  assert.equal(a.paymentStatus, "unpaid");
  assert.equal(a.status, "pending");
  assert.equal(a.tokenNumber, null);

  // Payment collected before appointment date -> Pending (paid), NOT in queue
  sim.markAsPaid(a.id, regDay, "cash");
  assert.equal(a.paymentStatus, "paid");
  assert.equal(a.status, "pending");
  assert.equal(a.tokenNumber, 1);
  assert.equal(a.queuePosition, null);

  // On appointment date, Admin marks Arrived -> adds to queue -> sends to doctor -> completes
  sim.markArrived(a.id);
  sim.addToQueue(a.id, apptDay);
  assert.equal(a.status, "in_queue");
  sim.sendToDoctor(a.id, apptDay);
  sim.visitCompleted(a.id);
  assert.equal(a.status, "completed");
});

test("Test 5: Multiple patients maintain independent statuses and queue order", () => {
  const sim = new QueueWorkflowSimulator();
  const today = "2026-12-02";

  const p1 = sim.registerOffline({ patientName: "P1", date: today, today, sessionName: "morning", paid: true });
  const p2 = sim.registerOffline({ patientName: "P2", date: today, today, sessionName: "morning", paid: true });
  const p3 = sim.registerOffline({ patientName: "P3", date: today, today, sessionName: "morning", paid: true });
  const p4 = sim.registerOffline({ patientName: "P4", date: today, today, sessionName: "morning", paid: true });

  sim.sendToDoctor(p1.id, today);
  assert.equal(p1.status, "in_progress");
  assert.deepEqual(
    sim.getTodayQueue(today).map((x) => x.patientName),
    ["P2", "P3", "P4"]
  );

  // Send P2 without affecting P1, P3, P4
  sim.sendToDoctor(p2.id, today);
  assert.equal(p1.status, "in_progress");
  assert.equal(p2.status, "in_progress");
  assert.equal(p3.status, "in_queue");
  assert.equal(p4.status, "in_queue");

  sim.visitCompleted(p1.id);
  assert.equal(p1.status, "completed");
  assert.equal(p2.status, "in_progress");
  assert.deepEqual(
    sim.getTodayQueue(today).map((x) => [x.patientName, x.queuePosition]),
    [
      ["P3", 3],
      ["P4", 4],
    ]
  );
});

test("Test 6: Duplicate actions are idempotent or rejected safely", () => {
  const sim = new QueueWorkflowSimulator();
  const today = "2026-12-02";

  const a = sim.registerOffline({
    patientName: "Dup Test",
    date: today,
    today,
    sessionName: "morning",
    paid: false,
  });

  // Cannot complete before in_progress
  assert.throws(() => sim.visitCompleted(a.id));

  // Double Mark as Paid is idempotent and preserves original paidAt & queuePosition
  const paid1 = sim.markAsPaid(a.id, today, "upi");
  const originalPaidAt = paid1.paidAt;
  const originalPos = paid1.queuePosition;
  const paid2 = sim.markAsPaid(a.id, today, "cash");
  assert.equal(paid2.paidAt, originalPaidAt);
  assert.equal(paid2.queuePosition, originalPos);

  // Double Send to Doctor rejects second send
  sim.sendToDoctor(a.id, today);
  assert.throws(() => sim.sendToDoctor(a.id, today));
});

test("Test 7: Reschedule and Cancel from Pending", () => {
  const sim = new QueueWorkflowSimulator();
  const today = "2026-12-03";
  const nextDay = "2026-12-04";

  const a = sim.registerOffline({
    patientName: "Reschedule Patient",
    date: today,
    today,
    sessionName: "morning",
    paid: false,
  });
  sim.reschedule(a.id, nextDay, "evening");
  assert.equal(a.date, nextDay);
  assert.equal(a.sessionName, "evening");
  assert.equal(a.status, "pending");
  assert.equal(a.tokenNumber, null);

  sim.cancel(a.id);
  assert.equal(a.status, "cancelled");
  assert.throws(() => sim.markAsPaid(a.id, nextDay, "upi"));
});

test("Test 8: Session-time-based Evening queue activation + rolling 3-patient queue", () => {
  const MAX_QUEUE = 3;
  const MORNING_END_MINUTES = 13 * 60 + 30; // 1:30 PM IST
  interface QAppt {
    id: number;
    session: "morning" | "evening";
    token: number;
    paid: boolean;
    status: "pending" | "arrived" | "in_queue" | "in_progress" | "completed" | "cancelled";
  }

  let currentMinutes = 11 * 60; // 11:00 AM IST
  const rows: QAppt[] = [];

  const promote = (session: "morning" | "evening") => {
    if (session === "evening" && currentMinutes < MORNING_END_MINUTES) return;
    const sessRows = rows.filter((r) => r.session === session);
    let inQ = sessRows.filter((r) => r.status === "in_queue").length;
    const waiting = sessRows
      .filter((r) => r.paid && r.status === "arrived")
      .sort((a, b) => a.token - b.token);
    for (const w of waiting) {
      if (inQ >= MAX_QUEUE) break;
      w.status = "in_queue";
      inQ += 1;
    }
  };

  // Register & pay 4 morning patients and 4 evening patients at 11:00 AM
  for (let i = 1; i <= 4; i++) {
    rows.push({ id: i, session: "morning", token: i, paid: true, status: "arrived" });
    promote("morning");
  }
  for (let i = 5; i <= 8; i++) {
    rows.push({ id: i, session: "evening", token: i, paid: true, status: "arrived" });
    promote("evening");
  }

  // Morning has first 3 in queue, 4th waiting; Evening MUST remain waiting (0 in_queue)
  assert.deepEqual(
    rows.filter((r) => r.session === "morning" && r.status === "in_queue").map((r) => r.token),
    [1, 2, 3]
  );
  assert.deepEqual(
    rows.filter((r) => r.session === "evening" && r.status === "in_queue").map((r) => r.token),
    []
  );

  // Even if ALL morning patients complete at 12:30 PM (before 1:30 PM), Evening MUST NOT activate early!
  currentMinutes = 12 * 60 + 30;
  for (const tok of [1, 2, 3, 4]) {
    rows.find((r) => r.token === tok)!.status = "completed";
    promote("morning");
    promote("evening");
  }
  assert.deepEqual(
    rows.filter((r) => r.session === "evening" && r.status === "in_queue").map((r) => r.token),
    []
  );

  // At 1:30 PM (Morning session end time crossed), Evening queue activates automatically with first 3 (5, 6, 7)!
  currentMinutes = 13 * 60 + 30;
  promote("evening");
  assert.deepEqual(
    rows.filter((r) => r.session === "evening" && r.status === "in_queue").map((r) => r.token),
    [5, 6, 7]
  );
  assert.deepEqual(
    rows.filter((r) => r.session === "evening" && r.status === "arrived").map((r) => r.token),
    [8]
  );

  // Send evening 5 to doctor -> 8 promoted automatically
  rows.find((r) => r.token === 5)!.status = "in_progress";
  promote("evening");
  assert.deepEqual(
    rows.filter((r) => r.session === "evening" && r.status === "in_queue").map((r) => r.token),
    [6, 7, 8]
  );
});
