export const MAX_DONATION_AMOUNT = 100_000;
export const MAX_DONATION_INPUT_LENGTH = 9; // e.g. "100000.00"

const VALID_AMOUNT_REGEX = /^\d+(?:\.\d{1,2})?$/;

export type DonationAmountValidationResult =
  | { valid: true; normalizedAmount: string; numericAmount: number }
  | { valid: false; errorCode: "required" | "invalid_format" | "non_positive" | "exceeds_limit"; message: string };

export function sanitizeDonationAmountInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  const dotIdx = cleaned.indexOf(".");
  let normalized = cleaned;
  if (dotIdx !== -1) {
    const intPart = cleaned.slice(0, dotIdx);
    const decPart = cleaned.slice(dotIdx + 1).replace(/\./g, "").slice(0, 2);
    normalized = `${intPart}.${decPart}`;
  }
  if (normalized === "0" || normalized === "00") return "";
  return normalized.slice(0, MAX_DONATION_INPUT_LENGTH);
}

export function validateDonationAmount(raw: unknown): DonationAmountValidationResult {
  const str =
    typeof raw === "string"
      ? raw.trim()
      : typeof raw === "number" && Number.isFinite(raw)
        ? String(raw)
        : "";

  if (!str) {
    return {
      valid: false,
      errorCode: "required",
      message: "Please enter the amount you donated.",
    };
  }

  if (str.length > MAX_DONATION_INPUT_LENGTH || !VALID_AMOUNT_REGEX.test(str)) {
    return {
      valid: false,
      errorCode: "invalid_format",
      message: "Please enter a valid positive numeric amount (up to 2 decimal places).",
    };
  }

  const numericAmount = Number(str);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    return {
      valid: false,
      errorCode: "non_positive",
      message: "Donation amount must be greater than ₹0.",
    };
  }

  if (numericAmount > MAX_DONATION_AMOUNT) {
    return {
      valid: false,
      errorCode: "exceeds_limit",
      message: "Donation amount cannot exceed ₹1,00,000 per UPI transaction.",
    };
  }

  const normalizedAmount = str.includes(".")
    ? str.replace(/^0+(?=\d)/, "").replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m))
    : str.replace(/^0+(?=\d)/, "");

  return {
    valid: true,
    normalizedAmount: normalizedAmount || str,
    numericAmount,
  };
}
