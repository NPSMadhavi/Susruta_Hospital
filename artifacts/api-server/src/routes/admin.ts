import { Router } from "express";
import fs from "fs";
import path from "path";
import multer from "multer";
import * as XLSX from "xlsx";
import { detectCountryFromPhone, validatePatientPhone } from "@workspace/patient-contact";
import { db, pool, siteSettingsTable, patientsTable, loginTokensTable, patientSessionsTable, onlineAppointmentsTable, prescriptionsTable, donationsTable, appointmentsTable, patientDocumentsTable, directCallsTable, patientOtpsTable, medicineOrdersTable, medicineOrderItemsTable, accountDeletionRequestsTable, auditLogsTable } from "@workspace/db";
import { eq, desc, inArray, and, gte, lte, lt, ne, sql, or } from "drizzle-orm";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { z } from "zod/v4";
import { createAdminSession, deleteAdminSession, requireAdmin } from "../lib/auth";
import {
  listAdminNotifications,
  markAdminNotificationRead,
  markAllAdminNotificationsRead,
} from "../lib/admin-notification-center";
import { ensureSiteSettingsAndInhouseSchema } from "../migrations/ensure_site_settings_and_inhouse_schema";
import { deleteAllInHouseAdminSessions } from "../lib/inhouse-admin-auth";
import { sendMagicLink, sendPasswordResetEmail, testSmtpConnection, sendDonationThankYou, sendAccountDeletionConfirmationEmail, encryptSmtpPassword, decryptSmtpPassword, type SmtpConfig } from "../lib/email";
import { addDonationSseClient, broadcastDonationUpdate } from "../lib/donationSse";
import { findExistingFile } from "../lib/prescription-service";
import { ObjectStorageService } from "../lib/objectStorage";

const objectStorageService = new ObjectStorageService();
import {
  formatDeletionRequest,
  syncExpiredDeletionRequests,
  calculateDaysRemaining,
  isCancellationPeriodActive,
} from "../lib/deletion-service";
import {
  normalizeVerificationEmail,
  verificationEmailMatchesPatient,
} from "../lib/verification";
import {
  computeNextPatientId,
  validateManualCounterSetting,
  searchPatients,
  findExistingPatientByPhoneOrEmail,
  registerNewPatientWithNextId,
} from "../lib/patient-id";
import { verifyRecaptcha } from "../lib/recaptcha";
import { logAuditEvent, maskEmail, computeFieldChanges } from "../lib/audit-logger";
import { getFrontendUrl } from "./patient";

const router = Router();
const excelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "susruta2026";

const SETTINGS_FIELDS = [
  "testimonialsEnabled", "appointmentBookingEnabled", "clinicPhone1",
  "clinicPhone2", "clinicEmail", "clinicAddress", "workingHours",
  "smtpHost", "smtpPort", "smtpUser", "smtpPass", "smtpSecure",
  "smtpFromName", "smtpFromEmail", "smtpSubscriberFrom",
  "meetingLink",
] as const;

router.post("/login", verifyRecaptcha("admin_login"), async (req, res) => {
  const { username, password } = req.body;
  if (username !== ADMIN_USERNAME || password !== ADMIN_PASSWORD) {
    res.locals.auditLogged = true;
    await logAuditEvent({
      action: "ADMIN_LOGIN_FAILED",
      module: "auth",
      portal: "Admin Portal",
      actorName: typeof username === "string" ? username : "Unknown",
      actorRole: "admin",
      targetType: "admin",
      entityLabel: typeof username === "string" ? username : "Admin",
      status: "failure",
      ipAddress: req.ip || null,
    }).catch(() => {});
    res.status(401).json({ error: "invalid_credentials", message: "Invalid username or password" });
    return;
  }
  const token = await createAdminSession();
  res.cookie("admin_session", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  res.locals.auditLogged = true;
  await logAuditEvent({
    action: "ADMIN_LOGIN_SUCCESS",
    module: "auth",
    portal: "Admin Portal",
    actorName: ADMIN_USERNAME,
    actorRole: "admin",
    targetType: "admin",
    entityLabel: ADMIN_USERNAME,
    status: "success",
    ipAddress: req.ip || null,
  }).catch(() => {});
  res.json({ success: true, message: "Logged in successfully" });
});

router.post("/logout", async (req, res) => {
  const token = req.cookies?.admin_session;
  if (token) {
    await deleteAdminSession(token);
    res.clearCookie("admin_session");
  }
  res.locals.auditLogged = true;
  await logAuditEvent({
    action: "ADMIN_LOGOUT",
    module: "auth",
    portal: "Admin Portal",
    actorName: ADMIN_USERNAME,
    actorRole: "admin",
    targetType: "admin",
    entityLabel: ADMIN_USERNAME,
    status: "success",
    ipAddress: req.ip || null,
  }).catch(() => {});
  res.json({ success: true, message: "Logged out" });
});

router.get("/me", async (req, res) => {
  const token = req.cookies?.admin_session;
  if (!token) {
    res.status(401).json({ error: "unauthorized", message: "Not authenticated" });
    return;
  }
  const { verifyAdminSession } = await import("../lib/auth");
  const valid = await verifyAdminSession(token);
  if (!valid) {
    res.status(401).json({ error: "unauthorized", message: "Session expired or invalid" });
    return;
  }
  res.json({ username: ADMIN_USERNAME, isAdmin: true });
});

async function getOrCreateSettings() {
  await ensureSiteSettingsAndInhouseSchema();
  let [settings] = await db.select().from(siteSettingsTable);
  if (!settings) {
    [settings] = await db
      .insert(siteSettingsTable)
      .values({
        testimonialsEnabled: true,
        appointmentBookingEnabled: true,
        clinicPhone1: "9492068180",
        clinicPhone2: "0877-2220663",
        clinicEmail: null,
        clinicAddress: "119, Ramulavari North Mada Street, Tirupati - 517 507",
        workingHours: "Mon-Sat: 10:00 AM - 1:30 PM, 6:00 PM - 10:00 PM | Sun: 10:00 AM - 1:00 PM",
        smtpFromName: "Susruta Hospital",
        smtpFromEmail: "noreply@susrutahospital.com",
        smtpSubscriberFrom: "updates@susrutahospital.com",
        smtpSecure: false,
      })
      .returning();
  }
  return settings;
}

function serializeSettings(s: typeof siteSettingsTable.$inferSelect) {
  return {
    testimonialsEnabled: s.testimonialsEnabled,
    appointmentBookingEnabled: s.appointmentBookingEnabled,
    clinicPhone1: s.clinicPhone1,
    clinicPhone2: s.clinicPhone2,
    clinicEmail: s.clinicEmail,
    clinicAddress: s.clinicAddress,
    workingHours: s.workingHours,
    smtpHost: s.smtpHost,
    smtpPort: s.smtpPort,
    smtpUser: s.smtpUser,
    smtpPass: s.smtpPass ? "••••••••" : null,
    smtpSecure: s.smtpSecure,
    smtpFromName: s.smtpFromName,
    smtpFromEmail: s.smtpFromEmail,
    smtpSubscriberFrom: s.smtpSubscriberFrom,
    smtpConfigured: !!(s.smtpHost && s.smtpUser && s.smtpPass),
    doctorPortalConfigured: !!s.doctorPasswordHash,
    pharmacyPortalConfigured: !!s.pharmacyPasswordHash,
    inhouseAdminPortalConfigured: !!s.inhouseAdminPasswordHash,
    meetingLink: s.meetingLink ?? null,
    phonepeQrObjectPath: s.phonepeQrObjectPath ?? null,
    patientIdPrefix: s.patientIdPrefix,
    patientIdCurrentNumber: s.patientIdCurrentNumber,
    // Computed: current patient ID display (last assigned)
    currentPatientId: s.patientIdCurrentNumber > 0
      ? `${s.patientIdPrefix}${s.patientIdCurrentNumber.toString().padStart(s.patientIdPrefix.length === 1 ? 3 : s.patientIdPrefix.length === 2 ? 2 : 1, "0")}`
      : null,
    nextPatientId: computeNextPatientId(s.patientIdPrefix, s.patientIdCurrentNumber),
  };
}

function serializePublicSettings(s: typeof siteSettingsTable.$inferSelect) {
  return {
    testimonialsEnabled: s.testimonialsEnabled,
    appointmentBookingEnabled: s.appointmentBookingEnabled,
    clinicPhone1: s.clinicPhone1,
    clinicPhone2: s.clinicPhone2,
    clinicEmail: s.clinicEmail,
    clinicAddress: s.clinicAddress,
    workingHours: s.workingHours,
    meetingLink: s.meetingLink ?? null,
    phonepeQrObjectPath: s.phonepeQrObjectPath ?? null,
  };
}

router.get("/settings", async (req, res) => {
  try {
    const settings = await getOrCreateSettings();
    const token = req.cookies?.admin_session || req.headers.authorization?.replace("Bearer ", "");
    const { verifyAdminSession } = await import("../lib/auth");
    const isAdmin = token ? await verifyAdminSession(token) : false;
    res.json(isAdmin ? serializeSettings(settings) : serializePublicSettings(settings));
  } catch (err: any) {
    console.error("[Admin Settings GET Error]:", err);
    res.status(500).json({
      error: "settings_load_error",
      message: "Unable to load hospital settings right now. Please try again.",
    });
  }
});

router.patch("/settings", requireAdmin, async (req, res) => {
  try {
    const updates: Record<string, unknown> = {};
    for (const key of SETTINGS_FIELDS) {
      if (req.body[key] !== undefined) {
        if (key === "smtpPass") {
          if (req.body[key] === "••••••••") continue;
          const rawPass = typeof req.body[key] === "string" ? req.body[key].trim() : "";
          updates[key] = rawPass ? encryptSmtpPassword(rawPass) : null;
          continue;
        }
        if (key === "smtpPort") {
          const parsedPort = parseInt(String(req.body[key]), 10);
          if (isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
            res.status(400).json({ error: "invalid_smtp_port", message: "SMTP port must be between 1 and 65535." });
            return;
          }
          updates[key] = parsedPort;
          continue;
        }
        if (key === "smtpHost" || key === "smtpUser" || key === "smtpFromName" || key === "smtpFromEmail" || key === "smtpSubscriberFrom") {
          const val = typeof req.body[key] === "string" ? req.body[key].trim() : "";
          if ((key === "smtpFromEmail" || key === "smtpSubscriberFrom") && val && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
            res.status(400).json({ error: "invalid_smtp_email", message: `Invalid email address for ${key}.` });
            return;
          }
          updates[key] = val || null;
          continue;
        }
        updates[key] = req.body[key];
      }
    }
    // Handle doctor password separately — hash before storing
    if (req.body.doctorPassword && req.body.doctorPassword.trim()) {
      updates.doctorPasswordHash = await bcrypt.hash(req.body.doctorPassword, 12);
    }
    // Handle pharmacy password separately — hash before storing
    if (req.body.pharmacyPassword && req.body.pharmacyPassword.trim()) {
      updates.pharmacyPasswordHash = await bcrypt.hash(req.body.pharmacyPassword, 12);
    }
    // Handle In-House Admin password separately — hash before storing and invalidate active sessions
    let inhouseAdminPasswordUpdated = false;
    if (typeof req.body.inhouseAdminPassword === "string" && req.body.inhouseAdminPassword.trim()) {
      updates.inhouseAdminPasswordHash = await bcrypt.hash(req.body.inhouseAdminPassword, 12);
      inhouseAdminPasswordUpdated = true;
    }
    // Handle PhonePe QR object path
    if (req.body.phonepeQrObjectPath !== undefined) {
      updates.phonepeQrObjectPath = req.body.phonepeQrObjectPath;
    }
    // Patient ID counter — admin can manually set prefix (A-Z, AA-ZZ, or AAA-ZZZ) and current number
    let targetPrefix: string | undefined = undefined;
    let targetNumber: number | undefined = undefined;

    if (req.body.patientIdPrefix !== undefined) {
      const prefix = String(req.body.patientIdPrefix).toUpperCase().trim();
      if (/^[A-Z]{1,3}$/.test(prefix)) {
        targetPrefix = prefix;
      } else {
        res.status(400).json({
          error: "invalid_prefix",
          message: "Patient ID Prefix must be 1 to 3 uppercase letters (A-Z, AA-ZZ, AAA-ZZZ).",
        });
        return;
      }
    }

    if (req.body.patientIdCurrentNumber !== undefined) {
      const num = parseInt(String(req.body.patientIdCurrentNumber), 10);
      if (isNaN(num) || num < 0) {
        res.status(400).json({
          error: "invalid_number",
          message: "Current Number must be a valid non-negative integer.",
        });
        return;
      }
      targetNumber = num;
    }

    if (targetPrefix !== undefined || targetNumber !== undefined) {
      const existing = await getOrCreateSettings();
      const resolvedPrefix = targetPrefix ?? existing.patientIdPrefix ?? "A";
      const resolvedNumber = targetNumber ?? existing.patientIdCurrentNumber ?? 0;

      const validation = await validateManualCounterSetting(resolvedPrefix, resolvedNumber);
      if (!validation.valid) {
        res.status(400).json({
          error: "counter_collision",
          message: validation.error,
          nextCode: validation.nextCode,
        });
        return;
      }

      updates.patientIdPrefix = resolvedPrefix;
      updates.patientIdCurrentNumber = resolvedNumber;
    }

    updates.updatedAt = new Date();

    const existing = await getOrCreateSettings();

    const effectiveHost = (updates.smtpHost !== undefined ? updates.smtpHost : existing.smtpHost) as string | null;
    const effectiveUser = (updates.smtpUser !== undefined ? updates.smtpUser : existing.smtpUser) as string | null;
    const effectivePass = (updates.smtpPass !== undefined ? updates.smtpPass : existing.smtpPass) as string | null;
    if ((effectiveUser || effectivePass) && (!effectiveHost || !effectiveUser || !effectivePass)) {
      res.status(400).json({
        error: "incomplete_smtp",
        message: "SMTP Host, Username, and Password are all required when configuring Admin SMTP.",
      });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(siteSettingsTable)
        .set(updates)
        .where(eq(siteSettingsTable.id, existing.id))
        .returning();

      const changes = computeFieldChanges(existing as any, row as any, SETTINGS_FIELDS as unknown as string[]);
      res.locals.auditLogged = true;
      await logAuditEvent(
        {
          action: "ADMIN_SETTINGS_UPDATED",
          module: "settings",
          portal: "Admin Portal",
          actorName: ADMIN_USERNAME,
          actorRole: "admin",
          targetType: "settings",
          targetId: row.id,
          entityLabel: "Hospital Settings",
          status: "success",
          changes,
          ipAddress: req.ip || null,
        },
        tx
      );
      return row;
    });

    if (inhouseAdminPasswordUpdated) {
      await deleteAllInHouseAdminSessions();
    }

    res.json(serializeSettings(updated));
  } catch (err: any) {
    console.error("[Admin Settings PATCH Error]:", err);
    res.status(500).json({
      error: "settings_save_error",
      message: "Unable to save hospital settings right now. Please try again.",
    });
  }
});

// ── SMTP Test ─────────────────────────────────────────────────
router.post("/smtp-test", requireAdmin, async (req, res) => {
  const { host, port, user, pass, secure, fromName, fromEmail, subscriberFrom, testTo } = req.body;
  const trimmedHost = typeof host === "string" ? host.trim() : "";
  const trimmedUser = typeof user === "string" ? user.trim() : "";
  const trimmedTestTo = typeof testTo === "string" ? testTo.trim() : "";
  const trimmedFromEmail = typeof fromEmail === "string" ? fromEmail.trim() : "";
  const trimmedSubFrom = typeof subscriberFrom === "string" ? subscriberFrom.trim() : "";
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  if (!trimmedHost || !trimmedUser || !trimmedTestTo) {
    res.status(400).json({ error: "missing_fields", message: "Host, username, and test recipient email are required." });
    return;
  }
  if (!emailRegex.test(trimmedTestTo)) {
    res.status(400).json({ error: "invalid_test_email", message: "Please enter a valid test recipient email address." });
    return;
  }
  if (trimmedFromEmail && !emailRegex.test(trimmedFromEmail)) {
    res.status(400).json({ error: "invalid_from_email", message: "Please enter a valid From Email address." });
    return;
  }
  if (trimmedSubFrom && !emailRegex.test(trimmedSubFrom)) {
    res.status(400).json({ error: "invalid_subscriber_email", message: "Please enter a valid Subscriber From email address." });
    return;
  }
  const parsedPort = port !== undefined && port !== null && port !== "" ? parseInt(String(port), 10) : 587;
  if (isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    res.status(400).json({ error: "invalid_port", message: "SMTP port must be between 1 and 65535." });
    return;
  }

  // If the password is the masked placeholder, use the stored encrypted password from DB
  let resolvedPass = typeof pass === "string" ? pass.trim() : "";
  if (!resolvedPass || resolvedPass === "••••••••") {
    const settings = await getOrCreateSettings();
    if (!settings.smtpPass) {
      res.status(400).json({ error: "missing_password", message: "No SMTP password saved yet. Please enter your password and save settings first." });
      return;
    }
    try {
      resolvedPass = decryptSmtpPassword(settings.smtpPass);
    } catch (decErr: any) {
      res.status(400).json({ error: "smtp_password_error", message: decErr?.message || "Failed to read stored SMTP password." });
      return;
    }
  }

  const resolvedFromEmail = trimmedFromEmail || trimmedUser;
  const cfg: SmtpConfig = {
    host: trimmedHost,
    port: parsedPort,
    user: trimmedUser,
    pass: resolvedPass.replace(/\s+/g, ""),
    secure: !!secure,
    fromName: (typeof fromName === "string" ? fromName.trim() : "") || "Susruta Hospital",
    fromEmail: resolvedFromEmail,
    subscriberFrom: trimmedSubFrom || resolvedFromEmail,
  };

  try {
    await testSmtpConnection(cfg, trimmedTestTo);
    res.json({
      success: true,
      message: `Test email sent to ${trimmedTestTo} from ${cfg.fromEmail} via ${cfg.host}:${cfg.port}.`,
    });
  } catch (err: any) {
    res.status(400).json({ error: "smtp_error", message: err?.message || "SMTP connection failed." });
  }
});

// ── GET /admin/patients/search — search patients by Patient ID, Phone, or Name ──
router.get("/patients/search", requireAdmin, async (req, res) => {
  const query = req.query.query ? String(req.query.query).trim() : "";
  if (!query) {
    res.json([]);
    return;
  }
  try {
    const results = await searchPatients(query);
    res.json(results);
  } catch (err: any) {
    console.error("Admin patient search error:", err);
    res.status(500).json({ error: "search_error", message: "Failed to search patients." });
  }
});

// ── GET /admin/patients — list all registered patients ────────
router.get("/patients", requireAdmin, async (_req, res) => {
  try {
    const patients = await db
      .select({
        id: patientsTable.id,
        patientCode: patientsTable.patientCode,
        name: patientsTable.name,
        age: patientsTable.age,
        gender: patientsTable.gender,
        email: patientsTable.email,
        phone: patientsTable.phone,
        address: patientsTable.address,
        avatarUrl: patientsTable.avatarUrl,
        emailVerified: patientsTable.emailVerified,
        createdAt: patientsTable.createdAt,
      })
      .from(patientsTable)
      .where(eq(patientsTable.deleteColumn, 0))
      .orderBy(desc(patientsTable.createdAt));
    res.json(patients);
  } catch (err) {
    console.error("Admin patients list error:", err);
    res.status(500).json({ error: "Failed to fetch patients" });
  }
});

// ── POST /admin/patients/import — bulk import patients from Excel/CSV ──
router.post("/patients/import", requireAdmin, excelUpload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "no_file", message: "Please upload an Excel (.xlsx or .xls) or CSV file." });
    return;
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(req.file.buffer, { type: "buffer" });
  } catch {
    res.status(400).json({ error: "invalid_file", message: "Could not read the file. Please upload a valid Excel or CSV file." });
    return;
  }

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    res.status(400).json({ error: "empty_file", message: "The uploaded file does not contain any sheets." });
    return;
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rows: Record<string, any>[] = XLSX.utils.sheet_to_json(sheet, { defval: "" });
  if (rows.length === 0) {
    res.status(400).json({ error: "empty_file", message: "The file has no data rows." });
    return;
  }

  function findCol(row: Record<string, any>, ...keys: string[]): string {
    const normalizedKeys = keys.map((k) => k.toLowerCase().replace(/[^a-z0-9]/g, ""));
    for (const key of normalizedKeys) {
      for (const col of Object.keys(row)) {
        if (col.toLowerCase().replace(/[^a-z0-9]/g, "") === key) {
          return String(row[col] ?? "").trim();
        }
      }
    }
    return "";
  }

  function normalizeGender(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    if (lower === "m" || lower === "male") return "Male";
    if (lower === "f" || lower === "female") return "Female";
    if (lower === "o" || lower === "other") return "Other";
    return trimmed.slice(0, 20);
  }

  let imported = 0;
  let skippedDuplicates = 0;
  let failed = 0;
  const errors: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNum = i + 2;

    const rawName = findCol(row, "patient name", "name", "full name", "patientname", "fullname");
    const rawAge = findCol(row, "age");
    const rawGender = findCol(row, "gender", "sex");
    const rawPhone = findCol(row, "phone number", "phone", "mobile", "mobile number", "contact", "contact number", "phonenumber");
    const rawEmail = findCol(row, "email", "email address", "emailaddress");
    const rawAddress = findCol(row, "address / location", "address/location", "address", "location", "addresslocation");

    // Skip completely empty trailing rows
    if (!rawName && !rawAge && !rawGender && !rawPhone && !rawEmail && !rawAddress) {
      continue;
    }

    const name = rawName.trim();
    if (name.length < 2 || name.length > 255) {
      failed++;
      errors.push(`Row ${rowNum}: Patient Name is required (2–255 characters).`);
      continue;
    }

    if (!rawPhone) {
      failed++;
      errors.push(`Row ${rowNum} (${name}): Phone Number is required.`);
      continue;
    }

    const detectedCountry = detectCountryFromPhone(rawPhone);
    const phoneValidation = validatePatientPhone(rawPhone, detectedCountry?.code || "IN");
    if (!phoneValidation.valid) {
      failed++;
      errors.push(`Row ${rowNum} (${name}): ${phoneValidation.message}`);
      continue;
    }
    const phone = phoneValidation.e164;

    let age: number | null = null;
    if (rawAge) {
      if (!/^\d+$/.test(rawAge)) {
        failed++;
        errors.push(`Row ${rowNum} (${name}): Age "${rawAge}" must be a whole number.`);
        continue;
      }
      const parsedAge = parseInt(rawAge, 10);
      if (parsedAge < 1 || parsedAge > 150) {
        failed++;
        errors.push(`Row ${rowNum} (${name}): Age must be between 1 and 150.`);
        continue;
      }
      age = parsedAge;
    }

    const gender = normalizeGender(rawGender);

    let email: string | null = null;
    if (rawEmail) {
      const cleanEmail = rawEmail.trim().toLowerCase();
      if (!z.string().email().max(255).safeParse(cleanEmail).success) {
        failed++;
        errors.push(`Row ${rowNum} (${name}): Invalid email "${rawEmail}".`);
        continue;
      }
      email = cleanEmail;
    }

    const address = rawAddress ? rawAddress.trim() : null;

    try {
      // Reuse existing duplicate validation (active patients by 10-digit phone or lowercased email)
      const existing = await findExistingPatientByPhoneOrEmail(phone, email);
      if (existing) {
        skippedDuplicates++;
        errors.push(`Row ${rowNum} (${name}): Skipped duplicate (matches existing patient ${existing.patientCode || existing.name}).`);
        continue;
      }

      // Guard unique email constraint against soft-deleted records without overwriting
      if (email) {
        const [existingEmailRow] = await db
          .select({ id: patientsTable.id })
          .from(patientsTable)
          .where(sql`lower(${patientsTable.email}) = ${email}`)
          .limit(1);
        if (existingEmailRow) {
          skippedDuplicates++;
          errors.push(`Row ${rowNum} (${name}): Skipped duplicate email "${email}".`);
          continue;
        }
      }

      // Reuse existing atomic Patient ID generation & registration status logic
      await registerNewPatientWithNextId({
        name,
        age,
        gender,
        phone,
        email,
        address,
        emailVerified: false,
      });
      imported++;
    } catch (err: any) {
      failed++;
      errors.push(`Row ${rowNum} (${name}): ${err?.message || "Failed to import patient."}`);
    }
  }

  const adminId = (req as any).adminSession?.id ?? null;
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || req.socket.remoteAddress || null;
  logAuditEvent({
    action: "PATIENTS_EXCEL_IMPORT",
    adminId,
    targetType: "patient",
    status: failed > 0 ? "partial" : "success",
    details: { imported, skippedDuplicates, failed },
    ipAddress,
  }).catch(() => {});

  res.json({
    imported,
    skippedDuplicates,
    failed,
    total: imported + skippedDuplicates + failed,
    errors: errors.slice(0, 50),
  });
});

// ── GET /admin/patients/export — export all unique patients as Excel ──
router.get("/patients/export", requireAdmin, async (_req, res) => {
  try {
    const patients = await db
      .select({
        id: patientsTable.id,
        patientCode: patientsTable.patientCode,
        name: patientsTable.name,
        age: patientsTable.age,
        gender: patientsTable.gender,
        email: patientsTable.email,
        phone: patientsTable.phone,
        address: patientsTable.address,
        avatarUrl: patientsTable.avatarUrl,
        emailVerified: patientsTable.emailVerified,
        createdAt: patientsTable.createdAt,
      })
      .from(patientsTable)
      .where(eq(patientsTable.deleteColumn, 0))
      .orderBy(desc(patientsTable.createdAt));

    const seenIds = new Set<number>();
    const seenCodes = new Set<string>();
    const uniquePatients = patients.filter((p) => {
      if (seenIds.has(p.id)) return false;
      seenIds.add(p.id);
      if (p.patientCode) {
        if (seenCodes.has(p.patientCode)) return false;
        seenCodes.add(p.patientCode);
      }
      return true;
    });

    const exportRows = uniquePatients.map((p) => ({
      "Patient ID": p.patientCode || "",
      "Name": p.name,
      "Age": p.age ?? "",
      "Gender": p.gender ?? "",
      "Email": p.email ?? "",
      "Phone": p.phone || "",
      "Address": p.address ?? "",
      "Registered": new Date(p.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }),
      "Status": p.email ? (p.emailVerified ? "Verified" : "Unverified") : "—",
    }));

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(exportRows);
    XLSX.utils.book_append_sheet(wb, ws, "Patients");
    const buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

    const dateTag = new Date().toISOString().split("T")[0];
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="patients-${dateTag}.xlsx"`);
    res.send(buffer);
  } catch (err) {
    console.error("Admin patients export error:", err);
    res.status(500).json({ error: "export_error", message: "Failed to export patients." });
  }
});

const UpdatePatientBody = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(255).or(z.literal("")).nullable().optional(),
  phone: z.string().trim().max(20).nullable().optional(),
  address: z.string().trim().nullable().optional(),
  age: z.number().int().min(0).max(150).nullable().optional(),
  gender: z.string().trim().max(20).nullable().optional(),
});

// ── PATCH /admin/patients/:id — edit patient contact details ───
router.patch("/patients/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id", message: "Invalid patient ID." }); return; }

  const parsed = UpdatePatientBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_error",
      message: "Name must be at least 2 characters. Phone number must be 20 characters or fewer.",
    });
    return;
  }

  const name = parsed.data.name;
  const rawEmail = parsed.data.email ? parsed.data.email.trim().toLowerCase() : null;
  const email = rawEmail || null;
  const phone = parsed.data.phone?.trim() || null;
  const address = parsed.data.address !== undefined ? (parsed.data.address?.trim() || null) : undefined;
  const age = parsed.data.age !== undefined ? parsed.data.age : undefined;
  const gender = parsed.data.gender !== undefined ? (parsed.data.gender?.trim() || null) : undefined;

  try {
    const [patient] = await db.select().from(patientsTable).where(and(eq(patientsTable.id, id), eq(patientsTable.deleteColumn, 0)));
    if (!patient) { res.status(404).json({ error: "not_found", message: "Patient not found." }); return; }

    const emailChanged = email
      ? !verificationEmailMatchesPatient(patient.email, email)
      : Boolean(patient.email);

    if (email && emailChanged) {
      const [duplicate] = await db
        .select({ id: patientsTable.id })
        .from(patientsTable)
        .where(and(
          sql`lower(${patientsTable.email}) = ${email}`,
          ne(patientsTable.id, id),
          eq(patientsTable.deleteColumn, 0),
        ))
        .limit(1);
      if (duplicate) {
        res.status(409).json({
          error: "email_taken",
          message: "Another patient is already using that email address.",
        });
        return;
      }
    }

    const verificationToken = email && emailChanged ? randomBytes(48).toString("hex") : null;
    const verificationExpiresAt = email && emailChanged
      ? new Date(Date.now() + 24 * 60 * 60 * 1000)
      : null;
    let updatedPatient: typeof patientsTable.$inferSelect | undefined;

    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(patientsTable)
        .set({
          name,
          email,
          phone,
          ...(address !== undefined ? { address } : {}),
          ...(age !== undefined ? { age } : {}),
          ...(gender !== undefined ? { gender } : {}),
          ...(emailChanged ? {
            emailVerified: false,
            verificationReminderClaimedAt: null,
            verificationReminderClaimId: null,
            verificationReminderPendingAt: null,
            verificationReminderPendingTokenId: null,
            verificationReminderDispatchStartedAt: null,
          } : {}),
        })
        .where(eq(patientsTable.id, id))
        .returning();

      if (!updated) throw new Error("Patient update returned no record.");
      updatedPatient = updated;

      if (email && emailChanged && verificationToken && verificationExpiresAt) {
        await tx
          .update(loginTokensTable)
          .set({ used: true })
          .where(eq(loginTokensTable.patientId, id));
        await tx.insert(loginTokensTable).values({
          token: verificationToken,
          patientId: id,
          nextUrl: "/portal/dashboard?verified=true",
          verificationEmail: normalizeVerificationEmail(email),
          expiresAt: verificationExpiresAt,
          used: false,
        });
      }
    });

    let verificationEmailSent: boolean | null = null;
    if (email && emailChanged && verificationToken) {
      let frontendUrl: string;
      if (process.env.REPLIT_DEPLOYMENT === "1") {
        frontendUrl = process.env.APP_URL || "https://susrutahospital.com";
      } else {
        const domain = process.env.REPLIT_DEV_DOMAIN;
        frontendUrl = domain ? `https://${domain}` : (process.env.APP_URL || "https://susrutahospital.com");
      }

      try {
        verificationEmailSent = await sendMagicLink({
          to: email,
          name,
          verifyUrl: `${frontendUrl}/api/patient/auth/verify?token=${verificationToken}`,
          isNewAccount: true,
        });
      } catch (err) {
        verificationEmailSent = false;
        console.error("Admin patient verification email error:", err);
      }
    }

    if (!updatedPatient) throw new Error("Patient update failed.");
    const responsePatient = {
      id: updatedPatient.id,
      patientCode: updatedPatient.patientCode,
      name: updatedPatient.name,
      age: updatedPatient.age,
      gender: updatedPatient.gender,
      email: updatedPatient.email,
      phone: updatedPatient.phone,
      address: updatedPatient.address,
      emailVerified: updatedPatient.emailVerified,
      createdAt: updatedPatient.createdAt,
    };

    const message = !emailChanged
      ? "Patient record updated successfully."
      : email
        ? verificationEmailSent
          ? `Patient record updated. A verification email was sent to ${email}.`
          : "Patient record updated, but the verification email could not be sent. Check SMTP settings and resend it when ready."
        : "Patient record updated successfully.";

    res.json({
      success: true,
      patient: responsePatient,
      emailChanged,
      verificationEmailSent,
      message,
    });
  } catch (err: any) {
    if (err?.code === "23505") {
      res.status(409).json({
        error: "email_taken",
        message: "Another patient is already using that email address.",
      });
      return;
    }
    console.error("Admin patient update error:", err);
    res.status(500).json({ error: "update_failed", message: "Could not update patient. Please try again." });
  }
});

// ── POST /admin/patients/:id/resend-verification ───────────────
router.post("/patients/:id/resend-verification", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, id));
  if (!patient) { res.status(404).json({ error: "not_found" }); return; }
  if (!patient.email) {
    res.status(400).json({ error: "no_email", message: "Patient does not have an email address." });
    return;
  }
  if (patient.emailVerified) {
    res.status(400).json({ error: "already_verified", message: "Email is already verified." });
    return;
  }

  // Invalidate old tokens
  await db.update(loginTokensTable).set({ used: true }).where(eq(loginTokensTable.patientId, id));

  const token = randomBytes(48).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.insert(loginTokensTable).values({
    token,
    patientId: id,
    nextUrl: "/portal/dashboard?verified=true",
    verificationEmail: normalizeVerificationEmail(patient.email),
    expiresAt,
    used: false,
  });

  let frontendUrl: string;
  if (process.env.REPLIT_DEPLOYMENT === "1") {
    frontendUrl = process.env.APP_URL || "https://susrutahospital.com";
  } else {
    const domain = process.env.REPLIT_DEV_DOMAIN;
    frontendUrl = domain ? `https://${domain}` : (process.env.APP_URL || "https://susrutahospital.com");
  }
  const verifyUrl = `${frontendUrl}/api/patient/auth/verify?token=${token}`;

  try {
    const sent = await sendMagicLink({
      to: patient.email,
      name: patient.name,
      verifyUrl,
      isNewAccount: true,
    });
    if (!sent) {
      res.status(503).json({
        error: "email_delivery_failed",
        message: "The verification link was created, but the email could not be sent. Check SMTP settings and try again.",
      });
      return;
    }
  } catch (error) {
    console.error("Admin resend verification email error:", error);
    res.status(503).json({
      error: "email_delivery_failed",
      message: "The verification link was created, but the email could not be sent. Check SMTP settings and try again.",
    });
    return;
  }

  res.json({ success: true, message: `Verification email sent to ${patient.email}` });
});

// ── POST /admin/patients/:id/reset-password ───────────────────
router.post("/patients/:id/reset-password", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id", message: "Invalid patient ID." });
    return;
  }

  const [patient] = await db
    .select()
    .from(patientsTable)
    .where(and(eq(patientsTable.id, id), eq(patientsTable.deleteColumn, 0)));

  if (!patient) {
    res.status(404).json({ error: "not_found", message: "Patient not found." });
    return;
  }

  if (!patient.email || !patient.email.trim()) {
    res.status(400).json({
      error: "no_email",
      message: "This patient does not have a registered email address. Please edit their profile to add an email address first.",
    });
    return;
  }

  const normalizedEmail = normalizeVerificationEmail(patient.email);
  const adminId = (req as any).adminSession?.id ?? null;
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || req.socket.remoteAddress || null;
  const masked = maskEmail(normalizedEmail);

  // 1. Record Audit Log: Admin initiated password reset (must precede email dispatch)
  try {
    await logAuditEvent({
      action: "PASSWORD_RESET_INITIATED",
      adminId,
      targetType: "patient",
      targetId: patient.id,
      status: "initiated",
      details: {
        patientCode: patient.patientCode,
        patientName: patient.name,
        maskedEmail: masked,
      },
      ipAddress,
    });
  } catch (auditErr: any) {
    console.error("Critical: Failed to persist password reset initiation audit log:", auditErr);
    res.status(500).json({
      error: "audit_log_failed",
      message: "Unable to send the password reset email. Please try again.",
    });
    return;
  }

  // 2. Invalidate any previously issued unused reset tokens for this patient
  await db
    .update(loginTokensTable)
    .set({ used: true })
    .where(
      and(
        eq(loginTokensTable.patientId, id),
        eq(loginTokensTable.nextUrl, "__password_reset__"),
        eq(loginTokensTable.used, false)
      )
    );

  // 3. Generate a cryptographically secure, unique password reset token
  const token = randomBytes(48).toString("hex");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  await db.insert(loginTokensTable).values({
    token,
    patientId: id,
    nextUrl: "__password_reset__",
    verificationEmail: normalizedEmail,
    expiresAt,
    used: false,
  });

  // 4. Construct the reset URL pointing to the patient password reset interface
  const frontendUrl = getFrontendUrl(req);
  const resetUrl = `${frontendUrl}/portal/login?reset_token=${token}`;

  // 5. Dispatch email
  try {
    const sent = await sendPasswordResetEmail({
      to: normalizedEmail,
      name: patient.name,
      resetUrl,
      isAdminInitiated: true,
    });

    if (!sent) {
      await logAuditEvent({
        action: "PASSWORD_RESET_EMAIL_FAILED",
        adminId,
        targetType: "patient",
        targetId: patient.id,
        status: "failure",
        details: {
          patientCode: patient.patientCode,
          maskedEmail: masked,
          reason: "SMTP service is not configured or email delivery rejected.",
        },
        ipAddress,
      });

      res.status(502).json({
        success: false,
        error: "email_delivery_failed",
        message: "Unable to send the password reset email. Please try again.",
        maskedEmail: masked,
      });
      return;
    }

    // 6. Record Audit Log: Password reset email dispatched successfully
    await logAuditEvent({
      action: "PASSWORD_RESET_EMAIL_SENT",
      adminId,
      targetType: "patient",
      targetId: patient.id,
      status: "success",
      details: {
        patientCode: patient.patientCode,
        maskedEmail: masked,
      },
      ipAddress,
    });

    res.json({
      success: true,
      maskedEmail: masked,
      message: `Password reset email successfully sent to ${masked}. The patient can use the link to create a new password.`,
    });
  } catch (err: any) {
    console.error("Admin reset patient password email error:", err);

    try {
      await logAuditEvent({
        action: "PASSWORD_RESET_EMAIL_FAILED",
        adminId,
        targetType: "patient",
        targetId: patient.id,
        status: "failure",
        details: {
          patientCode: patient.patientCode,
          maskedEmail: masked,
          reason: err?.message || "Unknown mail transport exception",
        },
        ipAddress,
      });
    } catch (auditErr) {
      console.error("Failed to log failure audit event:", auditErr);
    }

    res.status(502).json({
      success: false,
      error: "email_delivery_failed",
      message: "Unable to send the password reset email. Please try again.",
      maskedEmail: masked,
    });
  }
});

// ── DELETE /admin/patients/:id ─────────────────────────────────
router.delete("/patients/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const [patient] = await db.select().from(patientsTable).where(and(eq(patientsTable.id, id), eq(patientsTable.deleteColumn, 0)));
  if (!patient) { res.status(404).json({ error: "not_found" }); return; }

  const patientEmail = patient.email ? normalizeVerificationEmail(patient.email) : null;
  const patientPhone = patient.phone || null;

  // Find all patient record IDs matching ID, email, or phone
  const matchingPatients = await db.select({ id: patientsTable.id }).from(patientsTable).where(
    and(
      eq(patientsTable.deleteColumn, 0),
      or(
        eq(patientsTable.id, id),
        ...(patientEmail ? [eq(patientsTable.email, patientEmail)] : []),
        ...(patientPhone ? [eq(patientsTable.phone, patientPhone)] : [])
      )
    )
  );
  const allPatientIds = Array.from(new Set(matchingPatients.map(p => p.id)));

  // Find all online appointments matching patient IDs
  const onlineAppts = await db.select({ id: onlineAppointmentsTable.id }).from(onlineAppointmentsTable).where(
    and(
      inArray(onlineAppointmentsTable.patientId, allPatientIds),
      eq(onlineAppointmentsTable.deleteColumn, 0)
    )
  );
  const onlineApptIds = onlineAppts.map(a => a.id);

  // Find all physical appointments matching patient IDs, email, or phone
  const physicalAppts = await db.select({ id: appointmentsTable.id }).from(appointmentsTable).where(
    and(
      eq(appointmentsTable.deleteColumn, 0),
      or(
        inArray(appointmentsTable.patientId, allPatientIds),
        ...(patientEmail ? [eq(appointmentsTable.patientEmail, patientEmail)] : []),
        ...(patientPhone ? [eq(appointmentsTable.patientPhone, patientPhone)] : [])
      )
    )
  );
  const physicalApptIds = physicalAppts.map(a => a.id);

  // Soft-delete prescriptions tied to online appointments or physical appointments
  if (onlineApptIds.length > 0) {
    await db.update(prescriptionsTable).set({ deleteColumn: 1 }).where(and(inArray(prescriptionsTable.onlineAppointmentId, onlineApptIds), eq(prescriptionsTable.deleteColumn, 0)));
  }
  if (physicalApptIds.length > 0) {
    await db.update(prescriptionsTable).set({ deleteColumn: 1 }).where(and(inArray(prescriptionsTable.appointmentId, physicalApptIds), eq(prescriptionsTable.deleteColumn, 0)));
  }

  // Soft-delete medicine orders and items
  const medicineOrders = await db.select({ id: medicineOrdersTable.id }).from(medicineOrdersTable).where(
    and(
      eq(medicineOrdersTable.deleteColumn, 0),
      or(
        inArray(medicineOrdersTable.patientId, allPatientIds),
        ...(onlineApptIds.length > 0 ? [inArray(medicineOrdersTable.appointmentId, onlineApptIds)] : []),
        ...(physicalApptIds.length > 0 ? [inArray(medicineOrdersTable.appointmentId, physicalApptIds)] : [])
      )
    )
  );
  if (medicineOrders.length > 0) {
    const orderIds = medicineOrders.map(o => o.id);
    await db.update(medicineOrderItemsTable).set({ deleteColumn: 1 }).where(and(inArray(medicineOrderItemsTable.orderId, orderIds), eq(medicineOrderItemsTable.deleteColumn, 0)));
    await db.update(medicineOrdersTable).set({ deleteColumn: 1 }).where(and(inArray(medicineOrdersTable.id, orderIds), eq(medicineOrdersTable.deleteColumn, 0)));
  }

  // Soft-delete patient documents
  await db.update(patientDocumentsTable).set({ deleteColumn: 1 }).where(and(inArray(patientDocumentsTable.patientId, allPatientIds), eq(patientDocumentsTable.deleteColumn, 0)));

  // Soft-delete donations
  await db.update(donationsTable).set({ deleteColumn: 1 }).where(
    and(
      eq(donationsTable.deleteColumn, 0),
      or(
        inArray(donationsTable.patientId, allPatientIds),
        ...(patientEmail ? [eq(donationsTable.patientEmail, patientEmail)] : [])
      )
    )
  );

  // Delete transient OTPs
  await db.delete(patientOtpsTable).where(
    or(
      inArray(patientOtpsTable.patientId, allPatientIds),
      ...(patientEmail ? [eq(patientOtpsTable.targetValue, patientEmail)] : []),
      ...(patientPhone ? [eq(patientOtpsTable.targetValue, patientPhone)] : [])
    )
  );

  // Soft-delete direct calls
  await db.update(directCallsTable).set({ deleteColumn: 1 }).where(and(inArray(directCallsTable.patientId, allPatientIds), eq(directCallsTable.deleteColumn, 0)));

  // Soft-delete online appointments
  if (onlineApptIds.length > 0) {
    await db.update(onlineAppointmentsTable).set({ deleteColumn: 1 }).where(and(inArray(onlineAppointmentsTable.id, onlineApptIds), eq(onlineAppointmentsTable.deleteColumn, 0)));
  }

  // Soft-delete physical appointments
  if (physicalApptIds.length > 0) {
    await db.update(appointmentsTable).set({ deleteColumn: 1 }).where(and(inArray(appointmentsTable.id, physicalApptIds), eq(appointmentsTable.deleteColumn, 0)));
  }

  // Delete transient login tokens & sessions
  await db.delete(loginTokensTable).where(
    or(
      inArray(loginTokensTable.patientId, allPatientIds),
      ...(patientEmail ? [eq(loginTokensTable.verificationEmail, patientEmail)] : [])
    )
  );
  await db.delete(patientSessionsTable).where(inArray(patientSessionsTable.patientId, allPatientIds));

  // Soft-delete patient record(s)
  await db.update(patientsTable).set({ deleteColumn: 1 }).where(and(inArray(patientsTable.id, allPatientIds), eq(patientsTable.deleteColumn, 0)));

  res.json({ success: true });
});

// ── GET /admin/account-deletion-requests ────────────────────────
router.get("/account-deletion-requests", requireAdmin, async (_req, res) => {
  try {
    await syncExpiredDeletionRequests();

    const requests = await db
      .select()
      .from(accountDeletionRequestsTable)
      .where(eq(accountDeletionRequestsTable.deleteColumn, 0))
      .orderBy(
        sql`CASE 
          WHEN ${accountDeletionRequestsTable.status} = 'ELIGIBLE_FOR_DELETION' THEN 0 
          WHEN ${accountDeletionRequestsTable.status} = 'PENDING' THEN 1 
          WHEN ${accountDeletionRequestsTable.status} = 'CANCELLED' THEN 2 
          ELSE 3 
        END`,
        desc(accountDeletionRequestsTable.createdAt)
      );

    // Automatically mark all unseen deletion requests as seen since admin is viewing them
    await db
      .update(accountDeletionRequestsTable)
      .set({ isSeen: true, seenAt: new Date() })
      .where(and(
        eq(accountDeletionRequestsTable.isSeen, false),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ));

    const now = new Date();
    res.json(requests.map(r => formatDeletionRequest(r, now)));
  } catch (err: any) {
    console.error("[Get Account Deletion Requests Error]", err);
    res.status(500).json({ error: "server_error", message: "Failed to fetch deletion requests." });
  }
});

// ── PATCH /admin/account-deletion-requests/mark-seen ───────────
router.patch("/account-deletion-requests/mark-seen", requireAdmin, async (_req, res) => {
  try {
    await db
      .update(accountDeletionRequestsTable)
      .set({ isSeen: true, seenAt: new Date() })
      .where(and(
        eq(accountDeletionRequestsTable.isSeen, false),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ));

    res.json({ success: true, count: 0 });
  } catch (err: any) {
    console.error("[Mark Deletion Requests Seen Error]", err);
    res.status(500).json({ error: "server_error", message: "Failed to mark deletion requests as seen." });
  }
});

// ── GET /admin/account-deletion-requests/count ──────────────────
router.get("/account-deletion-requests/count", requireAdmin, async (_req, res) => {
  try {
    await syncExpiredDeletionRequests();

    const unseen = await db
      .select({ id: accountDeletionRequestsTable.id })
      .from(accountDeletionRequestsTable)
      .where(and(
        eq(accountDeletionRequestsTable.isSeen, false),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ));

    const active = await db
      .select({ id: accountDeletionRequestsTable.id, status: accountDeletionRequestsTable.status })
      .from(accountDeletionRequestsTable)
      .where(and(
        inArray(accountDeletionRequestsTable.status, ["PENDING", "ELIGIBLE_FOR_DELETION"]),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ));

    const eligibleCount = active.filter(r => r.status === "ELIGIBLE_FOR_DELETION").length;
    const pendingCount = active.filter(r => r.status === "PENDING").length;

    res.json({
      count: unseen.length,
      unseenCount: unseen.length,
      activeCount: active.length,
      pendingCount,
      eligibleCount,
    });
  } catch (err: any) {
    console.error("[Get Deletion Count Error]", err);
    res.status(500).json({ error: "server_error", message: "Failed to count deletion requests." });
  }
});

// ── POST /admin/account-deletion-requests/:id/process-delete ────
router.post("/account-deletion-requests/:id/process-delete", requireAdmin, async (req, res) => {
  const requestId = parseInt(req.params.id);
  if (isNaN(requestId)) {
    res.status(400).json({ error: "invalid_id", message: "Invalid request ID." });
    return;
  }

  await syncExpiredDeletionRequests();

  // 1. Load deletion request
  const [delReq] = await db
    .select()
    .from(accountDeletionRequestsTable)
    .where(and(
      eq(accountDeletionRequestsTable.id, requestId),
      eq(accountDeletionRequestsTable.deleteColumn, 0)
    ));

  if (!delReq) {
    res.status(404).json({ error: "not_found", message: "Account deletion request not found." });
    return;
  }

  if (delReq.status === "CANCELLED") {
    res.status(400).json({
      error: "request_cancelled",
      message: "This deletion request was cancelled by the patient and cannot be processed.",
    });
    return;
  }

  if (delReq.status === "COMPLETED" || delReq.status === "DELETED") {
    res.status(400).json({
      error: "already_processed",
      message: "This deletion request has already been permanently processed.",
    });
    return;
  }

  const now = new Date();
  const deadline = delReq.cancellationDeadline ? new Date(delReq.cancellationDeadline) : null;
  const isStillInGracePeriod =
    delReq.status === "PENDING" && deadline && deadline.getTime() > now.getTime();

  if (isStillInGracePeriod) {
    const daysRemaining = calculateDaysRemaining(deadline, now);
    res.status(400).json({
      error: "cancellation_grace_period_active",
      message: `The 15-day cancellation grace period is still active (${daysRemaining} day${daysRemaining === 1 ? "" : "s"} remaining). The account cannot be deleted until the cancellation period expires.`,
    });
    return;
  }

  const patientId = delReq.patientId;
  if (!patientId) {
    res.status(400).json({
      error: "no_patient_id",
      message: "No stable patient ID associated with this deletion request.",
    });
    return;
  }

  // 2. Fetch patient record before deletion
  const [patient] = await db
    .select()
    .from(patientsTable)
    .where(eq(patientsTable.id, patientId));

  if (!patient) {
    // Patient was already deleted or doesn't exist; update request status to DELETED
    await db
      .update(accountDeletionRequestsTable)
      .set({
        status: "DELETED",
        processedAt: new Date(),
        processedBy: "admin",
        notes: "Target patient record was not found or already deleted.",
      })
      .where(eq(accountDeletionRequestsTable.id, requestId));

    res.json({ success: true, message: "Request marked as completed (patient not found)." });
    return;
  }

  // 3. Capture email for confirmation notice before deleting record
  const patientEmail = delReq.patientEmail || patient.email || null;
  const patientName = delReq.patientName || patient.name || "Patient";

  // 4. Identify physical files eligible for deletion (exclusively owned by this patient)
  const filesToDelete: string[] = [];

  try {
    const patientDocs = await db
      .select({ objectPath: patientDocumentsTable.objectPath })
      .from(patientDocumentsTable)
      .where(eq(patientDocumentsTable.patientId, patientId));

    for (const d of patientDocs) {
      if (d.objectPath) filesToDelete.push(d.objectPath);
    }

    // Prescription photos exclusively linked to this patient's appointments
    const onlineAppts = await db
      .select({ id: onlineAppointmentsTable.id })
      .from(onlineAppointmentsTable)
      .where(eq(onlineAppointmentsTable.patientId, patientId));
    const onlineApptIds = onlineAppts.map(a => a.id);

    const physicalAppts = await db
      .select({ id: appointmentsTable.id })
      .from(appointmentsTable)
      .where(eq(appointmentsTable.patientId, patientId));
    const physicalApptIds = physicalAppts.map(a => a.id);

    if (onlineApptIds.length > 0) {
      const rxOnline = await db
        .select({ photoObjectPath: prescriptionsTable.photoObjectPath })
        .from(prescriptionsTable)
        .where(inArray(prescriptionsTable.onlineAppointmentId, onlineApptIds));
      for (const rx of rxOnline) {
        if (rx.photoObjectPath) filesToDelete.push(rx.photoObjectPath);
      }
    }

    if (physicalApptIds.length > 0) {
      const rxPhysical = await db
        .select({ photoObjectPath: prescriptionsTable.photoObjectPath })
        .from(prescriptionsTable)
        .where(inArray(prescriptionsTable.appointmentId, physicalApptIds));
      for (const rx of rxPhysical) {
        if (rx.photoObjectPath) filesToDelete.push(rx.photoObjectPath);
      }
    }
  } catch (collectErr) {
    console.warn("[Process Deletion] Error collecting file paths:", collectErr);
  }

  // 5. Execute transactional permanent deletion
  try {
    await db.transaction(async (tx) => {
      // 5a. Delete transient auth and OTP tokens
      await tx.delete(loginTokensTable).where(eq(loginTokensTable.patientId, patientId));
      await tx.delete(patientOtpsTable).where(eq(patientOtpsTable.patientId, patientId));
      if (patientEmail) {
        await tx.delete(patientOtpsTable).where(eq(patientOtpsTable.targetValue, patientEmail));
      }
      await tx.delete(patientSessionsTable).where(eq(patientSessionsTable.patientId, patientId));

      // 5b. Delete patient documents metadata
      await tx.delete(patientDocumentsTable).where(eq(patientDocumentsTable.patientId, patientId));

      // 5c. Delete direct calls
      await tx.delete(directCallsTable).where(eq(directCallsTable.patientId, patientId));

      // 5d. Find and delete medicine orders & items
      const userOrders = await tx
        .select({ id: medicineOrdersTable.id })
        .from(medicineOrdersTable)
        .where(eq(medicineOrdersTable.patientId, patientId));
      if (userOrders.length > 0) {
        const orderIds = userOrders.map(o => o.id);
        await tx.delete(medicineOrderItemsTable).where(inArray(medicineOrderItemsTable.orderId, orderIds));
        await tx.delete(medicineOrdersTable).where(inArray(medicineOrdersTable.id, orderIds));
      }

      // 5e. Delete prescriptions tied to online or physical appointments
      const userOnlineAppts = await tx
        .select({ id: onlineAppointmentsTable.id })
        .from(onlineAppointmentsTable)
        .where(eq(onlineAppointmentsTable.patientId, patientId));
      const userOnlineIds = userOnlineAppts.map(a => a.id);
      if (userOnlineIds.length > 0) {
        await tx.delete(prescriptionsTable).where(inArray(prescriptionsTable.onlineAppointmentId, userOnlineIds));
        await tx.delete(onlineAppointmentsTable).where(inArray(onlineAppointmentsTable.id, userOnlineIds));
      }

      const userPhysicalAppts = await tx
        .select({ id: appointmentsTable.id })
        .from(appointmentsTable)
        .where(eq(appointmentsTable.patientId, patientId));
      const userPhysicalIds = userPhysicalAppts.map(a => a.id);
      if (userPhysicalIds.length > 0) {
        await tx.delete(prescriptionsTable).where(inArray(prescriptionsTable.appointmentId, userPhysicalIds));
        await tx.delete(appointmentsTable).where(inArray(appointmentsTable.id, userPhysicalIds));
      }

      // 5f. Delete donations exclusively tied to patient
      await tx.delete(donationsTable).where(eq(donationsTable.patientId, patientId));

      // 5g. Update account deletion request status to DELETED
      await tx
        .update(accountDeletionRequestsTable)
        .set({
          status: "DELETED",
          processedAt: new Date(),
          processedBy: "admin",
          notes: "Patient account and eligible records permanently deleted by administrator.",
        })
        .where(eq(accountDeletionRequestsTable.id, requestId));

      // 5h. Permanently delete patient account from patients table
      await tx.delete(patientsTable).where(eq(patientsTable.id, patientId));
    });
  } catch (txErr: any) {
    console.error("[Permanent Deletion Transaction Failed]", txErr);
    res.status(500).json({
      error: "deletion_failed",
      message: "Database transaction failed. All database operations have been safely rolled back.",
    });
    return;
  }

  // 6. Post-transaction: physical file cleanup (safe, idempotent, never throws)
  for (const objPath of filesToDelete) {
    try {
      const localP = findExistingFile(objPath);
      if (localP && fs.existsSync(localP)) {
        try { fs.unlinkSync(localP); } catch {}
        const metaP = `${localP}.json`;
        if (fs.existsSync(metaP)) {
          try { fs.unlinkSync(metaP); } catch {}
        }
      }
    } catch (cleanErr) {
      console.warn("[File Cleanup Warning]", cleanErr);
    }
  }

  // 7. Send deletion confirmation email to captured email
  if (patientEmail) {
    sendAccountDeletionConfirmationEmail({
      to: patientEmail,
      name: patientName,
    }).catch(emailErr => {
      console.warn("[Email Notification Error] Could not deliver deletion confirmation email:", emailErr);
    });
  }

  res.json({
    success: true,
    message: "Patient account permanently deleted successfully.",
  });
});

// ── GET /admin/donations/sse — live updates ────────────────────
router.get("/donations/sse", requireAdmin, (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write(": connected\n\n");

  const cleanup = addDonationSseClient("admin", res);
  const heartbeat = setInterval(() => { try { res.write(": ping\n\n"); } catch { clearInterval(heartbeat); } }, 15000);
  req.on("close", () => { cleanup(); clearInterval(heartbeat); });
});

// ── GET /admin/donations/count ─────────────────────────────────
router.get("/donations/count", requireAdmin, async (_req, res) => {
  try {
    const [result] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(donationsTable)
      .where(and(
        eq(donationsTable.deleteColumn, 0),
        eq(donationsTable.isSeen, false)
      ));
    res.json({ count: result?.count ?? 0 });
  } catch (err) {
    console.error("Admin donations count error:", err);
    res.status(500).json({ error: "Failed to fetch donations count" });
  }
});

// ── PATCH /admin/donations/mark-seen ──────────────────────────
router.patch("/donations/mark-seen", requireAdmin, async (_req, res) => {
  try {
    await db
      .update(donationsTable)
      .set({ isSeen: true, seenAt: new Date() })
      .where(and(
        eq(donationsTable.deleteColumn, 0),
        eq(donationsTable.isSeen, false)
      ));
    res.json({ success: true, count: 0 });
  } catch (err) {
    console.error("Admin mark-seen donations error:", err);
    res.status(500).json({ error: "Failed to mark donations as seen" });
  }
});

// ── POST /admin/donations/mark-seen ───────────────────────────
router.post("/donations/mark-seen", requireAdmin, async (_req, res) => {
  try {
    await db
      .update(donationsTable)
      .set({ isSeen: true, seenAt: new Date() })
      .where(and(
        eq(donationsTable.deleteColumn, 0),
        eq(donationsTable.isSeen, false)
      ));
    res.json({ success: true, count: 0 });
  } catch (err) {
    console.error("Admin mark-seen donations error:", err);
    res.status(500).json({ error: "Failed to mark donations as seen" });
  }
});

// ── GET /admin/donations ───────────────────────────────────────
router.get("/donations", requireAdmin, async (req, res) => {
  try {
    const { month, year } = req.query;
    let query = db.select().from(donationsTable).where(eq(donationsTable.deleteColumn, 0)).orderBy(desc(donationsTable.createdAt));

    if (month && year) {
      const y = parseInt(year as string);
      const m = parseInt(month as string);
      if (!isNaN(y) && !isNaN(m)) {
        const pad = (n: number) => String(n).padStart(2, "0");
        const nextY = m === 12 ? y + 1 : y;
        const nextM = m === 12 ? 1 : m + 1;
        const from = new Date(`${y}-${pad(m)}-01T00:00:00+05:30`);
        const to = new Date(`${nextY}-${pad(nextM)}-01T00:00:00+05:30`);
        query = db.select().from(donationsTable)
          .where(and(eq(donationsTable.deleteColumn, 0), gte(donationsTable.createdAt, from), lt(donationsTable.createdAt, to)))
          .orderBy(desc(donationsTable.createdAt)) as any;
      }
    }

    const rows = await query;

    // Automatically mark unseen donations as seen since admin is viewing them
    await db
      .update(donationsTable)
      .set({ isSeen: true, seenAt: new Date() })
      .where(and(
        eq(donationsTable.deleteColumn, 0),
        eq(donationsTable.isSeen, false)
      ));

    res.json(rows);
  } catch (err) {
    console.error("Admin donations list error:", err);
    res.status(500).json({ error: "Failed to fetch donations" });
  }
});

// ── PATCH /admin/donations/:id/verify ─────────────────────────
router.patch("/donations/:id/verify", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  const { verified } = req.body;
  const newStatus = verified ? "verified" : "pending";
  await db.update(donationsTable)
    .set({ status: newStatus })
    .where(and(eq(donationsTable.id, id), eq(donationsTable.deleteColumn, 0)));
  broadcastDonationUpdate({ id, status: newStatus });
  res.json({ success: true });
});

// ── POST /admin/donations/:id/thank-you ────────────────────────
router.post("/donations/:id/thank-you", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const [donation] = await db.select().from(donationsTable).where(and(eq(donationsTable.id, id), eq(donationsTable.deleteColumn, 0)));
  if (!donation) { res.status(404).json({ error: "not_found" }); return; }
  if (donation.status !== "verified") {
    res.status(400).json({ error: "not_received", message: "Cannot send thank-you email for a donation that is not marked as Received." });
    return;
  }
  if (!donation.patientEmail) { res.status(400).json({ error: "no_email" }); return; }

  try {
    const donationDate = new Date(donation.createdAt).toLocaleDateString("en-IN", {
      day: "numeric", month: "long", year: "numeric",
    });
    await sendDonationThankYou({
      to: donation.patientEmail,
      name: donation.patientName || "Patient",
      patientCode: donation.patientCode,
      amount: donation.amount,
      lastSixDigits: donation.lastSixDigits,
      donationDate,
    });
    await db.update(donationsTable).set({ thankYouSent: true }).where(and(eq(donationsTable.id, id), eq(donationsTable.deleteColumn, 0)));
    broadcastDonationUpdate({ id, status: donation.status, thankYouSent: true });
    res.json({ success: true });
  } catch (err) {
    console.error("Thank you email error:", err);
    res.status(500).json({ error: "email_failed", message: "Failed to send email. Check SMTP settings." });
  }
});

// ── GET /admin/visitors/stats ──────────────────────────────────
router.get("/visitors/stats", requireAdmin, async (_req, res) => {
  try {
    // Dedicated presence window based on 30s heartbeat interval + network jitter (60s)
    const query = `
      SELECT 
        (SELECT COUNT(*)::int FROM website_visitors WHERE last_heartbeat >= NOW() - INTERVAL '60 seconds') AS "viewingNow",
        (SELECT COUNT(*)::int FROM visitor_days WHERE day_ist = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS "todayVisitors",
        (SELECT COUNT(*)::int FROM website_visitors) AS "totalUniqueVisitors";
    `;
    const result = await pool.query(query);
    const row = result.rows[0] || {};

    const viewingNow = Number(row.viewingNow) || 0;
    const todayVisitors = Number(row.todayVisitors) || 0;
    const totalUniqueVisitors = Number(row.totalUniqueVisitors) || 0;

    res.json({
      viewingNow,
      todayVisitors,
      totalUniqueVisitors,
      // Backwards compatibility alias
      liveVisitors: viewingNow,
    });
  } catch (err: any) {
    console.error("⚠️ [AdminVisitorStats] Error fetching visitor stats:", err.message);
    res.status(500).json({ error: "stats_unavailable" });
  }
});

// ── Admin Notification Center ─────────────────────────────────
router.get("/notifications", requireAdmin, async (_req, res) => {
  try {
    const data = await listAdminNotifications("admin", 30);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: "notifications_error", message: err?.message || "Failed to load notifications." });
  }
});

router.patch("/notifications/read-all", requireAdmin, async (_req, res) => {
  try {
    await markAllAdminNotificationsRead("admin");
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: "notifications_error", message: err?.message || "Failed to mark all as read." });
  }
});

router.patch("/notifications/:id/read", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "invalid_id", message: "Invalid notification ID." });
    return;
  }
  try {
    const updated = await markAdminNotificationRead(id, "admin");
    if (!updated) {
      res.status(404).json({ error: "not_found", message: "Notification not found." });
      return;
    }
    res.json({ success: true, notification: updated });
  } catch (err: any) {
    res.status(500).json({ error: "notifications_error", message: err?.message || "Failed to mark as read." });
  }
});

export default router;
