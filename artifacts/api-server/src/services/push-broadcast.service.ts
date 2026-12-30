import {
  db,
  patientsTable,
  pushBroadcastCampaignsTable,
  pushBroadcastDeliveriesTable,
  pushSubscriptionsTable,
  siteSettingsTable,
} from "@workspace/db";
import { and, desc, eq, inArray, isNotNull, lt, lte } from "drizzle-orm";
import { ensurePushNotificationsTables } from "../migrations/ensure_push_notifications_tables";
import { getOpenWaStatus, sendWhatsAppText } from "../lib/openwa-client";
import { getWebPushStatus, sendWebPushNotification } from "../lib/web-push-service";
import { sendMailSafely, emailWrapper, getBaseUrl } from "../lib/email";
import { isValidEmailAddress } from "../lib/notification-service";
import { logAuditEvent } from "../lib/audit-logger";

export type BroadcastChannel = "push" | "whatsapp" | "email";
export type BroadcastRecipientType = "all_patients" | "by_location";

function extractLocationTokens(address: string | null | undefined): string[] {
  if (!address) return [];
  const parts = address
    .split(/[,\n\-–]+/)
    .map((p) => p.replace(/\b\d{5,6}\b/g, "").trim())
    .filter((p) => p.length >= 3 && !/^\d+$/.test(p) && !/^(street|road|lane|flat|plot|door|no\.?)/i.test(p));
  if (parts.length === 0) return [];
  const last = parts[parts.length - 1];
  return last ? [last] : [];
}

export async function getAvailablePatientLocations(): Promise<string[]> {
  const locationMap = new Map<string, string>();
  const addLoc = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!locationMap.has(key)) locationMap.set(key, clean);
  };

  const [site] = await db.select().from(siteSettingsTable).limit(1);
  if (site?.clinicAddress) {
    extractLocationTokens(site.clinicAddress).forEach(addLoc);
  }

  const rows = await db
    .select({ address: patientsTable.address })
    .from(patientsTable)
    .where(and(eq(patientsTable.deleteColumn, 0), isNotNull(patientsTable.address)))
    .limit(500);

  for (const r of rows) {
    extractLocationTokens(r.address).forEach(addLoc);
  }

  return Array.from(locationMap.values()).sort((a, b) => a.localeCompare(b));
}

function matchesLocations(address: string | null | undefined, locations: string[]): boolean {
  if (!locations.length) return true;
  if (!address) return false;
  const lower = address.toLowerCase();
  return locations.some((loc) => lower.includes(loc.trim().toLowerCase()));
}

export async function resolveTargetPatients(params: {
  recipientType: BroadcastRecipientType;
  locations?: string[];
}) {
  await ensurePushNotificationsTables();
  const locations = (params.locations || []).map((l) => l.trim()).filter(Boolean);
  if (params.recipientType === "by_location" && locations.length === 0) {
    return { patients: [], subscriptionsByPatient: new Map<number, Array<typeof pushSubscriptionsTable.$inferSelect>>(), subscribedDeviceCount: 0 };
  }

  const allPatients = await db
    .select()
    .from(patientsTable)
    .where(eq(patientsTable.deleteColumn, 0));

  const matched = allPatients.filter((p) =>
    params.recipientType === "all_patients" ? true : matchesLocations(p.address, locations),
  );

  const patientIds = matched.map((p) => p.id);
  const subs =
    patientIds.length > 0
      ? await db
          .select()
          .from(pushSubscriptionsTable)
          .where(
            and(
              inArray(pushSubscriptionsTable.patientId, patientIds),
              eq(pushSubscriptionsTable.isActive, true),
            ),
          )
      : [];

  const subscriptionsByPatient = new Map<number, Array<typeof pushSubscriptionsTable.$inferSelect>>();
  for (const sub of subs) {
    const arr = subscriptionsByPatient.get(sub.patientId) || [];
    arr.push(sub);
    subscriptionsByPatient.set(sub.patientId, arr);
  }

  return {
    patients: matched,
    subscriptionsByPatient,
    subscribedDeviceCount: subs.length,
  };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildBroadcastEmailHtml(title: string, message: string, actionUrl?: string | null): string {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message).replace(/\n/g, "<br/>");
  const trimmedAction = actionUrl?.trim() || "";
  const resolvedUrl =
    trimmedAction && /^https?:\/\//i.test(trimmedAction)
      ? trimmedAction
      : trimmedAction.startsWith("/")
      ? `${getBaseUrl().replace(/\/+$/, "")}${trimmedAction}`
      : "";
  const safeAction = resolvedUrl ? escapeHtml(resolvedUrl) : null;

  const content = `
    <tr>
      <td class="body-content-td" style="padding:28px 28px 22px;color:#374151;font-family:Arial,Helvetica,sans-serif;">
        <div style="margin:0 0 18px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;padding:16px 18px;">
          <p style="margin:0 0 8px;font-size:15px;font-weight:700;color:#1a3d2b;">${safeTitle}</p>
          <p style="margin:0;font-size:14px;line-height:1.65;color:#374151;">${safeMessage}</p>
        </div>
        ${
          safeAction
            ? `<div style="margin:18px 0 6px;">
                 <a href="${safeAction}" style="display:inline-block;background:#d95b2f;color:#ffffff;text-decoration:none;padding:11px 22px;border-radius:8px;font-weight:700;font-size:14px;">
                   Check Patient Portal
                 </a>
               </div>`
            : ""
        }
      </td>
    </tr>
  `;

  return emailWrapper(content);
}

export async function createAndQueuePushBroadcast(input: {
  senderAdmin: string;
  title: string;
  message: string;
  actionUrl?: string | null;
  recipientType: BroadcastRecipientType;
  locations?: string[];
  channels: BroadcastChannel[];
  idempotencyKey?: string;
}) {
  await ensurePushNotificationsTables();

  if (input.idempotencyKey) {
    const [existing] = await db
      .select()
      .from(pushBroadcastCampaignsTable)
      .where(eq(pushBroadcastCampaignsTable.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing) {
      return { campaign: existing, deduped: true };
    }
  }

  const locations = (input.locations || []).map((l) => l.trim()).filter(Boolean);
  const { patients, subscriptionsByPatient, subscribedDeviceCount } = await resolveTargetPatients({
    recipientType: input.recipientType,
    locations,
  });

  if (patients.length === 0) {
    throw new Error("No eligible patients found for the selected criteria.");
  }

  if (input.channels.length === 1 && input.channels[0] === "push" && subscribedDeviceCount === 0) {
    throw new Error("No subscribed devices found for the selected patients. Patients must enable Browser Push Notifications in their portal first.");
  }

  const [campaign] = await db
    .insert(pushBroadcastCampaignsTable)
    .values({
      senderAdmin: input.senderAdmin,
      title: input.title.trim(),
      message: input.message.trim(),
      actionUrl: input.actionUrl?.trim() || "/portal/dashboard",
      recipientType: input.recipientType,
      locationsJson: locations.length > 0 ? JSON.stringify(locations) : null,
      channelsJson: JSON.stringify(input.channels),
      targetedPatientCount: patients.length,
      subscribedDeviceCount,
      status: "QUEUED",
      idempotencyKey: input.idempotencyKey || null,
    })
    .returning();

  const deliveries: Array<typeof pushBroadcastDeliveriesTable.$inferInsert> = [];
  for (const p of patients) {
    const loc = extractLocationTokens(p.address)[0] || null;
    if (input.channels.includes("push")) {
      const subs = subscriptionsByPatient.get(p.id) || [];
      for (const sub of subs) {
        deliveries.push({
          campaignId: campaign.id,
          patientId: p.id,
          patientName: p.name,
          patientEmail: p.email,
          patientPhone: p.phone,
          location: loc,
          channel: "push",
          subscriptionId: sub.id,
          status: "PENDING",
          idempotencyKey: `pb:${campaign.id}:push:${p.id}:${sub.id}`,
        });
      }
    }
    if (input.channels.includes("whatsapp")) {
      deliveries.push({
        campaignId: campaign.id,
        patientId: p.id,
        patientName: p.name,
        patientEmail: p.email,
        patientPhone: p.phone,
        location: loc,
        channel: "whatsapp",
        status: "PENDING",
        idempotencyKey: `pb:${campaign.id}:whatsapp:${p.id}`,
      });
    }
    if (input.channels.includes("email")) {
      deliveries.push({
        campaignId: campaign.id,
        patientId: p.id,
        patientName: p.name,
        patientEmail: p.email,
        patientPhone: p.phone,
        location: loc,
        channel: "email",
        status: "PENDING",
        idempotencyKey: `pb:${campaign.id}:email:${p.id}`,
      });
    }
  }

  const CHUNK = 100;
  for (let i = 0; i < deliveries.length; i += CHUNK) {
    await db
      .insert(pushBroadcastDeliveriesTable)
      .values(deliveries.slice(i, i + CHUNK))
      .onConflictDoNothing({ target: pushBroadcastDeliveriesTable.idempotencyKey });
  }

  logAuditEvent({
    action: "PUSH_BROADCAST_QUEUED",
    module: "notifications",
    portal: "Admin",
    actorRole: "admin",
    actorName: input.senderAdmin,
    targetType: "push_broadcast_campaign",
    targetId: campaign.id,
    entityLabel: campaign.title,
    status: "success",
    details: {
      recipientType: input.recipientType,
      locations,
      channels: input.channels,
      targetedPatientCount: patients.length,
      subscribedDeviceCount,
    },
  });

  setImmediate(() => {
    processCampaignDeliveries(campaign.id).catch((err) => {
      console.error(`[PushBroadcast] Failed processing campaign #${campaign.id}:`, err);
    });
  });

  return { campaign, deduped: false };
}

async function processSingleDelivery(
  delivery: typeof pushBroadcastDeliveriesTable.$inferSelect,
  campaign: typeof pushBroadcastCampaignsTable.$inferSelect,
): Promise<void> {
  await db
    .update(pushBroadcastDeliveriesTable)
    .set({ status: "PROCESSING", updatedAt: new Date() })
    .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));

  if (delivery.channel === "push") {
    if (!delivery.subscriptionId) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "FAILED", errorMessage: "Missing subscription ID.", retryCount: delivery.maxRetries, updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const [sub] = await db
      .select()
      .from(pushSubscriptionsTable)
      .where(and(
        eq(pushSubscriptionsTable.id, delivery.subscriptionId),
        eq(pushSubscriptionsTable.patientId, delivery.patientId),
        eq(pushSubscriptionsTable.isActive, true),
      ))
      .limit(1);

    if (!sub) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "FAILED", errorMessage: "Subscription inactive or removed.", retryCount: delivery.maxRetries, updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const res = await sendWebPushNotification(sub, {
      title: campaign.title,
      body: campaign.message.slice(0, 140),
      url: campaign.actionUrl || "/portal/dashboard",
      icon: "/logo.png",
    });

    if (res.ok) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({
          status: "ACCEPTED",
          httpStatus: res.httpStatus,
          errorMessage: null,
          sentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const nextRetries = res.expired ? delivery.maxRetries : delivery.retryCount + 1;
    await db
      .update(pushBroadcastDeliveriesTable)
      .set({
        status: "FAILED",
        httpStatus: res.httpStatus,
        errorMessage: res.error || "Push submission failed",
        retryCount: nextRetries,
        nextRetryAt: nextRetries < delivery.maxRetries ? new Date(Date.now() + nextRetries * 120_000) : null,
        updatedAt: new Date(),
      })
      .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
    return;
  }

  if (delivery.channel === "whatsapp") {
    if (!getOpenWaStatus().configured) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "FAILED", errorMessage: "OpenWA Gateway not configured.", retryCount: delivery.maxRetries, updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const [pat] = await db
      .select({ whatsappOptIn: patientsTable.whatsappOptIn })
      .from(patientsTable)
      .where(eq(patientsTable.id, delivery.patientId))
      .limit(1);
    if (pat && pat.whatsappOptIn === false) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "SKIPPED", errorMessage: "Patient opted out of WhatsApp.", updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    if (!delivery.patientPhone) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "FAILED", errorMessage: "Missing patient mobile number.", retryCount: delivery.maxRetries, updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const text = `${campaign.title}\n\n${campaign.message}`;
    const res = await sendWhatsAppText(delivery.patientPhone, text);
    if (res.ok) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({
          status: "ACCEPTED",
          httpStatus: res.httpStatus,
          providerMessageId: res.messageId,
          errorMessage: null,
          sentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const nextRetries = delivery.retryCount + 1;
    await db
      .update(pushBroadcastDeliveriesTable)
      .set({
        status: "FAILED",
        httpStatus: res.httpStatus,
        errorMessage: res.error || "WhatsApp submission failed",
        retryCount: nextRetries,
        nextRetryAt: nextRetries < delivery.maxRetries ? new Date(Date.now() + nextRetries * 120_000) : null,
        updatedAt: new Date(),
      })
      .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
    return;
  }

  if (delivery.channel === "email") {
    if (!isValidEmailAddress(delivery.patientEmail)) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "FAILED", errorMessage: "Invalid or missing email address.", retryCount: delivery.maxRetries, updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const html = buildBroadcastEmailHtml(campaign.title, campaign.message, campaign.actionUrl);
    const mailRes = await sendMailSafely({
      to: delivery.patientEmail,
      subject: campaign.title,
      html,
      text: `${campaign.title}\n\n${campaign.message}`,
    });

    if (mailRes.ok) {
      await db
        .update(pushBroadcastDeliveriesTable)
        .set({ status: "SENT", errorMessage: null, sentAt: new Date(), updatedAt: new Date() })
        .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
      return;
    }

    const nextRetries = delivery.retryCount + 1;
    await db
      .update(pushBroadcastDeliveriesTable)
      .set({
        status: "FAILED",
        errorMessage: mailRes.error || "Email delivery failed",
        retryCount: nextRetries,
        nextRetryAt: nextRetries < delivery.maxRetries ? new Date(Date.now() + nextRetries * 120_000) : null,
        updatedAt: new Date(),
      })
      .where(eq(pushBroadcastDeliveriesTable.id, delivery.id));
  }
}

export async function refreshCampaignCounters(campaignId: number) {
  const rows = await db
    .select()
    .from(pushBroadcastDeliveriesTable)
    .where(eq(pushBroadcastDeliveriesTable.campaignId, campaignId));

  let pushSent = 0;
  let pushFailed = 0;
  let whatsappSent = 0;
  let whatsappFailed = 0;
  let emailSent = 0;
  let emailFailed = 0;
  let hasPending = false;

  for (const r of rows) {
    if (r.status === "PENDING" || r.status === "PROCESSING") hasPending = true;
    const isOk = r.status === "SENT" || r.status === "ACCEPTED";
    if (r.channel === "push") {
      if (isOk) pushSent++;
      else if (r.status === "FAILED") pushFailed++;
    } else if (r.channel === "whatsapp") {
      if (isOk) whatsappSent++;
      else if (r.status === "FAILED") whatsappFailed++;
    } else if (r.channel === "email") {
      if (isOk) emailSent++;
      else if (r.status === "FAILED") emailFailed++;
    }
  }

  const totalOk = pushSent + whatsappSent + emailSent;
  const totalFailed = pushFailed + whatsappFailed + emailFailed;
  const status = hasPending
    ? "PROCESSING"
    : totalFailed === 0
    ? "COMPLETED"
    : totalOk > 0
    ? "PARTIAL_FAILURE"
    : "FAILED";

  await db
    .update(pushBroadcastCampaignsTable)
    .set({
      pushSent,
      pushFailed,
      whatsappSent,
      whatsappFailed,
      emailSent,
      emailFailed,
      status,
      completedAt: hasPending ? null : new Date(),
    })
    .where(eq(pushBroadcastCampaignsTable.id, campaignId));
}

export async function processCampaignDeliveries(campaignId: number): Promise<void> {
  await ensurePushNotificationsTables();
  const [campaign] = await db
    .select()
    .from(pushBroadcastCampaignsTable)
    .where(eq(pushBroadcastCampaignsTable.id, campaignId))
    .limit(1);
  if (!campaign) return;

  await db
    .update(pushBroadcastCampaignsTable)
    .set({ status: "PROCESSING" })
    .where(eq(pushBroadcastCampaignsTable.id, campaignId));

  const pending = await db
    .select()
    .from(pushBroadcastDeliveriesTable)
    .where(
      and(
        eq(pushBroadcastDeliveriesTable.campaignId, campaignId),
        eq(pushBroadcastDeliveriesTable.status, "PENDING"),
      ),
    );

  const BATCH = 10;
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    await Promise.allSettled(batch.map((d) => processSingleDelivery(d, campaign)));
  }

  await refreshCampaignCounters(campaignId);
}

export async function retryCampaignFailedDeliveries(campaignId: number): Promise<number> {
  await ensurePushNotificationsTables();
  const [campaign] = await db
    .select()
    .from(pushBroadcastCampaignsTable)
    .where(eq(pushBroadcastCampaignsTable.id, campaignId))
    .limit(1);
  if (!campaign) throw new Error("Campaign not found.");

  const failed = await db
    .select()
    .from(pushBroadcastDeliveriesTable)
    .where(
      and(
        eq(pushBroadcastDeliveriesTable.campaignId, campaignId),
        eq(pushBroadcastDeliveriesTable.status, "FAILED"),
      ),
    );

  for (const d of failed) {
    await processSingleDelivery(d, campaign);
  }
  await refreshCampaignCounters(campaignId);
  return failed.length;
}

export async function processDuePushBroadcastRetries(): Promise<number> {
  await ensurePushNotificationsTables();
  const now = new Date();
  const due = await db
    .select()
    .from(pushBroadcastDeliveriesTable)
    .where(
      and(
        eq(pushBroadcastDeliveriesTable.status, "FAILED"),
        lt(pushBroadcastDeliveriesTable.retryCount, pushBroadcastDeliveriesTable.maxRetries),
        isNotNull(pushBroadcastDeliveriesTable.nextRetryAt),
        lte(pushBroadcastDeliveriesTable.nextRetryAt, now),
      ),
    )
    .limit(15);

  const touched = new Set<number>();
  for (const d of due) {
    const [campaign] = await db
      .select()
      .from(pushBroadcastCampaignsTable)
      .where(eq(pushBroadcastCampaignsTable.id, d.campaignId))
      .limit(1);
    if (!campaign) continue;
    await processSingleDelivery(d, campaign);
    touched.add(campaign.id);
  }
  for (const cid of touched) {
    await refreshCampaignCounters(cid);
  }
  return due.length;
}

let retryWorkerTimer: NodeJS.Timeout | null = null;
let retryWorkerRunning = false;

export function startPushBroadcastRetryWorker(): void {
  if (retryWorkerTimer) return;
  retryWorkerTimer = setInterval(async () => {
    if (retryWorkerRunning) return;
    retryWorkerRunning = true;
    try {
      await processDuePushBroadcastRetries();
    } catch (err) {
      console.error("[PushBroadcast Retry Worker] Error:", err);
    } finally {
      retryWorkerRunning = false;
    }
  }, 60_000);
}
