import test from "node:test";
import assert from "node:assert/strict";
import { validateDonationAmount, MAX_DONATION_AMOUNT } from "./donation-validation";

test("accepts valid positive donation amounts up to MAX_DONATION_AMOUNT", () => {
  assert.deepEqual(validateDonationAmount("500"), {
    valid: true,
    normalizedAmount: "500",
    numericAmount: 500,
  });
  assert.deepEqual(validateDonationAmount("150.50"), {
    valid: true,
    normalizedAmount: "150.50",
    numericAmount: 150.5,
  });
  assert.deepEqual(validateDonationAmount(String(MAX_DONATION_AMOUNT)), {
    valid: true,
    normalizedAmount: "100000",
    numericAmount: 100000,
  });
});

test("rejects zero, negative, invalid decimals, non-numeric, and excessively large amounts", () => {
  assert.equal(validateDonationAmount("").valid, false);
  assert.equal(validateDonationAmount("0").valid, false);
  assert.equal(validateDonationAmount("0.00").valid, false);
  assert.equal(validateDonationAmount("-100").valid, false);
  assert.equal(validateDonationAmount("12.345").valid, false);
  assert.equal(validateDonationAmount("12.").valid, false);
  assert.equal(validateDonationAmount(".50").valid, false);
  assert.equal(validateDonationAmount("1e5").valid, false);
  assert.equal(validateDonationAmount("abc").valid, false);
  assert.equal(validateDonationAmount("100001").valid, false);
  assert.equal(validateDonationAmount("100000000000000000000000000000").valid, false);
});
