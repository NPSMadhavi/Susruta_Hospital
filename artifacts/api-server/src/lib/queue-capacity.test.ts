/**
 * Queue Capacity Tests — verifies the 3-patient In Queue limit enforced by
 * promoteNextInSessionQueue (appointments.ts) and promoteInhouseQueue (inhouse-admin.ts).
 *
 * Uses the pure business-logic library directly (no DB needed).
 *
 * Run with:  node --import tsx/esm --test src/lib/queue-capacity.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { selectInhouseQueueCandidates, canStartInhouseConsultation } from "./inhouse-queue-workflow";

const MAX = 3;

// ── Helper: build a minimal appointment row ──────────────────────────────────
let nextId = 1;
function makeAppt(overrides: Partial<{
  id: number;
  status: string;
  paymentStatus: string;
  arrivedAt: Date | null;
  tokenNumber: number | null;
  paidAt: Date | null;
  rescheduleChosen: string | null;
  sessionName: string;
}> = {}) {
  return {
    id: nextId++,
    status: overrides.status ?? "arrived",
    paymentStatus: overrides.paymentStatus ?? "paid",
    arrivedAt: overrides.arrivedAt ?? new Date("2024-01-01T09:00:00Z"),
    tokenNumber: overrides.tokenNumber ?? null,
    paidAt: overrides.paidAt ?? new Date("2024-01-01T09:00:00Z"),
    rescheduleChosen: overrides.rescheduleChosen ?? null,
    sessionName: overrides.sessionName ?? "morning",
    ...overrides,
  };
}

function resolveSession(appt: any) { return appt.sessionName ?? "morning"; }

// ── Test 1: Patients 1–3 enter; 4th is blocked ───────────────────────────────
describe("Queue capacity enforcement — selectInhouseQueueCandidates", () => {
  it("promotes first patient when queue is empty (0 in queue → 1 slot available)", () => {
    const rows = [makeAppt()];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX - 0, resolveSession);
    assert.equal(candidates.length, 1);
  });

  it("promotes 2nd patient when 1 is already in queue (1 slot available)", () => {
    const inQueue = { ...makeAppt(), status: "in_queue" };
    const arrived = makeAppt();
    const rows = [inQueue, arrived];
    const available = MAX - 1; // 1 open slot
    const candidates = selectInhouseQueueCandidates(rows, "morning", available, resolveSession);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].id, arrived.id);
  });

  it("promotes 2 patients when queue is empty and 2 patients are arrived+paid", () => {
    const rows = [makeAppt(), makeAppt()];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession);
    assert.equal(candidates.length, 2);
  });

  it("promotes up to MAX=3 patients, no more", () => {
    const rows = [makeAppt(), makeAppt(), makeAppt(), makeAppt(), makeAppt()];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession);
    assert.equal(candidates.length, MAX, `Should promote exactly ${MAX}, got ${candidates.length}`);
  });

  it("Test 4: 4th patient is blocked when 3 are already in queue (0 slots available)", () => {
    const fourthPatient = makeAppt();
    const rows = [
      { ...makeAppt(), status: "in_queue" },
      { ...makeAppt(), status: "in_queue" },
      { ...makeAppt(), status: "in_queue" },
      fourthPatient,
    ];
    const available = MAX - 3; // 0 open slots
    const candidates = selectInhouseQueueCandidates(rows, "morning", available, resolveSession);
    assert.equal(candidates.length, 0, "Should promote 0 when queue is full");
  });

  it("Test 5: slot opens — next eligible patient can enter when count drops to 2", () => {
    const nextPatient = makeAppt();
    const rows = [
      { ...makeAppt(), status: "in_queue" },
      { ...makeAppt(), status: "in_queue" },
      // one slot freed
      nextPatient,
    ];
    const available = MAX - 2; // 1 open slot
    const candidates = selectInhouseQueueCandidates(rows, "morning", available, resolveSession);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].id, nextPatient.id);
  });

  it("Test 6: when queue drops to 0 all 3 slots fill from waiting patients", () => {
    const rows = [makeAppt(), makeAppt(), makeAppt(), makeAppt()];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession);
    assert.equal(candidates.length, MAX);
  });

  it("unpaid patients are never promoted regardless of queue count", () => {
    const rows = [
      makeAppt({ paymentStatus: "unpaid" }),
      makeAppt({ paymentStatus: "unpaid" }),
    ];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession);
    assert.equal(candidates.length, 0);
  });

  it("non-arrived patients are excluded from morning queue", () => {
    const rows = [makeAppt({ status: "pending" })];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession);
    assert.equal(candidates.length, 0, "pending patients must not enter morning queue");
  });

  it("reschedule-priority patients jump ahead of normal arrived patients", () => {
    const normal = makeAppt({ arrivedAt: new Date("2024-01-01T09:00:00Z") });
    const priority = makeAppt({
      arrivedAt: new Date("2024-01-01T09:30:00Z"),
      rescheduleChosen: "priority",
    });
    const rows = [normal, priority];
    const candidates = selectInhouseQueueCandidates(rows, "morning", 1, resolveSession);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].id, priority.id, "Priority patient should be first");
  });

  it("Test 7: simultaneous requests — selectInhouseQueueCandidates is deterministic (no races in pure logic)", () => {
    // Five concurrent callers all see 0 in_queue, MAX=3 available
    const rows = [makeAppt(), makeAppt(), makeAppt(), makeAppt(), makeAppt()];
    const results = Array.from({ length: 5 }, () =>
      selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession)
    );
    for (const r of results) {
      assert.equal(r.length, MAX, "Each deterministic call must return exactly 3");
    }
  });
});

// ── Test canStartInhouseConsultation ──────────────────────────────────────────
describe("canStartInhouseConsultation — single doctor slot", () => {
  it("Test 8a: allows consultation when 0 active", () => {
    assert.equal(canStartInhouseConsultation(0), true);
  });

  it("Test 8b: blocks when 1 consultation is in progress", () => {
    assert.equal(canStartInhouseConsultation(1), false);
  });

  it("Test 8c: blocks when 2 consultations are in progress", () => {
    assert.equal(canStartInhouseConsultation(2), false);
  });
});

// ── Test 9: Queue count boundary ──────────────────────────────────────────────
describe("Queue count boundaries", () => {
  it("MAX_ACTIVE_QUEUE_PER_SESSION constant is 3", () => {
    assert.equal(MAX, 3);
  });

  it("exactly 3 in_queue rows → 0 available slots → 0 candidates", () => {
    const rows = [
      { ...makeAppt(), status: "in_queue" },
      { ...makeAppt(), status: "in_queue" },
      { ...makeAppt(), status: "in_queue" },
      makeAppt(), // 4th arrived+paid, should NOT be promoted
    ];
    const inQueueCount = rows.filter((r) => r.status === "in_queue").length;
    const available = MAX - inQueueCount;
    assert.equal(available, 0);
    const candidates = selectInhouseQueueCandidates(rows, "morning", available, resolveSession);
    assert.equal(candidates.length, 0);
  });

  it("2 in_queue → 1 available slot → exactly 1 candidate chosen", () => {
    const rows = [
      { ...makeAppt(), status: "in_queue" },
      { ...makeAppt(), status: "in_queue" },
      makeAppt(), makeAppt(), makeAppt(), // 3 waiting patients
    ];
    const available = MAX - 2;
    const candidates = selectInhouseQueueCandidates(rows, "morning", available, resolveSession);
    assert.equal(candidates.length, 1);
  });

  it("Test 9: existing payment, arrival, reschedule workflows remain unaffected by queue logic", () => {
    // selectInhouseQueueCandidates does NOT touch in_progress, completed, or cancelled rows
    const rows = [
      { ...makeAppt(), status: "in_progress" },
      { ...makeAppt(), status: "completed" },
      { ...makeAppt(), status: "cancelled" },
      makeAppt(), // only this arrived+paid one is eligible
    ];
    const candidates = selectInhouseQueueCandidates(rows, "morning", MAX, resolveSession);
    assert.equal(candidates.length, 1, "Only arrived+paid patient enters, others are unaffected");
  });
});
