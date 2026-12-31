import test from "node:test";
import assert from "node:assert/strict";
import { selectPatientOnlineTimings } from "./online-session-timings";

test("uses Admin session range for TIME_BASED online consultations instead of allocated slot", () => {
  const res = selectPatientOnlineTimings(
    { sessionId: 10, startTime: "11:31", endTime: "11:45" },
    { startTime: "10:00", endTime: "16:00", schedulingType: "TIME_BASED" },
    "TIME_BASED",
  );

  assert.equal(res.isTimeBasedSession, true);
  assert.equal(res.startTime, "10:00");
  assert.equal(res.endTime, "16:00");
  assert.equal(res.formattedRange, "10:00 AM – 4:00 PM");
});

test("preserves individual slot timing for SLOT_BASED and TOKEN_BASED consultations", () => {
  const slotBased = selectPatientOnlineTimings(
    { sessionId: 10, startTime: "11:31", endTime: "11:45" },
    { startTime: "10:00", endTime: "16:00", schedulingType: "SLOT_BASED" },
    "SLOT_BASED",
  );
  assert.equal(slotBased.isTimeBasedSession, false);
  assert.equal(slotBased.formattedRange, "11:31 AM – 11:45 AM");

  const tokenBased = selectPatientOnlineTimings(
    { sessionId: 10, startTime: "10:00", endTime: "10:15" },
    { startTime: "10:00", endTime: "16:00", schedulingType: "TOKEN_BASED" },
    "TOKEN_BASED",
  );
  assert.equal(tokenBased.isTimeBasedSession, false);
  assert.equal(tokenBased.formattedRange, "10:00 AM – 10:15 AM");
});
