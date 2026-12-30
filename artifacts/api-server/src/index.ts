import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import express from "express";

const apiServerEnv = path.resolve(import.meta.dirname, "../.env");
const rootEnv = path.resolve(import.meta.dirname, "../../../.env");

if (fs.existsSync(apiServerEnv)) {
  dotenv.config({ path: apiServerEnv });
}

if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
}

import app from "./app";
import { startVerificationReminderWorker } from "./lib/verification-reminders";
import { startAppointmentReminderWorker } from "./lib/appointment-reminders";
import { startNotificationRetryWorker } from "./lib/notification-service";
import { startWhatsAppRetryWorker } from "./services/whatsapp/whatsapp.queue";
import { startPushBroadcastRetryWorker } from "./services/push-broadcast.service";
import { validateOpenWaStartupConfig } from "./lib/openwa-client";
import { validateWebPushStartupConfig } from "./lib/web-push-service";
import { ensureNotificationsTables } from "./migrations/ensure_notifications_tables";
import { ensureWhatsAppTables } from "./migrations/ensure_whatsapp_tables";
import { ensurePushNotificationsTables } from "./migrations/ensure_push_notifications_tables";
import { ensureWebsiteVisitorsTable } from "./migrations/create_website_visitors";
import { ensureDonationsTable } from "./migrations/ensure_donations_table";
import { ensureAccountDeletionRequestsTable } from "./migrations/ensure_account_deletion_requests";
import { runMigration as runSoftDeleteMigration } from "./migrations/add_soft_delete";
import { ensureOnlineRescheduleColumns } from "./migrations/ensure_online_reschedule_columns";
import { ensureAuditLogsTable } from "./migrations/ensure_audit_logs";
import { ensureSiteSettingsAndInhouseSchema } from "./migrations/ensure_site_settings_and_inhouse_schema";

/**
 * ------------------------------------------------------------
 * Production React Frontend
 * ------------------------------------------------------------
 *
 * Plesk application root:
 * /httpdocs
 *
 * Frontend build:
 * /httpdocs/artifacts/susruta-hospital/dist/public
 *
 * React Router handles:
 * /admin
 * /doctor
 * /portal
 * /portal/dashboard
 * etc.
 */
const frontendDistPath = path.resolve(
  process.cwd(),
  "artifacts/susruta-hospital/dist/public",
);

// Serve React static files
app.use(express.static(frontendDistPath));

// React SPA fallback
//
// API routes continue to be handled by Express.
// Frontend routes receive index.html so React Router
// can handle the requested URL.
app.get("/{*splat}", (req, res, next) => {
  // Never send API requests to React
  if (
    req.path.startsWith("/api") ||
    req.path.startsWith("/uploads")
  ) {
    return next();
  }

  return res.sendFile(
    path.join(frontendDistPath, "index.html"),
  );
});

/**
 * ------------------------------------------------------------
 * Server
 * ------------------------------------------------------------
 */

const rawPort = process.env["PORT"] || "5000";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, "0.0.0.0", () => {
  console.log(
    `Server listening on port ${port} (http://127.0.0.1:${port})`,
  );

  console.log(
    `Frontend directory: ${frontendDistPath}`,
  );

  startVerificationReminderWorker();
  startAppointmentReminderWorker();
  startNotificationRetryWorker();
  startWhatsAppRetryWorker();
  startPushBroadcastRetryWorker();
  validateOpenWaStartupConfig();
  validateWebPushStartupConfig();
  ensureWhatsAppTables().catch((err) => console.error("[WhatsApp] Table init error:", err));
  ensurePushNotificationsTables().catch((err) => console.error("[WebPush] Table init error:", err));
  ensureNotificationsTables().catch((err) => console.error("ensureNotificationsTables error:", err));
  ensureWebsiteVisitorsTable().catch((err) => console.error("ensureWebsiteVisitorsTable error:", err));
  ensureDonationsTable().catch((err) => console.error("ensureDonationsTable error:", err));
  ensureAccountDeletionRequestsTable().catch((err) => console.error("ensureAccountDeletionRequestsTable error:", err));
  runSoftDeleteMigration().catch((err) => console.error("runSoftDeleteMigration error:", err));
  ensureOnlineRescheduleColumns().catch((err) => console.error("ensureOnlineRescheduleColumns error:", err));
  ensureAuditLogsTable().catch((err) => console.error("ensureAuditLogsTable error:", err));
  ensureSiteSettingsAndInhouseSchema().catch((err) => console.error("ensureSiteSettingsAndInhouseSchema error:", err));
});
