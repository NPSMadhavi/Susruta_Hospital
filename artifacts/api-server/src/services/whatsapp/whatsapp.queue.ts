import { db, whatsappNotificationsTable } from "@workspace/db";
import { and, asc, eq, isNotNull, lt, lte } from "drizzle-orm";
import { ensureWhatsAppTables } from "../../migrations/ensure_whatsapp_tables";
import { retryWhatsAppNotificationById } from "./whatsapp.service";

const WHATSAPP_RETRY_INTERVAL_MS = 60_000;
let workerTimer: NodeJS.Timeout | null = null;
let workerRunning = false;

export async function processDueWhatsAppRetries(): Promise<number> {
  await ensureWhatsAppTables();
  const now = new Date();

  const due = await db
    .select()
    .from(whatsappNotificationsTable)
    .where(
      and(
        eq(whatsappNotificationsTable.status, "FAILED"),
        lt(whatsappNotificationsTable.retryCount, whatsappNotificationsTable.maxRetries),
        isNotNull(whatsappNotificationsTable.nextRetryAt),
        lte(whatsappNotificationsTable.nextRetryAt, now),
        isNotNull(whatsappNotificationsTable.messageBody),
      ),
    )
    .orderBy(asc(whatsappNotificationsTable.nextRetryAt))
    .limit(10);

  let processed = 0;
  for (const item of due) {
    if (item.eventType === "LOGIN_OTP") continue;
    await retryWhatsAppNotificationById(item.id);
    processed++;
  }
  return processed;
}

export function startWhatsAppRetryWorker(): void {
  if (workerTimer) return;
  workerTimer = setInterval(async () => {
    if (workerRunning) return;
    workerRunning = true;
    try {
      await processDueWhatsAppRetries();
    } catch (err) {
      console.error("[WhatsApp Retry Worker] Error:", err);
    } finally {
      workerRunning = false;
    }
  }, WHATSAPP_RETRY_INTERVAL_MS);
}
