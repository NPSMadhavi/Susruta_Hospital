import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  canStartInhouseConsultation,
  selectInhouseQueueCandidates,
  type InhouseQueueCandidate,
} from "./inhouse-queue-workflow";

type Candidate = InhouseQueueCandidate & { sessionName: "morning" | "evening" };
const row = (overrides: Partial<Candidate> & Pick<Candidate, "id">): Candidate => ({
  status: "arrived",
  paymentStatus: "paid",
  arrivedAt: new Date("2026-12-04T04:00:00Z"),
  createdAt: new Date("2026-12-03T10:00:00Z"),
  rescheduleChosen: null,
  sessionName: "morning",
  ...overrides,
});

describe("InHouseAdmin queue rules", () => {
  it("queues a paid arrived patient when a queue position is open", () => {
    const patient = row({ id: 10 });
    const selected = selectInhouseQueueCandidates([patient], "morning", 1, (candidate) => candidate.sessionName);
    assert.deepEqual(selected.map((candidate) => candidate.id), [10]);
  });

  it("keeps an unpaid arrived patient out of the queue", () => {
    const patient = row({ id: 11, paymentStatus: "unpaid" });
    const selected = selectInhouseQueueCandidates([patient], "morning", 3, (candidate) => candidate.sessionName);
    assert.deepEqual(selected, []);
    assert.equal(patient.status, "arrived");
  });

  it("keeps arrived patients in Arrived while the queue is full and refills by reschedule priority", () => {
    const regular = row({ id: 12 });
    const rescheduled = row({ id: 13, rescheduleChosen: "priority" });
    const candidates = [regular, rescheduled];
    assert.deepEqual(selectInhouseQueueCandidates(candidates, "morning", 0, (candidate) => candidate.sessionName), []);
    assert.equal(rescheduled.status, "arrived");

    const refilled = selectInhouseQueueCandidates(candidates, "morning", 1, (candidate) => candidate.sessionName);
    assert.deepEqual(refilled.map((candidate) => candidate.id), [13]);
  });

  it("prioritizes arrived rescheduled patients and excludes unpaid, unarrived, pending, and other-session patients", () => {
    const candidates = [
      row({ id: 1, arrivedAt: new Date("2026-12-04T03:00:00Z") }),
      row({ id: 2, rescheduleChosen: "priority", arrivedAt: new Date("2026-12-04T04:30:00Z") }),
      row({ id: 3, rescheduleChosen: "priority", paymentStatus: "unpaid" }),
      row({ id: 4, arrivedAt: null }),
      row({ id: 5, sessionName: "evening" }),
      row({ id: 6, status: "pending" }),
    ];

    const selected = selectInhouseQueueCandidates(candidates, "morning", 3, (candidate) => candidate.sessionName);
    assert.deepEqual(selected.map((candidate) => candidate.id), [2, 1]);
  });

  it("caps queue allocation to the available slots and preserves consistent arrival order", () => {
    const candidates = [
      row({ id: 3, arrivedAt: new Date("2026-12-04T04:03:00Z") }),
      row({ id: 2, arrivedAt: new Date("2026-12-04T04:02:00Z") }),
      row({ id: 1, arrivedAt: new Date("2026-12-04T04:01:00Z") }),
      row({ id: 4, arrivedAt: new Date("2026-12-04T04:04:00Z") }),
    ];

    const selected = selectInhouseQueueCandidates(candidates, "morning", 3, (candidate) => candidate.sessionName);
    assert.deepEqual(selected.map((candidate) => candidate.id), [1, 2, 3]);
    assert.deepEqual(selectInhouseQueueCandidates(candidates, "morning", 0, (candidate) => candidate.sessionName), []);
  });

  it("allows only one active In Progress consultation", () => {
    assert.equal(canStartInhouseConsultation(0), true);
    assert.equal(canStartInhouseConsultation(1), false);
    assert.equal(canStartInhouseConsultation(2), false);
  });
});
