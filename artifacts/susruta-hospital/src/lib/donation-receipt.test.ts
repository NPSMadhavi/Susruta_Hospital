import test from "node:test";
import assert from "node:assert/strict";
import { isVerifiedDonation, parseDonationRecord } from "./donation-receipt";

const record = { id: 82, amount: "725.50", lastSixDigits: "012345", patientCode: "PT042",
  createdAt: "2026-10-21T08:25:00Z", message: "With gratitude", status: "pending" };

test("a donation claim, reference suffix or generic success never proves payment", () => {
  for (const status of ["pending", "paid", "success", "confirmed", "", "VERIFIED"])
    assert.equal(isVerifiedDonation({ status }), false);
  assert.equal(isVerifiedDonation({ status: "verified" }), true);
  assert.equal(parseDonationRecord({ success: true }), null);
  assert.equal(parseDonationRecord({ ...record, status: undefined })?.status, "pending");
});

test("summary uses the returned patient, amount, reference, date and message without sample fallbacks", () => {
  const parsed = parseDonationRecord(record)!;
  assert.equal(parsed.patientCode, record.patientCode);
  assert.equal(Number(parsed.amount), 725.5);
  assert.equal(parsed.lastSixDigits, "012345");
  assert.equal(parsed.createdAt, record.createdAt);
  assert.equal(parsed.message, record.message);
  const missing = parseDonationRecord({ ...record, patientCode: null, message: null, createdAt: "invalid" })!;
  assert.equal(missing.patientCode, null);
  assert.equal(missing.message, null);
  assert.equal(missing.createdAt, null);
});

test("malformed records cannot advance to a payment summary", () => {
  for (const bad of [null, {}, { ...record, id: 0 }, { ...record, amount: "NaN" },
    { ...record, amount: "100000.01" }, { ...record, lastSixDigits: "ABC123" }])
    assert.equal(parseDonationRecord(bad), null);
});
