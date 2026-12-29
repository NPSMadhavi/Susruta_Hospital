import test from "node:test";
import assert from "node:assert/strict";
import { normalizeDonationMessage, matchesDonationSubmission } from "./donation-submission";

test("optional donation messages remain plain text and have a bounded size", () => {
  assert.equal(normalizeDonationMessage(undefined), null);
  assert.equal(normalizeDonationMessage("   "), null);
  assert.equal(normalizeDonationMessage("  ధన్యవాదాలు  "), "ధన్యవాదాలు");
  assert.equal(normalizeDonationMessage("<b>Thanks</b>"), "<b>Thanks</b>");
  assert.equal(normalizeDonationMessage("a".repeat(1000))?.length, 1000);
  assert.throws(() => normalizeDonationMessage("a".repeat(1001)));
  assert.throws(() => normalizeDonationMessage({ message: "not a string" }));
});

test("idempotent replay must match the original amount, reference, appointment and message", () => {
  const original = { amount: "725.50", lastSixDigits: "012345", appointmentId: 42, message: "Thanks" };
  assert.equal(matchesDonationSubmission(original, { ...original, amount: "725.5" }), true);
  for (const change of [{ amount: "726" }, { lastSixDigits: "112345" }, { appointmentId: null }, { message: null }])
    assert.equal(matchesDonationSubmission(original, { ...original, ...change }), false);
});
