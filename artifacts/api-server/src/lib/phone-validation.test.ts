/**
 * Phone-number validation tests for the companion-consultation endpoint.
 *
 * Tests the layered validation used in both frontend and backend:
 *   Layer 1 — libphonenumber-js: structural validity (length, country format)
 *   Layer 2 — India mobile-range guard: first digit must be 6–9 (TRAI mobile allocation)
 *
 * Run with:  node --import tsx/esm --test src/lib/phone-validation.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePhoneNumberWithError } from "libphonenumber-js";

// ─── Shared validation helper (mirrors frontend getPhoneError + backend check) ──
function validatePhone(dialCode: string, nationalDigits: string): { ok: boolean; error: string } {
  const stripped = nationalDigits.replace(/\D/g, "");
  if (!stripped) return { ok: false, error: "Phone number is required." };

  const e164 = `${dialCode}${stripped}`;

  // Layer 1: structural check via libphonenumber-js
  try {
    const parsed = parsePhoneNumberWithError(e164);
    if (!parsed.isPossible()) return { ok: false, error: "Phone number length is incorrect for this country." };
    if (!parsed.isValid())    return { ok: false, error: "Invalid phone number for the selected country." };
  } catch {
    return { ok: false, error: "Invalid phone number." };
  }

  // Layer 2: India-specific mobile-range guard (TRAI: mobile numbers start 6–9)
  if (dialCode === "+91" && !/^[6-9]/.test(stripped)) {
    return { ok: false, error: "Indian mobile numbers must start with 6, 7, 8 or 9." };
  }

  return { ok: true, error: "" };
}

// ─── India (+91) — valid mobile numbers ──────────────────────────────────────
describe("India (+91) — valid mobile numbers", () => {
  const valid = [
    "9876543210",   // starts with 9
    "8765432109",   // starts with 8
    "7654321098",   // starts with 7
    "6543210987",   // starts with 6
    "9000000001",   // non-trivial 9xxx
    "9999999999",   // all 9s — structurally valid
    "6000000000",   // first valid 6xxx number
  ];
  for (const n of valid) {
    it(`accepts ${n}`, () => {
      const r = validatePhone("+91", n);
      assert.equal(r.ok, true, `Expected valid but got error: "${r.error}"`);
    });
  }
});

// ─── India (+91) — invalid: bad first digit (mobile range is 6–9 only) ───────
describe("India (+91) — rejected: first digit 0–5", () => {
  const cases = [
    { n: "0900000000", reason: "starts with 0 — libphonenumber-js rejects" },
    { n: "1234567890", reason: "starts with 1 — landline prefix, not mobile" },
    { n: "2345678901", reason: "starts with 2 — landline prefix" },
    { n: "3456789012", reason: "starts with 3 — landline prefix" },
    { n: "4567890123", reason: "starts with 4 — landline prefix" },
    { n: "5678901234", reason: "starts with 5 — landline prefix" },
    { n: "5999999999", reason: "5 prefix boundary — not mobile" },
  ];
  for (const { n, reason } of cases) {
    it(`rejects ${n} (${reason})`, () => {
      const r = validatePhone("+91", n);
      assert.equal(r.ok, false, `Expected invalid but was accepted: ${n}`);
    });
  }
});

// ─── India (+91) — invalid: all-zero / structurally bad ──────────────────────
describe("India (+91) — rejected: all-zero and structurally invalid", () => {
  it("rejects 0000000000 (all zeros — libphonenumber-js rejects)", () => {
    assert.equal(validatePhone("+91", "0000000000").ok, false);
  });
  it("rejects 9-digit number (too short)", () => {
    assert.equal(validatePhone("+91", "987654321").ok, false);
  });
  it("rejects 11-digit number (too long)", () => {
    assert.equal(validatePhone("+91", "98765432101").ok, false);
  });
  it("rejects empty string", () => {
    assert.equal(validatePhone("+91", "").ok, false);
  });
  it("rejects digits-only string of zeros 0000000000", () => {
    assert.equal(validatePhone("+91", "0000000000").ok, false);
  });
});

// ─── India (+91) — boundary cases ────────────────────────────────────────────
describe("India (+91) — boundary cases", () => {
  it("accepts 6000000000 (lowest valid mobile prefix)", () => {
    assert.equal(validatePhone("+91", "6000000000").ok, true);
  });
  it("rejects 5999999999 (just below mobile range)", () => {
    assert.equal(validatePhone("+91", "5999999999").ok, false);
  });
  it("accepts 9999999999 (upper boundary, structurally valid)", () => {
    assert.equal(validatePhone("+91", "9999999999").ok, true);
  });
});

// ─── International — US (+1) ──────────────────────────────────────────────────
describe("US (+1) — valid and invalid", () => {
  it("accepts 2025551234", () => assert.equal(validatePhone("+1", "2025551234").ok, true));
  it("rejects 0000000000 (all zeros)", () => assert.equal(validatePhone("+1", "0000000000").ok, false));
  it("rejects 9-digit number", () => assert.equal(validatePhone("+1", "202555123").ok, false));
  it("rejects 11-digit number", () => assert.equal(validatePhone("+1", "20255512345").ok, false));
});

// ─── International — UAE (+971) ───────────────────────────────────────────────
describe("UAE (+971) — valid and invalid", () => {
  it("accepts 501234567", () => assert.equal(validatePhone("+971", "501234567").ok, true));
  it("rejects 8-digit number", () => assert.equal(validatePhone("+971", "50123456").ok, false));
  it("rejects all zeros", () => assert.equal(validatePhone("+971", "000000000").ok, false));
});

// ─── International — UK (+44) ─────────────────────────────────────────────────
describe("UK (+44) — valid and invalid", () => {
  it("accepts 7911123456", () => assert.equal(validatePhone("+44", "7911123456").ok, true));
  it("rejects 9-digit number", () => assert.equal(validatePhone("+44", "791112345").ok, false));
});

// ─── International — Singapore (+65) ─────────────────────────────────────────
describe("Singapore (+65) — valid and invalid", () => {
  it("accepts 91234567", () => assert.equal(validatePhone("+65", "91234567").ok, true));
  it("rejects 7-digit number", () => assert.equal(validatePhone("+65", "9123456").ok, false));
});

// ─── Backend E.164 path ───────────────────────────────────────────────────────
describe("Backend E.164 validation (as received by server)", () => {
  function backendValidate(e164: string): boolean {
    const allDigits = e164.replace(/\D/g, "");
    try {
      const p = parsePhoneNumberWithError(e164);
      if (!p.isPossible() || !p.isValid()) return false;
    } catch { return false; }
    // India mobile-range guard
    if (e164.startsWith("+91")) {
      const nat = allDigits.slice(2);
      if (!/^[6-9]/.test(nat)) return false;
    }
    return true;
  }

  // Valid
  it("accepts +919876543210 (India 9xxx)", ()  => assert.equal(backendValidate("+919876543210"), true));
  it("accepts +916543210987 (India 6xxx)", ()  => assert.equal(backendValidate("+916543210987"), true));
  it("accepts +12025551234  (US)",          ()  => assert.equal(backendValidate("+12025551234"),  true));
  it("accepts +971501234567 (UAE)",          ()  => assert.equal(backendValidate("+971501234567"), true));
  it("accepts +447911123456 (UK)",           ()  => assert.equal(backendValidate("+447911123456"), true));

  // Invalid
  it("rejects +910900000000 (India 0 prefix — lib rejects)", () => assert.equal(backendValidate("+910900000000"), false));
  it("rejects +910000000000 (India all zeros)",               () => assert.equal(backendValidate("+910000000000"), false));
  it("rejects +911234567890 (India 1 prefix — not mobile)",   () => assert.equal(backendValidate("+911234567890"), false));
  it("rejects +912345678901 (India 2 prefix — not mobile)",   () => assert.equal(backendValidate("+912345678901"), false));
  it("rejects +915678901234 (India 5 prefix — not mobile)",   () => assert.equal(backendValidate("+915678901234"), false));
  it("rejects +1000000000   (US — too short)",                () => assert.equal(backendValidate("+1000000000"),   false));
  it("rejects empty string",                                  () => assert.equal(backendValidate(""),              false));
  it("rejects garbage text",                                  () => assert.equal(backendValidate("abc"),           false));
});
