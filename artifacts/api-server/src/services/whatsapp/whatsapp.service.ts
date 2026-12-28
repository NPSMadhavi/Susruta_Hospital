import {
  db,
  patientsTable,
  whatsappNotificationsTable,
  whatsappSettingsTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { ensureWhatsAppTables } from "../../migrations/ensure_whatsapp_tables";
import { formatOpenWaChatId, sendWhatsAppText } from "../../lib/openwa-client";
import { buildWhatsAppMessage, getCategoryForEvent } from "./whatsapp.templates";
import type {
  SendWhatsAppNotificationInput,
  SendWhatsAppNotificationResult,
} from "./whatsapp.types";

export async function getWhatsAppSettings() {
  await ensureWhatsAppTables();
  const [existing] = await db.select().from(whatsappSettingsTable).limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(whatsappSettingsTable)
    .values({
      enabled: true,
      otpEnabled: true,
      appointmentsEnabled: true,
      remindersEnabled: true,
      paymentsEnabled: true,
      consultationsEnabled: true,
    })
    .returning();
  return created;
}

function isCategoryEnabled(
  settings: Awaited<ReturnType<typeof getWhatsAppSettings>>,
  category: ReturnType<typeof getCategoryForEvent>,
): boolean {
  if (category === "test") return true;
  if (!settings.enabled) return false;
  switch (category) {
    case "otp":
      return settings.otpEnabled;
    case "appointments":
      return settings.appointmentsEnabled;
    case "reminders":
      return settings.remindersEnabled;
    case "payments":
      return settings.paymentsEnabled;
    case "consultations":
      return settings.consultationsEnabled;
    default:
      return true;
  }
}

export async function sendWhatsAppNotification(
  input: SendWhatsAppNotificationInput,
): Promise<SendWhatsAppNotificationResult> {
  try {
    await ensureWhatsAppTables();

    if (input.dedupeKey) {
      const [existing] = await db
        .select()
        .from(whatsappNotificationsTable)
        .where(eq(whatsappNotificationsTable.dedupeKey, input.dedupeKey))
        .limit(1);
      if (existing) {
        return {
          id: existing.id,
          status: (existing.status as any) || "SENT",
          httpStatus: existing.httpStatus,
          messageId: existing.messageId,
          chatId: existing.chatId ?? undefined,
          deduped: true,
        };
      }
    }

    let resolvedPhone = input.recipientPhone?.trim() || "";
    let patientName = input.data?.patientName || "";
    let patientOptIn = true;

    if (input.patientId) {
      const [patient] = await db
        .select()
        .from(patientsTable)
        .where(eq(patientsTable.id, input.patientId))
        .limit(1);
      if (patient) {
        if (!resolvedPhone && patient.phone) resolvedPhone = patient.phone;
        if (!patientName && patient.name) patientName = patient.name;
        patientOptIn = patient.whatsappOptIn !== false;
      }
    }

    const category = getCategoryForEvent(input.event);
    const settings = await getWhatsAppSettings();
    const { text, preview } = buildWhatsAppMessage(input.event, {
      ...input.data,
      patientName,
      appointmentType: input.appointmentType ?? input.data?.appointmentType,
    });

    if (!isCategoryEnabled(settings, category)) {
      const [skipped] = await db
        .insert(whatsappNotificationsTable)
        .values({
          patientId: input.patientId ?? null,
          appointmentId: input.appointmentId ?? null,
          appointmentType: input.appointmentType ?? null,
          eventType: input.event,
          recipientPhone: resolvedPhone || "unknown",
          chatId: resolvedPhone ? formatOpenWaChatId(resolvedPhone) || null : null,
          messagePreview: preview,
          messageBody: input.event === "LOGIN_OTP" ? null : text,
          status: "SKIPPED",
          errorMessage: `WhatsApp notifications disabled for category: ${category}`,
          dedupeKey: input.dedupeKey ?? null,
        })
        .onConflictDoNothing({ target: whatsappNotificationsTable.dedupeKey })
        .returning();
      return {
        id: skipped?.id,
        status: "SKIPPED",
        skippedReason: "disabled_by_settings",
      };
    }

    if (!input.skipConsentCheck && input.event !== "LOGIN_OTP" && input.event !== "TEST_CONNECTION" && !patientOptIn) {
      const [skipped] = await db
        .insert(whatsappNotificationsTable)
        .values({
          patientId: input.patientId ?? null,
          appointmentId: input.appointmentId ?? null,
          appointmentType: input.appointmentType ?? null,
          eventType: input.event,
          recipientPhone: resolvedPhone || "unknown",
          chatId: resolvedPhone ? formatOpenWaChatId(resolvedPhone) || null : null,
          messagePreview: preview,
          messageBody: text,
          status: "SKIPPED",
          errorMessage: "Patient opted out of WhatsApp notifications.",
          dedupeKey: input.dedupeKey ?? null,
        })
        .onConflictDoNothing({ target: whatsappNotificationsTable.dedupeKey })
        .returning();
      return {
        id: skipped?.id,
        status: "SKIPPED",
        skippedReason: "patient_opted_out",
      };
    }

    const chatId = formatOpenWaChatId(resolvedPhone);
    if (!chatId) {
      const [failed] = await db
        .insert(whatsappNotificationsTable)
        .values({
          patientId: input.patientId ?? null,
          appointmentId: input.appointmentId ?? null,
          appointmentType: input.appointmentType ?? null,
          eventType: input.event,
          recipientPhone: resolvedPhone || "missing",
          chatId: null,
          messagePreview: preview,
          messageBody: input.event === "LOGIN_OTP" ? null : text,
          status: "FAILED",
          errorMessage: "Missing or invalid recipient mobile number.",
          retryCount: 3,
          maxRetries: 3,
          dedupeKey: input.dedupeKey ?? null,
        })
        .onConflictDoNothing({ target: whatsappNotificationsTable.dedupeKey })
        .returning();
      return {
        id: failed?.id,
        status: "FAILED",
        error: "Missing or invalid recipient mobile number.",
      };
    }

    const [inserted] = await db
      .insert(whatsappNotificationsTable)
      .values({
        patientId: input.patientId ?? null,
        appointmentId: input.appointmentId ?? null,
        appointmentType: input.appointmentType ?? null,
        eventType: input.event,
        recipientPhone: resolvedPhone,
        chatId,
        messagePreview: preview,
        messageBody: input.event === "LOGIN_OTP" ? null : text,
        status: "PROCESSING",
        dedupeKey: input.dedupeKey ?? null,
      })
      .onConflictDoNothing({ target: whatsappNotificationsTable.dedupeKey })
      .returning();

    if (!inserted) {
      return { status: "SENT", deduped: true };
    }

    const result = await sendWhatsAppText(chatId, text);
    const now = new Date();

    if (result.ok) {
      await db
        .update(whatsappNotificationsTable)
        .set({
          status: "SENT",
          httpStatus: result.httpStatus,
          messageId: result.messageId,
          errorMessage: null,
          sentAt: now,
          updatedAt: now,
        })
        .where(eq(whatsappNotificationsTable.id, inserted.id));

      return {
        id: inserted.id,
        status: "SENT",
        httpStatus: result.httpStatus,
        messageId: result.messageId,
        chatId: result.chatId,
      };
    }

    const isOtp = input.event === "LOGIN_OTP";
    const nextRetryAt = isOtp ? null : new Date(Date.now() + 2 * 60 * 1000);
    await db
      .update(whatsappNotificationsTable)
      .set({
        status: "FAILED",
        httpStatus: result.httpStatus,
        messageId: result.messageId,
        errorMessage: result.error || "OpenWA Gateway submission failed",
        retryCount: isOtp ? 3 : 0,
        nextRetryAt,
        updatedAt: now,
      })
      .where(eq(whatsappNotificationsTable.id, inserted.id));

    return {
      id: inserted.id,
      status: "FAILED",
      httpStatus: result.httpStatus,
      messageId: result.messageId,
      chatId: result.chatId,
      error: result.error,
    };
  } catch (err: any) {
    console.error("[WhatsApp] Unexpected notification error:", err?.message || err);
    return {
      status: "FAILED",
      error: err?.message || "WhatsApp notification error",
    };
  }
}

export async function retryWhatsAppNotificationById(id: number): Promise<SendWhatsAppNotificationResult> {
  await ensureWhatsAppTables();
  const [row] = await db
    .select()
    .from(whatsappNotificationsTable)
    .where(eq(whatsappNotificationsTable.id, id))
    .limit(1);

  if (!row) {
    return { status: "FAILED", error: "Notification record not found." };
  }
  if (row.eventType === "LOGIN_OTP" || !row.messageBody) {
    return { id: row.id, status: "FAILED", error: "OTP messages cannot be retried." };
  }

  const target = row.chatId || row.recipientPhone;
  const now = new Date();
  await db
    .update(whatsappNotificationsTable)
    .set({ status: "PROCESSING", updatedAt: now })
    .where(eq(whatsappNotificationsTable.id, row.id));

  const result = await sendWhatsAppText(target, row.messageBody);

  if (result.ok) {
    await db
      .update(whatsappNotificationsTable)
      .set({
        status: "SENT",
        httpStatus: result.httpStatus,
        messageId: result.messageId,
        errorMessage: null,
        sentAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(whatsappNotificationsTable.id, row.id));

    return {
      id: row.id,
      status: "SENT",
      httpStatus: result.httpStatus,
      messageId: result.messageId,
      chatId: result.chatId,
    };
  }

  const nextRetries = (row.retryCount ?? 0) + 1;
  await db
    .update(whatsappNotificationsTable)
    .set({
      status: "FAILED",
      httpStatus: result.httpStatus,
      messageId: result.messageId,
      errorMessage: result.error || "Retry failed",
      retryCount: nextRetries,
      nextRetryAt: nextRetries < (row.maxRetries ?? 3) ? new Date(Date.now() + nextRetries * 5 * 60 * 1000) : null,
      updatedAt: new Date(),
    })
    .where(eq(whatsappNotificationsTable.id, row.id));

  return {
    id: row.id,
    status: "FAILED",
    httpStatus: result.httpStatus,
    messageId: result.messageId,
    chatId: result.chatId,
    error: result.error,
  };
}
