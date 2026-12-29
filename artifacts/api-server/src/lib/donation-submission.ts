export const MAX_DONATION_MESSAGE_LENGTH = 1000;

export function normalizeDonationMessage(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > MAX_DONATION_MESSAGE_LENGTH) {
    throw new Error("Your message must be 1,000 characters or fewer.");
  }
  return value.trim() || null;
}

type Submission = {
  amount: string;
  lastSixDigits: string;
  appointmentId: number | null;
  message: string | null;
};

export function matchesDonationSubmission(existing: Submission, incoming: Submission): boolean {
  return Number(existing.amount) === Number(incoming.amount)
    && existing.lastSixDigits === incoming.lastSixDigits
    && existing.appointmentId === incoming.appointmentId
    && (existing.message || null) === incoming.message;
}
