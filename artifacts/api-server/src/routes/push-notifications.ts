import { Router, type IRouter } from "express";
import {
  db,
  pushBroadcastCampaignsTable,
  pushBroadcastDeliveriesTable,
  pushSubscriptionsTable,
  siteSettingsTable,
} from "@workspace/db";
import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { z } from "zod/v4";
import { requireAdmin } from "../lib/auth";
import { requirePatient } from "../lib/patient-auth";
import { getOpenWaStatus } from "../lib/openwa-client";
import { getWebPushStatus } from "../lib/web-push-service";
import { getSmtpConfig } from "../lib/email";
import { ensurePushNotificationsTables } from "../migrations/ensure_push_notifications_tables";
import {
  createAndQueuePushBroadcast,
  getAvailablePatientLocations,
  listBroadcastPatients,
  resolveTargetPatients,
  retryCampaignFailedDeliveries,
  type BroadcastChannel,
  type BroadcastRecipientType,
} from "../services/push-broadcast.service";

// ── Patient Push Subscription Router (/api/push) ──────────────
export const pushRouter: IRouter = Router();

pushRouter.get("/vapid-public-key", (_req, res) => {
  const status = getWebPushStatus();
  res.json({
    configured: status.configured,
    publicKey: status.publicKey,
  });
});

pushRouter.get("/status", requirePatient, async (req: any, res) => {
  await ensurePushNotificationsTables();
  const subs = await db
    .select({ id: pushSubscriptionsTable.id, endpoint: pushSubscriptionsTable.endpoint })
    .from(pushSubscriptionsTable)
    .where(
      and(
        eq(pushSubscriptionsTable.patientId, req.patient.id),
        eq(pushSubscriptionsTable.isActive, true),
      ),
    );
  res.json({
    subscribed: subs.length > 0,
    deviceCount: subs.length,
    endpoints: subs.map((s) => s.endpoint),
  });
});

const PushSubscribeBody = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

pushRouter.post("/subscribe", requirePatient, async (req: any, res) => {
  const parsed = PushSubscribeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Invalid push subscription payload." });
    return;
  }

  try {
    await ensurePushNotificationsTables();
    const userAgent = String(req.headers["user-agent"] || "").slice(0, 300);
    const [existing] = await db
      .select({ id: pushSubscriptionsTable.id })
      .from(pushSubscriptionsTable)
      .where(eq(pushSubscriptionsTable.endpoint, parsed.data.endpoint))
      .limit(1);

    let subscriptionId: number;
    if (existing) {
      const [updated] = await db
        .update(pushSubscriptionsTable)
        .set({
          patientId: req.patient.id,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
          userAgent,
          isActive: true,
        })
        .where(eq(pushSubscriptionsTable.id, existing.id))
        .returning({ id: pushSubscriptionsTable.id });
      subscriptionId = updated.id;
    } else {
      const [inserted] = await db
        .insert(pushSubscriptionsTable)
        .values({
          patientId: req.patient.id,
          endpoint: parsed.data.endpoint,
          p256dh: parsed.data.keys.p256dh,
          auth: parsed.data.keys.auth,
          userAgent,
          isActive: true,
        })
        .returning({ id: pushSubscriptionsTable.id });
      subscriptionId = inserted.id;
    }

    res.json({ success: true, subscriptionId });
  } catch (err: any) {
    console.error("[push/subscribe] Failed to save subscription:", err?.message || err);
    res.status(500).json({ error: "server_error", message: "Failed to save push subscription." });
  }
});

pushRouter.post("/unsubscribe", requirePatient, async (req: any, res) => {
  await ensurePushNotificationsTables();
  const endpoint = req.body?.endpoint ? String(req.body.endpoint).trim() : "";
  const all = Boolean(req.body?.all);

  if (all || !endpoint) {
    await db
      .delete(pushSubscriptionsTable)
      .where(eq(pushSubscriptionsTable.patientId, req.patient.id));
  } else {
    await db
      .delete(pushSubscriptionsTable)
      .where(
        and(
          eq(pushSubscriptionsTable.patientId, req.patient.id),
          eq(pushSubscriptionsTable.endpoint, endpoint),
        ),
      );
  }
  res.json({ success: true });
});

// ── Admin Broadcast Router (/api/admin/push-notifications) ────
const adminPushBroadcastRouter: IRouter = Router();

const sendTimestamps: number[] = [];
function checkRateLimit(): boolean {
  const cutoff = Date.now() - 5 * 60 * 1000;
  while (sendTimestamps.length > 0 && sendTimestamps[0] < cutoff) {
    sendTimestamps.shift();
  }
  if (sendTimestamps.length >= 10) return false;
  sendTimestamps.push(Date.now());
  return true;
}

adminPushBroadcastRouter.get("/locations", requireAdmin, async (_req, res) => {
  try {
    await ensurePushNotificationsTables();
    const [locations, smtpCfg] = await Promise.all([
      getAvailablePatientLocations(),
      getSmtpConfig(),
    ]);

    const emailConfigured = Boolean(smtpCfg);
    const waStatus = getOpenWaStatus();
    const pushStatus = getWebPushStatus();

    const [{ activeDeviceCount }] = await db
      .select({ activeDeviceCount: sql<number>`count(*)::int` })
      .from(pushSubscriptionsTable)
      .where(eq(pushSubscriptionsTable.isActive, true));

    res.json({
      locations,
      channels: {
        push: {
          configured: pushStatus.configured,
          activeDeviceCount: activeDeviceCount ?? 0,
        },
        whatsapp: waStatus,
        email: { configured: emailConfigured },
      },
    });
  } catch (err: any) {
    console.error("[PushBroadcast] /locations error:", err);
    res.status(500).json({ error: "locations_error", message: err?.message || "Failed to load locations." });
  }
});

adminPushBroadcastRouter.get("/patients", requireAdmin, async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search : undefined;
    const patients = await listBroadcastPatients(search);
    res.json({ patients });
  } catch (err: any) {
    console.error("[PushBroadcast] /patients error:", err);
    res.status(500).json({ error: "patients_error", message: err?.message || "Failed to load patients." });
  }
});

const EstimateOrSendBody = z.object({
  recipientType: z.enum(["all_patients", "selected_patients", "by_location"]),
  selectedPatientIds: z.array(z.number().int().positive()).optional(),
  locationFilter: z.object({
    country: z.string().trim().optional(),
    state: z.string().trim().optional(),
    city: z.string().trim().optional(),
  }).optional(),
  locations: z.array(z.string()).optional(),
  channels: z.array(z.enum(["push", "whatsapp", "email"])).optional(),
  title: z.string().optional(),
  message: z.string().optional(),
  actionUrl: z.string().optional(),
  idempotencyKey: z.string().optional(),
});

adminPushBroadcastRouter.post("/estimate", requireAdmin, async (req, res) => {
  const parsed = EstimateOrSendBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Invalid recipient criteria." });
    return;
  }

  try {
    const { patients, subscribedDeviceCount, pushEligiblePatientCount } = await resolveTargetPatients({
      recipientType: parsed.data.recipientType as BroadcastRecipientType,
      selectedPatientIds: parsed.data.selectedPatientIds,
      locationFilter: parsed.data.locationFilter,
      locations: parsed.data.locations,
    });

    res.json({
      targetedPatientCount: patients.length,
      subscribedDeviceCount,
      pushEligiblePatientCount,
      withEmail: patients.filter((p) => Boolean(p.email)).length,
      withPhone: patients.filter((p) => Boolean(p.phone && p.whatsappOptIn !== false)).length,
    });
  } catch (err: any) {
    console.error("[PushBroadcast] /estimate error:", err);
    res.status(500).json({ error: "estimate_error", message: err?.message || "Failed to estimate recipients." });
  }
});

adminPushBroadcastRouter.post("/send", requireAdmin, async (req, res) => {
  if (!checkRateLimit()) {
    res.status(429).json({
      error: "rate_limit",
      message: "Too many broadcast requests in a short time. Please wait a few minutes.",
    });
    return;
  }

  const parsed = EstimateOrSendBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Invalid notification payload." });
    return;
  }

  const title = (parsed.data.title || "").trim();
  const message = (parsed.data.message || "").trim();
  const channels = (parsed.data.channels || []) as BroadcastChannel[];

  if (!title) {
    res.status(400).json({ error: "validation_error", message: "Notification Title is required." });
    return;
  }
  if (!message) {
    res.status(400).json({ error: "validation_error", message: "Message is required." });
    return;
  }
  if (channels.length === 0) {
    res.status(400).json({ error: "validation_error", message: "Select at least one delivery channel." });
    return;
  }

  try {
    const result = await createAndQueuePushBroadcast({
      senderAdmin: "Admin",
      title,
      message,
      actionUrl: parsed.data.actionUrl || "/portal/dashboard",
      recipientType: parsed.data.recipientType as BroadcastRecipientType,
      selectedPatientIds: parsed.data.selectedPatientIds,
      locationFilter: parsed.data.locationFilter,
      locations: parsed.data.locations,
      channels,
      idempotencyKey: parsed.data.idempotencyKey,
    });
    res.status(202).json(result);
  } catch (err: any) {
    res.status(400).json({ error: "broadcast_error", message: err?.message || "Failed to queue notification." });
  }
});

adminPushBroadcastRouter.get("/campaigns", requireAdmin, async (req, res) => {
  await ensurePushNotificationsTables();
  const search = String(req.query.search || "").trim();
  const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "20"), 10) || 20));
  const offset = (page - 1) * limit;

  const whereClause = search
    ? or(
        ilike(pushBroadcastCampaignsTable.title, `%${search}%`),
        ilike(pushBroadcastCampaignsTable.message, `%${search}%`),
      )
    : undefined;

  const [campaigns, [{ total }]] = await Promise.all([
    db
      .select()
      .from(pushBroadcastCampaignsTable)
      .where(whereClause)
      .orderBy(desc(pushBroadcastCampaignsTable.createdAt))
      .limit(limit)
      .offset(offset),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(pushBroadcastCampaignsTable)
      .where(whereClause),
  ]);

  res.json({ campaigns, total: total ?? 0, page, limit });
});

adminPushBroadcastRouter.get("/campaigns/:id", requireAdmin, async (req, res) => {
  await ensurePushNotificationsTables();
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }

  const [campaign] = await db
    .select()
    .from(pushBroadcastCampaignsTable)
    .where(eq(pushBroadcastCampaignsTable.id, id))
    .limit(1);

  if (!campaign) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  const deliveries = await db
    .select()
    .from(pushBroadcastDeliveriesTable)
    .where(eq(pushBroadcastDeliveriesTable.campaignId, id))
    .orderBy(desc(pushBroadcastDeliveriesTable.id))
    .limit(200);

  res.json({ campaign, deliveries });
});

adminPushBroadcastRouter.post("/campaigns/:id/retry", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "invalid_id" });
    return;
  }
  try {
    const retriedCount = await retryCampaignFailedDeliveries(id);
    const [campaign] = await db
      .select()
      .from(pushBroadcastCampaignsTable)
      .where(eq(pushBroadcastCampaignsTable.id, id))
      .limit(1);
    res.json({ success: true, retriedCount, campaign });
  } catch (err: any) {
    res.status(404).json({ error: "not_found", message: err?.message || "Campaign not found." });
  }
});

export default adminPushBroadcastRouter;
