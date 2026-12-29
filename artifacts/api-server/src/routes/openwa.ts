import { Router, type IRouter } from "express";
import { db, patientsTable, whatsappNotificationsTable, whatsappSettingsTable } from "@workspace/db";
import { and, desc, eq, gte, ilike, lte, or, sql } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";
import { getOpenWaStatus, sendWhatsAppText } from "../lib/openwa-client";
import { ensureWhatsAppTables } from "../migrations/ensure_whatsapp_tables";
import { getWhatsAppSettings, retryWhatsAppNotificationById } from "../services/whatsapp/whatsapp.service";
import { z } from "zod/v4";

const openwaRouter: IRouter = Router();

// ── Phase 4: Admin-Protected OpenWA Gateway Status & Test ─────
openwaRouter.get("/status", requireAdmin, (_req, res) => {
  res.json(getOpenWaStatus());
});

openwaRouter.post("/test", requireAdmin, async (req, res) => {
  const to = String(req.body?.to || "").trim();
  const message =
    String(req.body?.message || "").trim() ||
    "Susruta Hospital WhatsApp integration test";

  const result = await sendWhatsAppText(to, message);

  try {
    await ensureWhatsAppTables();
    await db.insert(whatsappNotificationsTable).values({
      eventType: "TEST_CONNECTION",
      recipientPhone: to || "invalid",
      chatId: result.chatId ?? null,
      messagePreview: message.slice(0, 200),
      messageBody: message,
      status: result.ok ? "SENT" : "FAILED",
      httpStatus: result.httpStatus,
      messageId: result.messageId,
      errorMessage: result.error ?? null,
      retryCount: 3,
      maxRetries: 3,
      sentAt: result.ok ? new Date() : null,
    });
  } catch (err) {
    console.error("[OpenWA Test] Failed to record test log:", err);
  }

  if (!result.ok) {
    const statusCode =
      result.httpStatus === null &&
      (result.error?.startsWith("Missing") || result.error?.startsWith("Enter a valid") || result.error?.startsWith("Message text"))
        ? 400
        : 502;
    res.status(statusCode).json(result);
    return;
  }

  res.json(result);
});

// ── Phase 10: Admin Portal WhatsApp Management ────────────────
export const adminWhatsappRouter: IRouter = Router();

adminWhatsappRouter.get("/dashboard", requireAdmin, async (_req, res) => {
  await ensureWhatsAppTables();
  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      sent: sql<number>`count(*) filter (where ${whatsappNotificationsTable.status} = 'SENT')::int`,
      failed: sql<number>`count(*) filter (where ${whatsappNotificationsTable.status} = 'FAILED')::int`,
      pending: sql<number>`count(*) filter (where ${whatsappNotificationsTable.status} in ('PENDING', 'PROCESSING'))::int`,
      skipped: sql<number>`count(*) filter (where ${whatsappNotificationsTable.status} = 'SKIPPED')::int`,
    })
    .from(whatsappNotificationsTable);

  const settings = await getWhatsAppSettings();
  res.json({
    gateway: getOpenWaStatus(),
    settings,
    stats: {
      total: counts?.total ?? 0,
      sent: counts?.sent ?? 0,
      failed: counts?.failed ?? 0,
      pending: counts?.pending ?? 0,
      skipped: counts?.skipped ?? 0,
    },
  });
});

adminWhatsappRouter.get("/notifications", requireAdmin, async (req, res) => {
  await ensureWhatsAppTables();
  const eventType = typeof req.query.eventType === "string" ? req.query.eventType.trim() : "";
  const status = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
  const patient = typeof req.query.patient === "string" ? req.query.patient.trim() : "";
  const fromDate = typeof req.query.fromDate === "string" ? req.query.fromDate.trim() : "";
  const toDate = typeof req.query.toDate === "string" ? req.query.toDate.trim() : "";
  const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
  const offset = Math.max(0, parseInt(String(req.query.offset || "0"), 10) || 0);

  const conditions: any[] = [];
  if (eventType) conditions.push(eq(whatsappNotificationsTable.eventType, eventType));
  if (status) conditions.push(eq(whatsappNotificationsTable.status, status));
  if (fromDate) {
    const start = new Date(`${fromDate}T00:00:00+05:30`);
    if (!isNaN(start.getTime())) conditions.push(gte(whatsappNotificationsTable.createdAt, start));
  }
  if (toDate) {
    const end = new Date(`${toDate}T23:59:59.999+05:30`);
    if (!isNaN(end.getTime())) conditions.push(lte(whatsappNotificationsTable.createdAt, end));
  }
  if (patient) {
    if (/^\d+$/.test(patient)) {
      conditions.push(eq(whatsappNotificationsTable.patientId, Number(patient)));
    } else {
      conditions.push(
        or(
          ilike(whatsappNotificationsTable.recipientPhone, `%${patient}%`),
          ilike(patientsTable.name, `%${patient}%`),
          ilike(patientsTable.patientCode, `%${patient}%`),
        ),
      );
    }
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const rows = await db
    .select({
      id: whatsappNotificationsTable.id,
      patientId: whatsappNotificationsTable.patientId,
      patientName: patientsTable.name,
      patientCode: patientsTable.patientCode,
      appointmentId: whatsappNotificationsTable.appointmentId,
      appointmentType: whatsappNotificationsTable.appointmentType,
      eventType: whatsappNotificationsTable.eventType,
      recipientPhone: whatsappNotificationsTable.recipientPhone,
      chatId: whatsappNotificationsTable.chatId,
      messagePreview: whatsappNotificationsTable.messagePreview,
      status: whatsappNotificationsTable.status,
      httpStatus: whatsappNotificationsTable.httpStatus,
      messageId: whatsappNotificationsTable.messageId,
      errorMessage: whatsappNotificationsTable.errorMessage,
      retryCount: whatsappNotificationsTable.retryCount,
      sentAt: whatsappNotificationsTable.sentAt,
      createdAt: whatsappNotificationsTable.createdAt,
    })
    .from(whatsappNotificationsTable)
    .leftJoin(patientsTable, eq(whatsappNotificationsTable.patientId, patientsTable.id))
    .where(whereClause)
    .orderBy(desc(whatsappNotificationsTable.createdAt))
    .limit(limit)
    .offset(offset);

  res.json({ notifications: rows });
});

adminWhatsappRouter.post("/notifications/:id/retry", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "invalid_id", message: "Invalid notification ID." });
    return;
  }
  const result = await retryWhatsAppNotificationById(id);
  if (result.status !== "SENT") {
    res.status(502).json(result);
    return;
  }
  res.json(result);
});

adminWhatsappRouter.get("/settings", requireAdmin, async (_req, res) => {
  const settings = await getWhatsAppSettings();
  res.json(settings);
});

const UpdateWhatsappSettingsBody = z.object({
  enabled: z.boolean().optional(),
  otpEnabled: z.boolean().optional(),
  appointmentsEnabled: z.boolean().optional(),
  remindersEnabled: z.boolean().optional(),
  paymentsEnabled: z.boolean().optional(),
  consultationsEnabled: z.boolean().optional(),
});

adminWhatsappRouter.patch("/settings", requireAdmin, async (req, res) => {
  const parsed = UpdateWhatsappSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Invalid WhatsApp settings payload." });
    return;
  }

  const current = await getWhatsAppSettings();
  const [updated] = await db
    .update(whatsappSettingsTable)
    .set({
      ...parsed.data,
      updatedAt: new Date(),
    })
    .where(eq(whatsappSettingsTable.id, current.id))
    .returning();

  res.json(updated);
});

export default openwaRouter;
