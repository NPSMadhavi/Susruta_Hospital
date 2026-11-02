import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatToken, computeNextDailyToken } from "./token-utils";

describe("Susruta Hospital Token Number Workflow Unit Tests", () => {
  it("1. Strips legacy 'T' prefix and zero-pads tokens to 3 digits", () => {
    assert.equal(formatToken("T001"), "001");
    assert.equal(formatToken("T002"), "002");
    assert.equal(formatToken("T025"), "025");
    assert.equal(formatToken("T100"), "100");
    assert.equal(formatToken("t007"), "007");
    assert.equal(formatToken("t99"), "099");
  });

  it("2. Normalizes numbers and unpadded strings to 3 digits", () => {
    assert.equal(formatToken(1), "001");
    assert.equal(formatToken("1"), "001");
    assert.equal(formatToken("25"), "025");
    assert.equal(formatToken(25), "025");
    assert.equal(formatToken("100"), "100");
    assert.equal(formatToken(100), "100");
    assert.equal(formatToken("001"), "001");
    assert.equal(formatToken("025"), "025");
  });

  it("3. Handles null, undefined, and empty string safely", () => {
    assert.equal(formatToken(null), "");
    assert.equal(formatToken(undefined), "");
    assert.equal(formatToken(""), "");
  });

  it("4. computeNextDailyToken returns '001' for first appointment of the day", () => {
    const existing: Array<{ notes?: string | null }> = [];
    const next = computeNextDailyToken(existing);
    assert.equal(next, "001");
  });

  it("5. computeNextDailyToken increments sequentially with numeric tokens", () => {
    const existing = [
      { notes: JSON.stringify({ token: "001" }) },
      { notes: JSON.stringify({ token: "002" }) },
    ];
    const next = computeNextDailyToken(existing);
    assert.equal(next, "003");
  });

  it("6. computeNextDailyToken correctly parses legacy 'T' tokens and outputs numeric-only token", () => {
    const existing = [
      { notes: JSON.stringify({ token: "T001" }) },
      { notes: JSON.stringify({ token: "T002" }) },
      { notes: JSON.stringify({ token: "T003" }) },
    ];
    const next = computeNextDailyToken(existing);
    assert.equal(next, "004");
  });

  it("7. computeNextDailyToken handles mixed legacy and numeric tokens", () => {
    const existing = [
      { notes: JSON.stringify({ token: "T001" }) },
      { notes: JSON.stringify({ token: "002" }) },
      { notes: JSON.stringify({ token: "T024" }) },
    ];
    const next = computeNextDailyToken(existing);
    assert.equal(next, "025");
  });

  it("8. computeNextDailyToken throws when 500 limit reached", () => {
    const existing = [
      { notes: JSON.stringify({ token: "500" }) },
    ];
    assert.throws(
      () => computeNextDailyToken(existing),
      /Daily token limit of 500 reached for this date/
    );
  });

  it("9. Patient ID like 'A001' is preserved independently and unaffected by token logic", () => {
    const patientCode = "A001";
    const appt = {
      patientCode,
      notes: JSON.stringify({ token: "T001", patientCode }),
    };
    const parsed = JSON.parse(appt.notes);
    const token = formatToken(parsed.token);

    assert.equal(token, "001");
    assert.equal(appt.patientCode, "A001");
    assert.equal(parsed.patientCode, "A001");
  });

  it("10. Printed receipt data model contains numeric-only token and all required header fields", () => {
    const receiptData = {
      hospitalName: "Susruta Hospital",
      address: "119, Ramulavari North Mada Street, Tirupati – 517 507",
      title: "OFFLINE APPOINTMENT RECEIPT",
      token: formatToken("T001"),
      patientCode: "A001",
      patientName: "Sahu Pavan",
      date: "2026-11-02",
      slot: "10:00 AM – 1:30 PM",
      amount: 200,
      paymentThrough: "UPI",
      qrToken: "abc123uploadtoken",
    };

    assert.equal(receiptData.token, "001");
    assert.notEqual(receiptData.token, "T001");
    assert.equal(receiptData.patientCode, "A001");
    assert.ok(receiptData.hospitalName.includes("Susruta Hospital"));
  });
});
