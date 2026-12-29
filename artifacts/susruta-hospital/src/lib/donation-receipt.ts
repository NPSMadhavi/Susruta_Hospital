import { validateDonationAmount } from "./donation-validation";

export interface DonationRecord {
  id: number;
  patientCode: string | null;
  amount: string;
  lastSixDigits: string;
  message: string | null;
  status: string;
  createdAt: string | null;
}

/** A successful POST records a claim; only the server's verified status is a receipt. */
export function isVerifiedDonation(record: Pick<DonationRecord, "status">): boolean {
  return record.status === "verified";
}

export function parseDonationRecord(value: unknown): DonationRecord | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  const amount = validateDonationAmount(data.amount);
  if (!Number.isSafeInteger(data.id) || Number(data.id) <= 0 || !amount.valid
    || typeof data.lastSixDigits !== "string" || !/^\d{4,6}$/.test(data.lastSixDigits)) return null;
  return {
    id: Number(data.id), amount: amount.normalizedAmount,
    lastSixDigits: data.lastSixDigits,
    patientCode: typeof data.patientCode === "string" ? data.patientCode : null,
    message: typeof data.message === "string" ? data.message : null,
    status: typeof data.status === "string" ? data.status : "pending",
    createdAt: typeof data.createdAt === "string" && Number.isFinite(Date.parse(data.createdAt)) ? data.createdAt : null,
  };
}
