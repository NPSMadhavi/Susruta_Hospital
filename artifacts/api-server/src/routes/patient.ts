import { Router, Response } from "express";
import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { db, pool, patientsTable, appointmentsTable, prescriptionsTable, loginTokensTable, siteSettingsTable, patientDocumentsTable, donationsTable, onlineAppointmentsTable, patientOtpsTable, onlineSlotsTable, onlineSlotSessionsTable, offlineQrTokensTable, customDayTimingsTable, accountDeletionRequestsTable, patientSessionsTable, blockedDatesTable, openMonthsTable } from "@workspace/db";
import { eq, and, desc, ne, isNotNull, sql, or, inArray } from "drizzle-orm";
import { formatDeletionRequest, syncExpiredDeletionRequests, CANCELLATION_PERIOD_MS } from "../lib/deletion-service";
import {
  createPatientSession, deletePatientSession, requirePatient,
  verifyPatientSession, hashPassword, verifyPassword,
} from "../lib/patient-auth";
import { sendMagicLink, sendPasswordResetEmail, sendProfileEmailOtp, sendProfilePhoneOtp, sendEmailChangeNotification, sendAppointmentAckEmail, sendAppointmentEventEmail, sendOnlineRescheduleConfirmedEmail } from "../lib/email";
import { resolvePatientOnlineTimings } from "../lib/online-session-timings";
import { sendMobileOtp, deliverMobileLoginOtp } from "../lib/sms";
import { getOpenWaStatus } from "../lib/openwa-client";
import { sendWhatsAppNotification } from "../services/whatsapp/whatsapp.service";
import { broadcastNewDonation } from "../lib/donationSse";
import { broadcastAppointmentUpdated, broadcastInHouseQueueUpdated, addPatientNotificationSseClient, registerPatientNotificationResponse } from "../lib/appointmentSse";
import { randomBytes, randomInt, createHash, timingSafeEqual } from "crypto";
import { z } from "zod/v4";
import { notifyNewAppointment, notifyAdminAppointmentUpdated, notifyAdminNewDonation, notifyAdminNewAccountDeletionRequest, notifyAdminAccountDeletionRequestCancelled, assertSessionCapacity, allocateSessionToken } from "./appointments";
import { extractClinicalNotes } from "./doctor";
import { normalizePatientEmail, validatePatientPhone, detectCountryFromPhone, validatePatientPassword } from "@workspace/patient-contact";
import { normalizeVerificationEmail } from "../lib/verification";
import { addDirectCallPatientClient } from "../lib/directCallSse";
import {
  getPatientNotifications,
  getPatientUnreadCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  createPatientNotification,
  deliverEmailWithTracking,
  NOTIFICATION_EVENT_TYPES,
} from "../lib/notification-service";
import {
  scheduleAppointmentReminders,
  cancelAppointmentReminders,
  rescheduleAppointmentReminders,
} from "../lib/appointment-reminders";
import { registerNewPatientWithNextId } from "../lib/patient-id";
import { streamPrescriptionDownload, findExistingFile, getPrescriptionBufferAndName } from "../lib/prescription-service";
import { verifyRecaptcha } from "../lib/recaptcha";
import { validateDonationAmount } from "../lib/donation-validation";
import { normalizeDonationMessage, matchesDonationSubmission } from "../lib/donation-submission";
import { computeNextDailyToken, formatToken } from "../lib/token-utils";
import { lookupPostalCode } from "../lib/postal-lookup";
import { parseTimeString, generateTimeSlots } from "./availability";
import { ObjectStorageService } from "../lib/objectStorage";
import { logAuditEvent, maskEmail, computeFieldChanges } from "../lib/audit-logger";

const objectStorageService = new ObjectStorageService();

let dobColumnReadyPromise: Promise<void> | null = null;

function ensurePatientDobColumn(): Promise<void> {
  if (!dobColumnReadyPromise) {
    dobColumnReadyPromise = pool
      .query(`
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS date_of_birth VARCHAR(10);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS country VARCHAR(120);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS state VARCHAR(120);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS city VARCHAR(120);
        ALTER TABLE patients ADD COLUMN IF NOT EXISTS postal_code VARCHAR(20);
      `)
      .then(() => undefined)
      .catch((err) => {
        dobColumnReadyPromise = null;
        throw err;
      });
  }
  return dobColumnReadyPromise;
}

ensurePatientDobColumn().catch(() => {});

function calculateAgeFromDob(dob: string | null | undefined): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const birth = new Date(y, m - 1, d);
  if (
    birth.getFullYear() !== y ||
    birth.getMonth() !== m - 1 ||
    birth.getDate() !== d
  ) {
    return null;
  }
  const today = new Date();
  if (birth > today) return null;
  let age = today.getFullYear() - y;
  const monthDiff = today.getMonth() - (m - 1);
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < d)) {
    age--;
  }
  if (age < 0 || age > 120) return null;
  return age;
}

const OTP_PEPPER = process.env.UNSUBSCRIBE_SECRET || "susruta-otp-pepper-secure-2026";

function hashOtp(patientId: number, targetValue: string, otp: string): string {
  return createHash("sha256")
    .update(`${patientId}:${targetValue.toLowerCase().trim()}:${otp.trim()}:${OTP_PEPPER}`)
    .digest("hex");
}

function verifyOtpHash(patientId: number, targetValue: string, otp: string, expectedHash: string): boolean {
  const computed = hashOtp(patientId, targetValue, otp);
  const bufA = Buffer.from(computed, "utf8");
  const bufB = Buffer.from(expectedHash, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseIndianPhoneNumber(input: string): { valid: boolean; formatted: string; digits: string; message?: string } {
  if (!input || typeof input !== "string") {
    return { valid: false, formatted: "", digits: "", message: "Phone number is required." };
  }
  let cleaned = input.trim().replace(/[\s\-\(\)]/g, "");
  if (cleaned.startsWith("+91")) {
    cleaned = cleaned.slice(3);
  } else if (cleaned.startsWith("91") && cleaned.length === 12) {
    cleaned = cleaned.slice(2);
  } else if (cleaned.startsWith("0") && cleaned.length === 11) {
    cleaned = cleaned.slice(1);
  }

  if (!/^\d{10}$/.test(cleaned)) {
    return { valid: false, formatted: "", digits: "", message: "Please enter a valid 10-digit Indian phone number." };
  }

  if (!/^[6-9]/.test(cleaned)) {
    return { valid: false, formatted: "", digits: "", message: "Indian mobile numbers must start with 6, 7, 8, or 9." };
  }

  return { valid: true, formatted: `+91${cleaned}`, digits: cleaned };
}

const router = Router();

// ── Patient SSE clients (keyed by patientId) ──────────────────
type PatientSseClient = { patientId: number; res: Response };
export const patientSseClients = new Set<PatientSseClient>();

export function notifyPatientJoinEnabled(patientId: number, apptId: number, roomName: string, guestToken?: string) {
  const payload = `event: join_enabled\ndata: ${JSON.stringify({ apptId, roomName, guestToken: guestToken ?? null })}\n\n`;
  for (const client of patientSseClients) {
    if (client.patientId === patientId) {
      try { client.res.write(payload); } catch { patientSseClients.delete(client); }
    }
  }
}

export function notifyPatientSessionEnded(patientId: number, apptId: number, qrObjectPath: string | null) {
  const payload = `event: session_ended\ndata: ${JSON.stringify({ apptId, qrObjectPath })}\n\n`;
  for (const client of patientSseClients) {
    if (client.patientId === patientId) {
      try { client.res.write(payload); } catch { patientSseClients.delete(client); }
    }
  }
}

export function notifyPatientPermissionRequest(patientId: number, apptId: number) {
  const payload = `event: permission_request\ndata: ${JSON.stringify({ apptId })}\n\n`;
  for (const client of patientSseClients) {
    if (client.patientId === patientId) {
      try { client.res.write(payload); } catch { patientSseClients.delete(client); }
    }
  }
}

// ── Patient ID counter helper (delegated to centralized patient-id module) ─────
export {
  getNextPrefix,
  getMaxNumberForPrefix,
  formatPatientCode,
  computeNextPatientId,
  registerNewPatientWithNextId,
  findExistingPatientByPhoneOrEmail,
  findOrRegisterPatient,
} from "../lib/patient-id";


function cookieOpts() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 30 * 24 * 60 * 60 * 1000,
  };
}

function setNoStoreHeaders(res: Response) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
}

async function replacePatientSessionCookie(req: any, res: Response, patientId: number): Promise<string> {
  const previousToken = req.cookies?.patient_session;
  if (previousToken && typeof previousToken === "string") {
    await deletePatientSession(previousToken).catch(() => {});
  }
  const sessionToken = await createPatientSession(patientId);
  res.cookie("patient_session", sessionToken, cookieOpts());
  return sessionToken;
}

function serializePatient(p: any) {
  const dob = p.dateOfBirth ?? null;
  const calculatedAge = dob ? calculateAgeFromDob(dob) : null;
  return {
    id: p.id,
    patientCode: p.patientCode ?? null,
    name: p.name,
    dateOfBirth: dob,
    age: calculatedAge ?? p.age ?? null,
    gender: p.gender ?? null,
    email: p.email,
    phone: p.phone,
    country: p.country ?? null,
    state: p.state ?? null,
    city: p.city ?? null,
    postalCode: p.postalCode ?? null,
    address: p.address ?? null,
    avatarUrl: p.avatarUrl,
    emailVerified: p.emailVerified,
    createdAt: p.createdAt,
  };
}

export function getFrontendUrl(req: any) {
  if (process.env.FRONTEND_URL && process.env.FRONTEND_URL !== "null") return process.env.FRONTEND_URL.replace(/\/$/, "");

  const referer = req?.get?.("referer") || req?.get?.("origin");
  if (referer && referer !== "null") {
    try {
      const u = new URL(referer);
      if (u.origin && u.origin !== "null") return u.origin;
    } catch {}
  }

  // Plesk / Nginx / Reverse Proxy header check
  const xForwardedHost = req?.get?.("x-forwarded-host");
  const xForwardedProto = req?.get?.("x-forwarded-proto") || (req?.secure ? "https" : "http");
  if (xForwardedHost) {
    const hostPart = xForwardedHost.split(",")[0].trim();
    if (hostPart && !hostPart.includes("localhost") && !hostPart.includes("127.0.0.1")) {
      return `${xForwardedProto}://${hostPart}`;
    }
  }

  if (process.env.REPLIT_DEPLOYMENT === "1") {
    return (process.env.APP_URL && process.env.APP_URL !== "null")
      ? process.env.APP_URL.replace(/\/$/, "")
      : `${req?.protocol || "http"}://${req?.get?.("host") || "localhost:5000"}`;
  }
  const domain = process.env.REPLIT_DEV_DOMAIN;
  if (domain && domain !== "null") return `https://${domain}`;

  // If host header has a real domain (not localhost:5000), use that
  const host = req?.get?.("host") || "";
  if (host && !host.includes("localhost") && !host.includes("127.0.0.1")) {
    const proto = req?.get?.("x-forwarded-proto") || (req?.secure ? "https" : "http");
    return `${proto}://${host}`;
  }

  if (process.env.APP_URL && process.env.APP_URL !== "null" && !process.env.APP_URL.includes("localhost")) {
    return process.env.APP_URL.replace(/\/$/, "");
  }

  if (host && host.includes(":5000")) {
    return `${req?.protocol || "http"}://${host.replace(":5000", ":5173")}`;
  }
  if (host) {
    return `${req?.protocol || "http"}://${host}`;
  }

  if (process.env.APP_URL && process.env.APP_URL !== "null") {
    return process.env.APP_URL.replace(/\/$/, "");
  }

  return "https://demo.susrutahospital.com";
}

// ── Postal / PIN Code Lookup ───────────────────────────────────
router.get("/location/postal-lookup", async (req, res) => {
  const postalCode = typeof req.query.postalCode === "string" ? req.query.postalCode : "";
  const countryCode = typeof req.query.countryCode === "string" ? req.query.countryCode : undefined;
  const result = await lookupPostalCode(postalCode, countryCode);
  res.json(result);
});

// ── Register ───────────────────────────────────────────────────
const RegisterBody = z.object({
  name: z.string().trim().min(2).max(100),
  dateOfBirth: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Please enter a valid date of birth."),
  gender: z.string().trim().min(1),
  country: z.string().trim().min(1, "Country is required").max(120),
  state: z.string().trim().min(1, "State / Province is required").max(120),
  city: z.string().trim().min(1, "City is required").max(120),
  postalCode: z.string().trim().max(20).optional().or(z.literal("")),
  address: z.string().trim().max(500).optional().or(z.literal("")),
  email: z.string().trim().min(1),
  phone: z.string().trim().min(1),
  countryCode: z.string().trim().min(1),
  password: z.string().min(6),
});

router.post("/auth/register", verifyRecaptcha("patient_register"), async (req, res) => {
  await ensurePatientDobColumn();
  const parsed = RegisterBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_error",
      message: "Name, date of birth, gender, country, state, city, email, phone number, and a password (min 6 chars) are required.",
    });
    return;
  }
  const { name, dateOfBirth, gender, country, state, city, postalCode, address, password } = parsed.data;
  const age = calculateAgeFromDob(dateOfBirth);
  if (age === null) {
    res.status(400).json({ error: "validation_error", message: "Please enter a valid date of birth." });
    return;
  }
  const passwordValidation = validatePatientPassword(password);
  if (!passwordValidation.valid) {
    res.status(400).json({ error: passwordValidation.error, message: passwordValidation.message });
    return;
  }
  const email = normalizePatientEmail(parsed.data.email);
  if (!email) {
    res.status(400).json({ error: "invalid_email", message: "Please enter a valid email address." });
    return;
  }

  const phoneValidation = validatePatientPhone(parsed.data.phone, parsed.data.countryCode);
  if (!phoneValidation.valid) {
    res.status(400).json({ error: phoneValidation.error, message: phoneValidation.message });
    return;
  }
  const phone = phoneValidation.e164;

  const [existingEmail] = await db.select().from(patientsTable)
    .where(sql`lower(${patientsTable.email}) = ${email}`);
  if (existingEmail) {
    if (existingEmail.deleteColumn === 1) {
      res.status(403).json({ error: "account_deactivated", message: "This account has been deactivated. Please contact hospital support." });
      return;
    }
    res.status(409).json({ error: "email_taken", message: "An account with this email already exists. Please sign in." });
    return;
  }

  if (phone) {
    const [existingPhone] = await db.select().from(patientsTable).where(eq(patientsTable.phone, phone));
    if (existingPhone) {
      if (existingPhone.deleteColumn === 1) {
        res.status(403).json({ error: "account_deactivated", message: "This account has been deactivated. Please contact hospital support." });
        return;
      }
      res.status(409).json({ error: "phone_taken", message: "An account with this phone number already exists. Please sign in." });
      return;
    }
  }

  const passwordHash = await hashPassword(password);
  const patient = await registerNewPatientWithNextId({
    name,
    dateOfBirth,
    age,
    gender,
    country,
    state,
    city,
    postalCode: postalCode || null,
    address: address || null,
    email,
    phone,
    passwordHash,
    emailVerified: false,
  });

  // Send verification email in the background (non-blocking)
  const token = randomBytes(48).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.insert(loginTokensTable).values({
    token,
    patientId: patient.id,
    nextUrl: "/portal/dashboard?verified=true",
    verificationEmail: normalizeVerificationEmail(email),
    expiresAt,
    used: false,
  });
  const verifyUrl = `${getFrontendUrl(req)}/api/patient/auth/verify?token=${token}`;
  sendMagicLink({ to: email, name, verifyUrl, isNewAccount: true }).catch(() => {});

  // Log them in right away (replacing any previous browser session)
  await replacePatientSessionCookie(req, res, patient.id);
  setNoStoreHeaders(res);
  res.status(201).json(serializePatient(patient));
});

// ── Login ──────────────────────────────────────────────────────
const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

router.post("/auth/login", verifyRecaptcha("patient_login"), async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Email and password are required." });
    return;
  }
  const { password } = parsed.data;
  const email = parsed.data.email.toLowerCase().trim();

  const [patient] = await db.select().from(patientsTable)
    .where(sql`lower(${patientsTable.email}) = ${email}`);
  if (!patient || !patient.passwordHash) {
    res.status(401).json({ error: "invalid_credentials", message: "Incorrect email or password." });
    return;
  }

  const valid = await verifyPassword(password, patient.passwordHash);
  if (!valid) {
    res.status(401).json({ error: "invalid_credentials", message: "Incorrect email or password." });
    return;
  }

  if (patient.deleteColumn === 1) {
    res.status(403).json({
      error: "account_deactivated",
      message: "This account has been temporarily deactivated. Click Reactivate to restore access.",
      canReactivate: true,
      email: patient.email,
    });
    return;
  }

  await replacePatientSessionCookie(req, res, patient.id);
  setNoStoreHeaders(res);
  res.json(serializePatient(patient));
});

// ── Reactivate Deactivated Account ─────────────────────────────
router.post("/auth/reactivate", verifyRecaptcha("patient_login"), async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Email and password are required." });
    return;
  }
  const { password } = parsed.data;
  const email = parsed.data.email.toLowerCase().trim();

  const [patient] = await db.select().from(patientsTable)
    .where(sql`lower(${patientsTable.email}) = ${email}`);
  if (!patient || !patient.passwordHash) {
    res.status(401).json({ error: "invalid_credentials", message: "Incorrect email or password." });
    return;
  }

  const valid = await verifyPassword(password, patient.passwordHash);
  if (!valid) {
    res.status(401).json({ error: "invalid_credentials", message: "Incorrect email or password." });
    return;
  }

  if (patient.deleteColumn === 1) {
    await db.update(patientsTable).set({ deleteColumn: 0 }).where(eq(patientsTable.id, patient.id));
    patient.deleteColumn = 0;
  }

  await replacePatientSessionCookie(req, res, patient.id);
  setNoStoreHeaders(res);
  res.json({
    success: true,
    message: "Your account has been reactivated successfully.",
    patient: serializePatient(patient),
  });
});

// ── Mobile Number OTP Login ───────────────────────────────────
function maskPhoneForDisplay(e164Phone: string, dialCode?: string): string {
  const digits = e164Phone.replace(/\D/g, "");
  const dialDigits = (dialCode || "").replace(/\D/g, "");
  const local = dialDigits && digits.startsWith(dialDigits)
    ? digits.slice(dialDigits.length)
    : digits.slice(-10);
  const prefix = dialCode || (e164Phone.startsWith("+91") ? "+91" : "");
  if (local.length >= 4) {
    const masked = `${local.slice(0, 2)}${"•".repeat(Math.max(2, local.length - 4))}${local.slice(-2)}`;
    return prefix ? `${prefix} ${masked}` : masked;
  }
  return e164Phone;
}

async function findPatientByPhone(formattedPhone: string) {
  const [exact] = await db
    .select()
    .from(patientsTable)
    .where(eq(patientsTable.phone, formattedPhone))
    .orderBy(patientsTable.deleteColumn, desc(patientsTable.id))
    .limit(1);
  if (exact) return exact;

  const digits = formattedPhone.replace(/\D/g, "");
  if (digits.length >= 10) {
    const last10 = digits.slice(-10);
    const [byDigits] = await db
      .select()
      .from(patientsTable)
      .where(sql`regexp_replace(${patientsTable.phone}, '\\D', '', 'g') LIKE '%' || ${last10}`)
      .orderBy(patientsTable.deleteColumn, desc(patientsTable.id))
      .limit(1);
    if (byDigits) return byDigits;
  }
  return null;
}

const MobileSendOtpBody = z.object({
  phone: z.string().min(1),
  countryCode: z.string().optional(),
});

router.post("/auth/mobile/send-otp", verifyRecaptcha("patient_mobile_send_otp"), async (req, res) => {
  const parsedBody = MobileSendOtpBody.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: "validation_error", message: "Please enter a valid mobile number." });
    return;
  }

  const { phone, countryCode } = parsedBody.data;
  const effectiveCountry = countryCode || detectCountryFromPhone(phone)?.code || "IN";
  const parsedPhone = validatePatientPhone(phone, effectiveCountry);
  if (!parsedPhone.valid) {
    res.status(400).json({ error: "validation_error", message: parsedPhone.message });
    return;
  }
  const formattedPhone = parsedPhone.e164;

  const patient = await findPatientByPhone(formattedPhone);
  if (!patient) {
    res.status(404).json({
      error: "account_not_found",
      message: "No account is registered with this mobile number. Please create an account first or sign in with Email.",
    });
    return;
  }

  if (patient.deleteColumn === 1) {
    res.status(403).json({
      error: "account_deactivated",
      message: "This account has been temporarily deactivated. Please sign in with Email to reactivate it.",
    });
    return;
  }

  const now = new Date();
  const [activeOtp] = await db.select().from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, patient.id),
      eq(patientOtpsTable.type, "mobile_login"),
      eq(patientOtpsTable.verified, false),
      sql`${patientOtpsTable.resendAfter} > ${now}`
    )
  );
  if (activeOtp) {
    const remainingSecs = Math.max(1, Math.ceil((activeOtp.resendAfter.getTime() - now.getTime()) / 1000));
    res.status(429).json({
      error: "cooldown",
      message: `Please wait ${remainingSecs} seconds before requesting another OTP.`,
      cooldownSeconds: remainingSecs,
    });
    return;
  }

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const [hourlyCount] = await db.select({ count: sql<number>`count(*)` }).from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, patient.id),
      eq(patientOtpsTable.type, "mobile_login"),
      sql`${patientOtpsTable.createdAt} > ${oneHourAgo}`
    )
  );
  if (Number(hourlyCount?.count || 0) >= 5) {
    res.status(429).json({
      error: "rate_limit",
      message: "Too many OTP requests. For security, please try again in an hour.",
    });
    return;
  }

  await db.delete(patientOtpsTable).where(
    and(eq(patientOtpsTable.patientId, patient.id), eq(patientOtpsTable.type, "mobile_login"))
  );

  const otp = randomInt(100000, 1000000).toString();
  const otpHash = hashOtp(patient.id, formattedPhone, otp);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
  const resendAfter = new Date(Date.now() + 30 * 1000);

  const [insertedOtp] = await db.insert(patientOtpsTable).values({
    patientId: patient.id,
    type: "mobile_login",
    targetValue: formattedPhone,
    otpHash,
    attempts: 0,
    expiresAt,
    resendAfter,
    verified: false,
  }).returning();

  const openWaStatus = getOpenWaStatus();
  let channel: string = "whatsapp";
  let deliveryOk = false;
  let deliveryError: string | undefined;

  if (openWaStatus.configured) {
    const waRes = await sendWhatsAppNotification({
      event: "LOGIN_OTP",
      patientId: patient.id,
      recipientPhone: formattedPhone,
      skipConsentCheck: true,
      data: { otp, patientName: patient.name },
    });
    if (waRes.status === "SENT") {
      deliveryOk = true;
      channel = "whatsapp";
    } else if (waRes.status === "SKIPPED") {
      deliveryError = "otp_disabled";
    } else {
      deliveryError = waRes.error || "otp_delivery_failed";
    }
  } else {
    const fallback = await deliverMobileLoginOtp({ phone: formattedPhone, otp });
    deliveryOk = fallback.success;
    channel = fallback.channel || "sms";
    deliveryError = fallback.error;
  }

  if (!deliveryOk) {
    if (insertedOtp?.id) {
      await db.delete(patientOtpsTable).where(eq(patientOtpsTable.id, insertedOtp.id)).catch(() => {});
    }
    if (deliveryError === "sms_not_configured") {
      res.status(503).json({
        error: "otp_service_unavailable",
        message: "WhatsApp OTP delivery is not configured yet. Please sign in with Email.",
      });
      return;
    }
    res.status(502).json({
      error: "otp_delivery_failed",
      message: "Failed to send OTP via WhatsApp. Please try again or sign in with Email.",
    });
    return;
  }

  const dialCode = detectCountryFromPhone(formattedPhone)?.dial;
  res.json({
    success: true,
    message: "OTP sent via WhatsApp.",
    maskedPhone: maskPhoneForDisplay(formattedPhone, dialCode),
    cooldownSeconds: 30,
    expiresInSeconds: 300,
    channel,
  });
});

const MobileVerifyOtpBody = z.object({
  phone: z.string().min(1),
  countryCode: z.string().optional(),
  otp: z.string().regex(/^\d{6}$/, "A 6-digit OTP is required."),
});

router.post("/auth/mobile/verify-otp", verifyRecaptcha("patient_mobile_verify_otp"), async (req, res) => {
  const parsedBody = MobileVerifyOtpBody.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({
      error: "validation_error",
      message: parsedBody.error.issues[0]?.message || "Valid mobile number and 6-digit OTP are required.",
    });
    return;
  }

  const { phone, countryCode, otp } = parsedBody.data;
  const effectiveCountry = countryCode || detectCountryFromPhone(phone)?.code || "IN";
  const parsedPhone = validatePatientPhone(phone, effectiveCountry);
  if (!parsedPhone.valid) {
    res.status(400).json({ error: "validation_error", message: parsedPhone.message });
    return;
  }
  const formattedPhone = parsedPhone.e164;

  const patient = await findPatientByPhone(formattedPhone);
  if (!patient || patient.deleteColumn === 1) {
    res.status(400).json({
      error: "invalid_otp",
      message: "OTP has expired or is invalid. Please request a new one.",
    });
    return;
  }

  const [record] = await db.select().from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, patient.id),
      eq(patientOtpsTable.type, "mobile_login"),
      eq(patientOtpsTable.targetValue, formattedPhone),
      eq(patientOtpsTable.verified, false)
    )
  );

  if (!record || record.expiresAt < new Date()) {
    res.status(400).json({
      error: "expired_otp",
      message: "OTP has expired or is invalid. Please request a new one.",
    });
    return;
  }

  if (record.attempts >= 5) {
    res.status(400).json({
      error: "too_many_attempts",
      message: "Too many failed attempts. Please request a new OTP.",
    });
    return;
  }

  const isValid = verifyOtpHash(patient.id, formattedPhone, otp.trim(), record.otpHash);
  if (!isValid) {
    const newAttempts = record.attempts + 1;
    await db.update(patientOtpsTable).set({ attempts: newAttempts }).where(eq(patientOtpsTable.id, record.id));
    const remaining = 5 - newAttempts;
    res.status(400).json({
      error: "invalid_otp",
      message: remaining > 0
        ? `Incorrect OTP. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
        : "Incorrect OTP. Maximum attempts exceeded. Please request a new OTP.",
    });
    return;
  }

  await db.update(patientOtpsTable).set({ verified: true }).where(eq(patientOtpsTable.id, record.id));

  await replacePatientSessionCookie(req, res, patient.id);
  setNoStoreHeaders(res);
  res.json(serializePatient(patient));
});

// ── Google OAuth status (disabled) ─────────────────────────────
router.get("/auth/google/status", (_req, res) => {
  res.json({ enabled: false });
});

// ── Verify Email Token (GET — redirect) ────────────────────────
router.get("/auth/verify", async (req, res) => {
  setNoStoreHeaders(res);
  const frontendUrl = getFrontendUrl(req);
  const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
  if (!token) {
    res.redirect(`${frontendUrl}/portal?error=invalid_token`);
    return;
  }

  const row = await db.transaction(async (tx) => {
    const [consumedToken] = await tx.update(loginTokensTable)
      .set({ used: true })
      .where(and(
        eq(loginTokensTable.token, token),
        eq(loginTokensTable.used, false),
        ne(loginTokensTable.nextUrl, "__password_reset__"),
        isNotNull(loginTokensTable.verificationEmail),
        sql`${loginTokensTable.expiresAt} > NOW()`,
      ))
      .returning();
    if (!consumedToken?.verificationEmail) return null;

    const [verifiedPatient] = await tx.update(patientsTable)
      .set({ emailVerified: true })
      .where(and(
        eq(patientsTable.id, consumedToken.patientId),
        eq(patientsTable.deleteColumn, 0),
        sql`lower(trim(${patientsTable.email})) = ${normalizeVerificationEmail(consumedToken.verificationEmail)}`,
      ))
      .returning({ id: patientsTable.id });

    if (!verifiedPatient) return null;
    return consumedToken;
  });

  if (!row) {
    const [existingToken] = await db.select({
      used: loginTokensTable.used,
      nextUrl: loginTokensTable.nextUrl,
    }).from(loginTokensTable).where(eq(loginTokensTable.token, token));

    if (existingToken && existingToken.used && existingToken.nextUrl !== "__password_reset__") {
      res.redirect(`${frontendUrl}/portal?error=already_used_token`);
      return;
    }
    res.redirect(`${frontendUrl}/portal?error=expired_token`);
    return;
  }

  // Strictly replace any existing browser session with a fresh session for row.patientId
  await replacePatientSessionCookie(req, res, row.patientId);
  const targetPath = row.nextUrl && row.nextUrl.startsWith("/portal") ? row.nextUrl : "/portal/dashboard?verified=true";
  const redirectUrl = `${frontendUrl}${targetPath}`;
  res.redirect(redirectUrl);
});

// ── Resend Verification Email ─────────────────────────────────
router.post("/auth/resend-verification", requirePatient, async (req: any, res) => {
  setNoStoreHeaders(res);
  const patient = req.patient;
  if (!patient.email) {
    res.status(400).json({ error: "no_email", message: "No email address found for this account. Please update your profile with an email address." });
    return;
  }
  if (patient.emailVerified) {
    res.status(400).json({ error: "already_verified", message: "Your email is already verified." });
    return;
  }

  // Invalidate old verification tokens for this exact patient only
  await db.update(loginTokensTable)
    .set({ used: true })
    .where(and(
      eq(loginTokensTable.patientId, patient.id),
      ne(loginTokensTable.nextUrl, "__password_reset__"),
    ));

  const token = randomBytes(48).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.insert(loginTokensTable).values({
    token,
    patientId: patient.id,
    nextUrl: "/portal/dashboard?verified=true",
    verificationEmail: normalizeVerificationEmail(patient.email),
    expiresAt,
    used: false,
  });
  const verifyUrl = `${getFrontendUrl(req)}/api/patient/auth/verify?token=${token}`;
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
    console.error("Patient resend verification email error:", error);
    res.status(503).json({
      error: "email_delivery_failed",
      message: "The verification link was created, but the email could not be sent. Check SMTP settings and try again.",
    });
    return;
  }

  res.json({ success: true, message: `Verification email sent to ${patient.email}` });
});

// ── Logout ─────────────────────────────────────────────────────
router.post("/logout", async (req, res) => {
  const token = req.cookies?.patient_session;
  if (token) await deletePatientSession(token);
  res.clearCookie("patient_session");
  res.json({ success: true });
});

// ── Forgot Password ────────────────────────────────────────────
router.post("/auth/forgot-password", verifyRecaptcha("patient_forgot_password"), async (req, res) => {
  const { email } = req.body;
  if (!email || typeof email !== "string") {
    res.status(400).json({ error: "validation_error", message: "Email is required." });
    return;
  }

  const normalizedEmail = email.toLowerCase().trim();
  const [patient] = await db.select().from(patientsTable)
    .where(and(eq(patientsTable.deleteColumn, 0), sql`lower(${patientsTable.email}) = ${normalizedEmail}`));

  // Always respond success to prevent email enumeration
  if (!patient) {
    res.json({ success: true });
    return;
  }

  const token = randomBytes(48).toString("hex");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
  await db.insert(loginTokensTable).values({
    token, patientId: patient.id, nextUrl: "__password_reset__", expiresAt, used: false,
  });

  const resetUrl = `${getFrontendUrl(req)}/portal/login?reset_token=${token}`;
  sendPasswordResetEmail({ to: normalizedEmail, name: patient.name, resetUrl }).catch(console.error);

  res.json({ success: true });
});

// ── Reset Password ─────────────────────────────────────────────
router.post("/auth/reset-password", verifyRecaptcha("patient_reset_password"), async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password || typeof token !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "validation_error", message: "Token and new password are required." });
    return;
  }
  const passwordValidation = validatePatientPassword(password);
  if (!passwordValidation.valid) {
    res.status(400).json({ error: passwordValidation.error, message: passwordValidation.message });
    return;
  }

  const [row] = await db.select().from(loginTokensTable).where(
    and(eq(loginTokensTable.token, token), eq(loginTokensTable.nextUrl, "__password_reset__"))
  );

  if (!row || row.used || row.expiresAt < new Date()) {
    res.status(400).json({ error: "invalid_token", message: "This reset link is invalid or has expired. Please request a new one." });
    return;
  }

  const passwordHash = await hashPassword(password);

  // Atomic database transaction: invalidate ALL existing patient sessions, update password hash, and mark token as used
  await db.transaction(async (tx) => {
    // 1. Invalidate ALL existing patient sessions for this patient (prevents any compromised session from persisting)
    await tx.delete(patientSessionsTable).where(eq(patientSessionsTable.patientId, row.patientId));
    // 2. Update password hash
    await tx.update(patientsTable).set({ passwordHash }).where(eq(patientsTable.id, row.patientId));
    // 3. Mark reset token as used
    await tx.update(loginTokensTable).set({ used: true }).where(eq(loginTokensTable.token, token));
  });

  const [patient] = await db.select().from(patientsTable).where(and(eq(patientsTable.id, row.patientId), eq(patientsTable.deleteColumn, 0)));

  // Record Audit Log: Patient completed password reset
  const ipAddress = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || req.socket.remoteAddress || null;
  try {
    await logAuditEvent({
      action: "PATIENT_PASSWORD_RESET_COMPLETED",
      targetType: "patient",
      targetId: row.patientId,
      status: "success",
      details: {
        patientCode: patient?.patientCode ?? null,
        patientName: patient?.name ?? null,
        maskedEmail: patient?.email ? maskEmail(patient.email) : null,
      },
      ipAddress,
    });
  } catch (auditErr) {
    console.error("Critical: Failed to log patient password reset completion audit:", auditErr);
  }

  // Clear existing session cookie so patient must authenticate with their new credentials
  res.clearCookie("patient_session");
  res.json({
    success: true,
    message: "Password has been reset successfully. Please sign in with your new password.",
    patient: patient ? serializePatient(patient) : null,
  });
});

// ── Me ─────────────────────────────────────────────────────────
router.get("/me", async (req, res) => {
  setNoStoreHeaders(res);
  const token = req.cookies?.patient_session;
  if (!token) {
    res.json(null);
    return;
  }
  const patient = await verifyPatientSession(token);
  if (!patient) {
    res.clearCookie("patient_session", { path: "/" });
    res.json(null);
    return;
  }
  res.json(serializePatient(patient));
});

// ── Helpers for Patient Data ZIP Export ──────────────────────
async function resolveFileBuffer(objectPath: string | null | undefined): Promise<Buffer | null> {
  if (!objectPath || typeof objectPath !== "string") return null;
  const localFile = findExistingFile(objectPath);
  if (localFile && fs.existsSync(localFile)) {
    try {
      return fs.readFileSync(localFile);
    } catch (e) {
      console.warn("[export-data] Error reading local file:", localFile, e);
    }
  }
  try {
    const file = await objectStorageService.getObjectEntityFile(objectPath);
    const resp = await objectStorageService.downloadObject(file);
    if (resp.body) {
      const arrayBuf = await resp.arrayBuffer();
      return Buffer.from(arrayBuf);
    }
  } catch {
    // Not found in GCS
  }
  return null;
}

function getDeduplicatedFilename(originalName: string, usedNames: Set<string>): string {
  let cleanName = path.basename(originalName).replace(/[/\\]/g, "_").replace(/\.\./g, "_").trim();
  if (!cleanName || cleanName === "." || cleanName === "..") {
    cleanName = "attachment";
  }

  const parsed = path.parse(cleanName);
  let finalName = cleanName;
  let counter = 1;

  while (usedNames.has(finalName.toLowerCase())) {
    finalName = `${parsed.name}_${counter}${parsed.ext}`;
    counter++;
  }

  usedNames.add(finalName.toLowerCase());
  return finalName;
}

function hasAppointmentPrescription(rx: { photoObjectPath?: string | null; notes?: string | null } | null | undefined): boolean {
  if (!rx) return false;
  if (rx.photoObjectPath) return true;
  if (!rx.notes) return false;
  const t = rx.notes.trim();
  if (!t) return false;
  if (t.startsWith("{")) {
    try {
      const parsed = JSON.parse(t);
      if (parsed.token && !parsed.digitalPrescription) return false;
      return !!(parsed.digitalPrescription || (Array.isArray(parsed.formulationRows) && parsed.formulationRows.length > 0) || parsed.diagnosis || (typeof parsed.notes === "string" && parsed.notes.trim().length > 0));
    } catch {
      return false;
    }
  }
  return true;
}

// ── GET /api/patient/me/export-data ─────────────────────────────
router.get("/me/export-data", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  try {
    const zip = new JSZip();

    // FOLDER STRUCTURE:
    // 1. Prescriptions/ (prescriptions directly inside, no "Files" subfolder)
    // 2. Medical_Documents/ (medical documents directly inside)
    zip.folder("Prescriptions");
    zip.folder("Medical_Documents");

    // 1. Fetch authorized prescriptions (both online & offline)
    const onlineRx = await db
      .select({
        id: prescriptionsTable.id,
        photoObjectPath: prescriptionsTable.photoObjectPath,
        notes: prescriptionsTable.notes,
      })
      .from(prescriptionsTable)
      .innerJoin(onlineAppointmentsTable, eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id))
      .where(and(
        eq(onlineAppointmentsTable.patientId, patient.id),
        eq(onlineAppointmentsTable.deleteColumn, 0),
        eq(prescriptionsTable.deleteColumn, 0)
      ));

    const physicalConditions = [
      and(
        eq(appointmentsTable.patientId, patient.id),
        eq(appointmentsTable.deleteColumn, 0)
      )
    ];
    if (patient.email) {
      physicalConditions.push(and(
        sql`lower(${appointmentsTable.patientEmail}) = ${patient.email.toLowerCase().trim()}`,
        eq(appointmentsTable.deleteColumn, 0)
      ));
    }
    if (patient.phone) {
      physicalConditions.push(and(
        eq(appointmentsTable.patientPhone, patient.phone),
        eq(appointmentsTable.deleteColumn, 0)
      ));
    }

    const physicalRx = await db
      .select({
        id: prescriptionsTable.id,
        photoObjectPath: prescriptionsTable.photoObjectPath,
        notes: prescriptionsTable.notes,
      })
      .from(prescriptionsTable)
      .innerJoin(appointmentsTable, eq(prescriptionsTable.appointmentId, appointmentsTable.id))
      .where(and(
        or(...physicalConditions),
        eq(prescriptionsTable.deleteColumn, 0)
      ));

    const allValidRx = [...onlineRx, ...physicalRx].filter(r => hasAppointmentPrescription(r));
    const allRxIds = Array.from(new Set(allValidRx.map(r => r.id)));
    const rxUsedNames = new Set<string>();

    for (const rxId of allRxIds) {
      const rxData = await getPrescriptionBufferAndName({
        rxIdOrApptParam: rxId,
        authenticatedPatientId: patient.id,
      });

      if (rxData && rxData.buffer && rxData.buffer.length > 0) {
        const safeName = getDeduplicatedFilename(rxData.fileName, rxUsedNames);
        zip.file(`Prescriptions/${safeName}`, rxData.buffer);
      }
    }

    // 2. Fetch authorized medical documents
    const medicalDocs = await db
      .select()
      .from(patientDocumentsTable)
      .where(and(
        eq(patientDocumentsTable.patientId, patient.id),
        eq(patientDocumentsTable.deleteColumn, 0)
      ));

    const docUsedNames = new Set<string>();
    for (const doc of medicalDocs) {
      if (!doc.objectPath) continue;
      const buf = await resolveFileBuffer(doc.objectPath);
      if (buf && buf.length > 0) {
        const safeName = getDeduplicatedFilename(doc.name || `document_${doc.id}.pdf`, docUsedNames);
        zip.file(`Medical_Documents/${safeName}`, buf);
      }
    }

    const patientCode = (patient.patientCode && patient.patientCode.trim()) ? patient.patientCode.trim() : `P${patient.id}`;
    const zipFilename = `Susruta_Hospital_Patient_Data_${patientCode}.zip`;

    const zipBuffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${zipFilename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(zipBuffer);
  } catch (err: any) {
    console.error("[Export Data Error]", err);
    res.status(500).json({ error: "export_failed", message: "Unable to download your files. Please try again." });
  }
});

// ── POST /api/patient/account/deactivate ─────────────────────────
router.post("/account/deactivate", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  try {
    // 1. Invalidate all active patient sessions
    await db.delete(patientSessionsTable).where(eq(patientSessionsTable.patientId, patient.id));

    // 2. Set deleteColumn = 1 on patientsTable (temporarily deactivated)
    await db.update(patientsTable).set({ deleteColumn: 1 }).where(eq(patientsTable.id, patient.id));

    // 3. Clear session cookie
    res.clearCookie("patient_session", cookieOpts());

    res.json({
      success: true,
      message: "Your account has been temporarily deactivated.",
    });
  } catch (err: any) {
    console.error("[Account Deactivation Error]", err);
    res.status(500).json({ error: "server_error", message: "Failed to deactivate account. Please try again." });
  }
});

// ── POST /api/patient/account/delete-request ─────────────────────
router.post("/account/delete-request", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  try {
    await syncExpiredDeletionRequests();

    // Check if an existing active deletion request exists (PENDING or ELIGIBLE_FOR_DELETION)
    const [existing] = await db
      .select()
      .from(accountDeletionRequestsTable)
      .where(and(
        eq(accountDeletionRequestsTable.patientId, patient.id),
        inArray(accountDeletionRequestsTable.status, ["PENDING", "ELIGIBLE_FOR_DELETION"]),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ));

    if (existing) {
      res.status(409).json({
        error: "already_submitted",
        message: "Account deletion request already submitted.",
        request: formatDeletionRequest(existing),
      });
      return;
    }

    const now = new Date();
    const cancellationDeadline = new Date(now.getTime() + CANCELLATION_PERIOD_MS);

    const [newRequest] = await db
      .insert(accountDeletionRequestsTable)
      .values({
        patientId: patient.id,
        patientCode: patient.patientCode ?? null,
        patientName: patient.name,
        patientEmail: patient.email ?? "",
        status: "PENDING",
        reason: typeof req.body?.reason === "string" ? req.body.reason.trim() : null,
        cancellationDeadline,
        isSeen: false,
        deleteColumn: 0,
        createdAt: now,
      })
      .returning();

    notifyAdminNewAccountDeletionRequest(formatDeletionRequest(newRequest, now));

    res.status(201).json({
      success: true,
      message: "Your account deletion request has been submitted. You have 15 days to cancel this request.",
      description: "Your request has been sent to the hospital administrator. You can cancel this request within 15 days from your Patient Profile.",
      request: formatDeletionRequest(newRequest, now),
    });
  } catch (err: any) {
    console.error("[Account Deletion Request Error]", err);
    res.status(500).json({ error: "server_error", message: "Failed to submit account deletion request. Please try again." });
  }
});

// ── GET /api/patient/account/delete-request ──────────────────────
router.get("/account/delete-request", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  try {
    await syncExpiredDeletionRequests();

    const [existing] = await db
      .select()
      .from(accountDeletionRequestsTable)
      .where(and(
        eq(accountDeletionRequestsTable.patientId, patient.id),
        inArray(accountDeletionRequestsTable.status, ["PENDING", "ELIGIBLE_FOR_DELETION"]),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ))
      .orderBy(desc(accountDeletionRequestsTable.createdAt))
      .limit(1);

    if (existing) {
      res.json({
        hasPendingRequest: true,
        request: formatDeletionRequest(existing),
      });
    } else {
      res.json({
        hasPendingRequest: false,
        request: null,
      });
    }
  } catch (err: any) {
    console.error("[Get Account Deletion Request Error]", err);
    res.status(500).json({ error: "server_error", message: "Failed to fetch deletion request status." });
  }
});

// ── POST /api/patient/account/delete-request/cancel ───────────────
router.post("/account/delete-request/cancel", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  try {
    await syncExpiredDeletionRequests();

    // Fetch the most recent deletion request for this patient
    const [latestReq] = await db
      .select()
      .from(accountDeletionRequestsTable)
      .where(and(
        eq(accountDeletionRequestsTable.patientId, patient.id),
        eq(accountDeletionRequestsTable.deleteColumn, 0)
      ))
      .orderBy(desc(accountDeletionRequestsTable.createdAt))
      .limit(1);

    if (!latestReq) {
      res.status(404).json({
        error: "not_found",
        message: "No account deletion request found for this account.",
      });
      return;
    }

    // Edge case: Already cancelled
    if (latestReq.status === "CANCELLED") {
      res.status(400).json({
        error: "already_cancelled",
        message: "This deletion request has already been cancelled.",
      });
      return;
    }

    // Edge case: Already processed by Admin
    if (latestReq.status === "COMPLETED" || latestReq.status === "DELETED") {
      res.status(400).json({
        error: "already_processed",
        message: "This deletion request can no longer be cancelled.",
      });
      return;
    }

    const now = new Date();
    const isExpired =
      latestReq.status === "ELIGIBLE_FOR_DELETION" ||
      (latestReq.cancellationDeadline && new Date(latestReq.cancellationDeadline).getTime() <= now.getTime());

    // Edge case: 15-day period expired
    if (isExpired) {
      if (latestReq.status !== "ELIGIBLE_FOR_DELETION") {
        await db
          .update(accountDeletionRequestsTable)
          .set({ status: "ELIGIBLE_FOR_DELETION" })
          .where(eq(accountDeletionRequestsTable.id, latestReq.id));
      }

      res.status(400).json({
        error: "cancellation_period_expired",
        message: "The 15-day cancellation period has expired. This request can no longer be cancelled.",
      });
      return;
    }

    // Atomic cancellation in transaction
    await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(accountDeletionRequestsTable)
        .set({
          status: "CANCELLED",
          cancelledAt: now,
          notes: "Account deletion request cancelled by patient during 15-day cancellation grace period.",
        })
        .where(and(
          eq(accountDeletionRequestsTable.id, latestReq.id),
          eq(accountDeletionRequestsTable.status, "PENDING")
        ))
        .returning();

      if (!updated) {
        throw new Error("concurrent_modification");
      }

      // Restore patient's active status if deactivated
      await tx
        .update(patientsTable)
        .set({ deleteColumn: 0 })
        .where(eq(patientsTable.id, patient.id));
    });

    notifyAdminAccountDeletionRequestCancelled({ id: latestReq.id, patientId: patient.id, status: "CANCELLED" });

    res.json({
      success: true,
      message: "Your account deletion request has been cancelled successfully.",
    });
  } catch (err: any) {
    if (err?.message === "concurrent_modification") {
      res.status(409).json({
        error: "conflict",
        message: "This deletion request could not be cancelled because its status was concurrently modified.",
      });
      return;
    }
    console.error("[Cancel Account Deletion Request Error]", err);
    res.status(500).json({
      error: "server_error",
      message: "Failed to cancel account deletion request. Please try again.",
    });
  }
});

// ── Profile: Update Full Name ──────────────────────────────────
router.patch("/profile/name", requirePatient, async (req: any, res) => {
  const { name } = req.body;
  if (!name || typeof name !== "string" || name.trim().length < 2 || name.trim().length > 100) {
    res.status(400).json({ error: "validation_error", message: "Full name must be between 2 and 100 characters." });
    return;
  }
  const trimmedName = name.trim();
  const [updated] = await db.update(patientsTable)
    .set({ name: trimmedName })
    .where(eq(patientsTable.id, req.patient.id))
    .returning();

  res.json({ success: true, message: "Full name updated successfully!", patient: serializePatient(updated) });
});

// ── Profile: Update Date of Birth, Gender & Address Details ────
router.patch("/profile/details", requirePatient, async (req: any, res) => {
  try {
    await ensurePatientDobColumn();
    const { dateOfBirth, gender, postalCode, country, state, city, address } = req.body;
    const updates: any = {};
    if (dateOfBirth !== undefined && dateOfBirth !== null && dateOfBirth !== "") {
      if (typeof dateOfBirth !== "string") {
        res.status(400).json({ error: "validation_error", message: "Please enter a valid date of birth." });
        return;
      }
      const calculatedAge = calculateAgeFromDob(dateOfBirth.trim());
      if (calculatedAge === null) {
        res.status(400).json({ error: "validation_error", message: "Please enter a valid date of birth." });
        return;
      }
      updates.dateOfBirth = dateOfBirth.trim();
      updates.age = calculatedAge;
    }
    if (gender !== undefined && gender !== null && gender !== "") {
      if (typeof gender !== "string" || !["Male", "Female", "Other"].includes(gender.trim())) {
        res.status(400).json({ error: "validation_error", message: "Please select a valid gender (Male, Female, Other)." });
        return;
      }
      updates.gender = gender.trim();
    }
    if (postalCode !== undefined) {
      if (postalCode === null || (typeof postalCode === "string" && postalCode.trim() === "")) {
        updates.postalCode = null;
      } else if (typeof postalCode !== "string" || postalCode.trim().length > 20) {
        res.status(400).json({ error: "validation_error", message: "PIN Code / ZIP Code must be 20 characters or less." });
        return;
      } else {
        updates.postalCode = postalCode.trim();
      }
    }
    if (country !== undefined && country !== null) {
      if (typeof country !== "string" || country.trim().length === 0 || country.trim().length > 120) {
        res.status(400).json({ error: "validation_error", message: "Please select or enter a valid country." });
        return;
      }
      updates.country = country.trim();
    }
    if (state !== undefined && state !== null) {
      if (typeof state !== "string" || state.trim().length === 0 || state.trim().length > 120) {
        res.status(400).json({ error: "validation_error", message: "Please select or enter a valid state / province." });
        return;
      }
      updates.state = state.trim();
    }
    if (city !== undefined && city !== null) {
      if (typeof city !== "string" || city.trim().length === 0 || city.trim().length > 120) {
        res.status(400).json({ error: "validation_error", message: "Please select or enter a valid city." });
        return;
      }
      updates.city = city.trim();
    }
    if (address !== undefined) {
      if (address === null || (typeof address === "string" && address.trim() === "")) {
        updates.address = null;
      } else if (typeof address !== "string" || address.trim().length > 500) {
        res.status(400).json({ error: "validation_error", message: "Full address must be 500 characters or less." });
        return;
      } else {
        updates.address = address.trim();
      }
    }
    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "validation_error", message: "Nothing to update." });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(patientsTable)
        .set(updates)
        .where(eq(patientsTable.id, req.patient.id))
        .returning();

      const changes = computeFieldChanges(req.patient, row, ["dateOfBirth", "age", "gender", "postalCode", "country", "state", "city", "address"]);
      res.locals.auditLogged = true;
      await logAuditEvent(
        {
          action: "PATIENT_PROFILE_UPDATED",
          module: "profile",
          portal: "Patient Portal",
          actorId: req.patient.id,
          actorName: req.patient.name || req.patient.patientCode || "Patient",
          actorRole: "patient",
          targetType: "patient",
          targetId: req.patient.id,
          entityLabel: req.patient.patientCode || req.patient.name,
          status: "success",
          changes,
          ipAddress: req.ip || null,
        },
        tx
      );
      return row;
    });

    res.json({ success: true, message: "Profile details updated successfully!", patient: serializePatient(updated) });
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to update profile details." });
  }
});

// ── Profile: Update Avatar ─────────────────────────────────────
router.patch("/profile/avatar", requirePatient, async (req: any, res) => {
  try {
    const { avatarUrl } = req.body;
    if (avatarUrl !== null && avatarUrl !== undefined && typeof avatarUrl !== "string") {
      res.status(400).json({ error: "validation_error", message: "Invalid avatar URL." });
      return;
    }
    const cleanAvatarUrl = typeof avatarUrl === "string" && avatarUrl.trim() ? avatarUrl.trim() : null;

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(patientsTable)
        .set({ avatarUrl: cleanAvatarUrl })
        .where(eq(patientsTable.id, req.patient.id))
        .returning();

      res.locals.auditLogged = true;
      await logAuditEvent(
        {
          action: cleanAvatarUrl ? "PATIENT_AVATAR_UPDATED" : "PATIENT_AVATAR_REMOVED",
          module: "profile",
          portal: "Patient Portal",
          actorId: req.patient.id,
          actorName: req.patient.name || req.patient.patientCode || "Patient",
          actorRole: "patient",
          targetType: "patient",
          targetId: req.patient.id,
          entityLabel: req.patient.patientCode || req.patient.name,
          status: "success",
          ipAddress: req.ip || null,
        },
        tx
      );
      return row;
    });

    res.json({ success: true, message: "Profile picture updated!", patient: serializePatient(updated) });
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to update profile picture." });
  }
});

// ── Profile: Update Address ────────────────────────────────────
router.patch("/profile/address", requirePatient, async (req: any, res) => {
  const { address } = req.body;
  if (address !== null && address !== undefined && typeof address !== "string") {
    res.status(400).json({ error: "validation_error", message: "Invalid address." });
    return;
  }
  const trimmedAddress = typeof address === "string" ? address.trim() : "";
  if (trimmedAddress.length > 500) {
    res.status(400).json({ error: "validation_error", message: "Full address must be 500 characters or less." });
    return;
  }
  const [updated] = await db.update(patientsTable)
    .set({ address: trimmedAddress || null })
    .where(eq(patientsTable.id, req.patient.id))
    .returning();

  res.json({ success: true, message: "Address updated successfully!", patient: serializePatient(updated) });
});

// ── Profile: Request Email Change OTP ─────────────────────────
router.post("/profile/request-email-otp", requirePatient, async (req: any, res) => {
  const { newEmail } = req.body;
  const normalized = normalizePatientEmail(newEmail);
  if (!normalized) {
    res.status(400).json({ error: "validation_error", message: "Please provide a valid email address." });
    return;
  }

  if (normalized.toLowerCase() === req.patient.email.toLowerCase()) {
    res.status(400).json({ error: "same_email", message: "This is already your current registered email." });
    return;
  }

  // Check if taken by another patient
  const [existing] = await db.select({ id: patientsTable.id }).from(patientsTable)
    .where(and(sql`lower(${patientsTable.email}) = ${normalized.toLowerCase()}`, ne(patientsTable.id, req.patient.id)));
  if (existing) {
    res.status(400).json({ error: "email_taken", message: "This email address is already in use by another account." });
    return;
  }

  // Rate limiting & cooldown
  const now = new Date();
  const [activeOtp] = await db.select().from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, req.patient.id),
      eq(patientOtpsTable.type, "email_change"),
      eq(patientOtpsTable.verified, false),
      sql`${patientOtpsTable.resendAfter} > ${now}`
    )
  );
  if (activeOtp) {
    const remainingSecs = Math.max(1, Math.ceil((activeOtp.resendAfter.getTime() - now.getTime()) / 1000));
    res.status(429).json({ error: "cooldown", message: `Please wait ${remainingSecs} seconds before requesting another code.`, cooldownSeconds: remainingSecs });
    return;
  }

  // Hourly limit: max 5 requests per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const [hourlyCount] = await db.select({ count: sql<number>`count(*)` }).from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, req.patient.id),
      eq(patientOtpsTable.type, "email_change"),
      sql`${patientOtpsTable.createdAt} > ${oneHourAgo}`
    )
  );
  if (Number(hourlyCount?.count || 0) >= 5) {
    res.status(429).json({ error: "rate_limit", message: "Too many attempts. For security, please try again in an hour." });
    return;
  }

  // Invalidate any previous unused email OTPs for this patient
  await db.delete(patientOtpsTable).where(
    and(eq(patientOtpsTable.patientId, req.patient.id), eq(patientOtpsTable.type, "email_change"))
  );

  const otp = randomInt(100000, 1000000).toString();
  const otpHash = hashOtp(req.patient.id, normalized, otp);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  const resendAfter = new Date(Date.now() + 60 * 1000);

  await db.insert(patientOtpsTable).values({
    patientId: req.patient.id,
    type: "email_change",
    targetValue: normalized,
    otpHash,
    attempts: 0,
    expiresAt,
    resendAfter,
    verified: false,
  });

  sendProfileEmailOtp({ to: normalized, name: req.patient.name, otp, newEmail: normalized }).catch(console.error);

  res.json({ success: true, message: `Verification code sent to ${normalized}. It expires in 10 minutes.`, cooldownSeconds: 60 });
});

// ── Profile: Verify Email Change OTP ──────────────────────────
router.post("/profile/verify-email-otp", requirePatient, async (req: any, res) => {
  const { newEmail, otp } = req.body;
  const normalized = normalizePatientEmail(newEmail);
  if (!normalized || !otp || typeof otp !== "string" || !/^\d{6}$/.test(otp.trim())) {
    res.status(400).json({ error: "validation_error", message: "Valid new email and 6-digit code are required." });
    return;
  }

  const [record] = await db.select().from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, req.patient.id),
      eq(patientOtpsTable.type, "email_change"),
      eq(patientOtpsTable.targetValue, normalized),
      eq(patientOtpsTable.verified, false)
    )
  );

  if (!record || record.expiresAt < new Date()) {
    res.status(400).json({ error: "expired_otp", message: "Verification code has expired or is invalid. Please request a new one." });
    return;
  }

  if (record.attempts >= 5) {
    res.status(400).json({ error: "too_many_attempts", message: "Too many failed attempts. For security, please request a new verification code." });
    return;
  }

  const isValid = verifyOtpHash(req.patient.id, normalized, otp.trim(), record.otpHash);
  if (!isValid) {
    const newAttempts = record.attempts + 1;
    await db.update(patientOtpsTable).set({ attempts: newAttempts }).where(eq(patientOtpsTable.id, record.id));
    const remaining = 5 - newAttempts;
    res.status(400).json({
      error: "invalid_otp",
      message: remaining > 0 ? `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.` : "Incorrect code. Maximum attempts exceeded. Please request a new code.",
    });
    return;
  }

  // Double check email not taken
  const [existing] = await db.select({ id: patientsTable.id }).from(patientsTable)
    .where(and(sql`lower(${patientsTable.email}) = ${normalized.toLowerCase()}`, ne(patientsTable.id, req.patient.id)));
  if (existing) {
    res.status(400).json({ error: "email_taken", message: "This email address was recently registered to another account." });
    return;
  }

  // Mark verified
  await db.update(patientOtpsTable).set({ verified: true }).where(eq(patientOtpsTable.id, record.id));

  const oldEmail = req.patient.email;
  const [updated] = await db.update(patientsTable)
    .set({ email: normalized, emailVerified: true })
    .where(eq(patientsTable.id, req.patient.id))
    .returning();

  // Send security alert to old email
  sendEmailChangeNotification({ to: oldEmail, name: req.patient.name, newEmail: normalized }).catch(console.error);

  res.json({ success: true, message: "Email updated and verified successfully!", patient: serializePatient(updated) });
});

// ── Profile: Request Phone Change OTP ─────────────────────────
router.post("/profile/request-phone-otp", requirePatient, async (req: any, res) => {
  const { newPhone, countryCode } = req.body;
  const detected = detectCountryFromPhone(newPhone);
  const effectiveCountry = countryCode || detected?.code || "IN";
  const parsed = validatePatientPhone(newPhone, effectiveCountry);
  if (!parsed.valid) {
    res.status(400).json({ error: "validation_error", message: parsed.message });
    return;
  }
  const formattedPhone = parsed.e164;

  if (req.patient.phone === formattedPhone) {
    res.status(400).json({ error: "same_phone", message: "This is already your current registered phone number." });
    return;
  }

  // Rate limiting & cooldown
  const now = new Date();
  const [activeOtp] = await db.select().from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, req.patient.id),
      eq(patientOtpsTable.type, "phone_change"),
      eq(patientOtpsTable.verified, false),
      sql`${patientOtpsTable.resendAfter} > ${now}`
    )
  );
  if (activeOtp) {
    const remainingSecs = Math.max(1, Math.ceil((activeOtp.resendAfter.getTime() - now.getTime()) / 1000));
    res.status(429).json({ error: "cooldown", message: `Please wait ${remainingSecs} seconds before requesting another code.`, cooldownSeconds: remainingSecs });
    return;
  }

  // Hourly limit: max 5 requests per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const [hourlyCount] = await db.select({ count: sql<number>`count(*)` }).from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, req.patient.id),
      eq(patientOtpsTable.type, "phone_change"),
      sql`${patientOtpsTable.createdAt} > ${oneHourAgo}`
    )
  );
  if (Number(hourlyCount?.count || 0) >= 5) {
    res.status(429).json({ error: "rate_limit", message: "Too many attempts. For security, please try again in an hour." });
    return;
  }

  // Invalidate previous phone OTPs for this patient
  await db.delete(patientOtpsTable).where(
    and(eq(patientOtpsTable.patientId, req.patient.id), eq(patientOtpsTable.type, "phone_change"))
  );

  const otp = randomInt(100000, 1000000).toString();
  const otpHash = hashOtp(req.patient.id, formattedPhone, otp);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  const resendAfter = new Date(Date.now() + 60 * 1000);

  await db.insert(patientOtpsTable).values({
    patientId: req.patient.id,
    type: "phone_change",
    targetValue: formattedPhone,
    otpHash,
    attempts: 0,
    expiresAt,
    resendAfter,
    verified: false,
  });

  // Send OTP directly to registered email
  sendProfilePhoneOtp({
    to: req.patient.email,
    name: req.patient.name,
    otp,
    newPhone: formattedPhone,
  }).catch((err) => {
    console.error("Failed to send phone update verification code email:", err);
  });

  res.json({
    success: true,
    message: `Verification code sent to your registered email (${req.patient.email}). It expires in 10 minutes.`,
    registeredEmail: req.patient.email,
    cooldownSeconds: 60,
  });
});

// ── Profile: Verify Phone Change OTP ──────────────────────────
router.post("/profile/verify-phone-otp", requirePatient, async (req: any, res) => {
  const { newPhone, countryCode, otp } = req.body;
  const detected = detectCountryFromPhone(newPhone);
  const effectiveCountry = countryCode || detected?.code || "IN";
  const parsed = validatePatientPhone(newPhone, effectiveCountry);
  if (!parsed.valid || !otp || typeof otp !== "string" || !/^\d{6}$/.test(otp.trim())) {
    res.status(400).json({ error: "validation_error", message: parsed.valid ? "A 6-digit verification code is required." : parsed.message });
    return;
  }
  const formattedPhone = parsed.e164;

  const [record] = await db.select().from(patientOtpsTable).where(
    and(
      eq(patientOtpsTable.patientId, req.patient.id),
      eq(patientOtpsTable.type, "phone_change"),
      eq(patientOtpsTable.targetValue, formattedPhone),
      eq(patientOtpsTable.verified, false)
    )
  );

  if (!record || record.expiresAt < new Date()) {
    res.status(400).json({ error: "expired_otp", message: "Verification code has expired or is invalid. Please request a new one." });
    return;
  }

  if (record.attempts >= 5) {
    res.status(400).json({ error: "too_many_attempts", message: "Too many failed attempts. For security, please request a new verification code." });
    return;
  }

  const isValid = verifyOtpHash(req.patient.id, formattedPhone, otp.trim(), record.otpHash);
  if (!isValid) {
    const newAttempts = record.attempts + 1;
    await db.update(patientOtpsTable).set({ attempts: newAttempts }).where(eq(patientOtpsTable.id, record.id));
    const remaining = 5 - newAttempts;
    res.status(400).json({
      error: "invalid_otp",
      message: remaining > 0 ? `Incorrect verification code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.` : "Incorrect code. Maximum attempts exceeded. Please request a new code.",
    });
    return;
  }

  // Mark verified
  await db.update(patientOtpsTable).set({ verified: true }).where(eq(patientOtpsTable.id, record.id));

  const [updated] = await db.update(patientsTable)
    .set({ phone: formattedPhone })
    .where(eq(patientsTable.id, req.patient.id))
    .returning();

  res.json({ success: true, message: "Phone number updated successfully!", patient: serializePatient(updated) });
});


// ── SSE — real-time join notifications ────────────────────────
router.get("/sse", requirePatient, (req: any, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write(": connected\n\n");

  const client: PatientSseClient = { patientId: req.patient.id, res };
  patientSseClients.add(client);
  const cleanupDirect = addDirectCallPatientClient(req.patient.id, res);
  const cleanupNotifications = registerPatientNotificationResponse(req.patient.id, res);

  const heartbeat = setInterval(() => {
    try { res.write(": ping\n\n"); } catch { clearInterval(heartbeat); }
  }, 15000);

  req.on("close", () => {
    patientSseClients.delete(client);
    cleanupDirect();
    cleanupNotifications();
    clearInterval(heartbeat);
  });
});

export function notifyPatientAppointmentUpdated(patientId: number) {
  const payload = JSON.stringify({ type: "appointment_updated" });
  for (const client of patientSseClients) {
    if (client.patientId === patientId) {
      try { client.res.write(`event: appointment_updated\ndata: ${payload}\n\n`); } catch { patientSseClients.delete(client); }
    }
  }
}

export function notifyPatientNextUp(
  patientId: number,
  data: { apptId: number; doctorName: string; notifiedAt: string }
) {
  const payload = `event: next_notify\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of patientSseClients) {
    if (client.patientId === patientId) {
      try {
        client.res.write(payload);
      } catch {
        patientSseClients.delete(client);
      }
    }
  }
}

// ── My Appointments ───────────────────────────────────────────
router.get("/appointments", requirePatient, async (req, res) => {
  const patient = (req as any).patient;
  const conditions = [
    and(
      eq(appointmentsTable.patientId, patient.id),
      eq(appointmentsTable.deleteColumn, 0)
    )
  ];
  if (patient.email) {
    conditions.push(and(
      sql`lower(${appointmentsTable.patientEmail}) = ${patient.email.toLowerCase().trim()}`,
      eq(appointmentsTable.deleteColumn, 0)
    ));
  }
  if (patient.phone) {
    conditions.push(and(
      eq(appointmentsTable.patientPhone, patient.phone),
      eq(appointmentsTable.deleteColumn, 0)
    ));
  }

  const rows = await db
    .select({
      appt: appointmentsTable,
      prescription: prescriptionsTable,
    })
    .from(appointmentsTable)
    .leftJoin(prescriptionsTable, and(
      eq(prescriptionsTable.appointmentId, appointmentsTable.id),
      eq(prescriptionsTable.deleteColumn, 0)
    ))
    .where(or(...conditions))
    .orderBy(desc(appointmentsTable.date));

  const result = rows.map((r) => {
    const a = r.appt;
    if (!a.patientId) {
      db.update(appointmentsTable).set({ patientId: patient.id }).where(eq(appointmentsTable.id, a.id)).catch(() => {});
      a.patientId = patient.id;
    }

    const clinicalNotes = extractClinicalNotes(r.prescription?.notes ?? a.notes);
    const photoPath = r.prescription?.photoObjectPath ?? null;
    const rxUpdatedAt = r.prescription?.updatedAt?.toISOString() ?? a.createdAt?.toISOString() ?? new Date().toISOString();

    return {
      id: a.id,
      patientId: a.patientId,
      patientName: a.patientName,
      patientPhone: a.patientPhone,
      patientEmail: a.patientEmail ?? null,
      date: a.date,
      timeSlot: a.timeSlot,
      status: a.status,
      reason: a.reason ?? null,
      notes: r.prescription?.notes ?? a.notes ?? null,
      arrivedAt: a.arrivedAt?.toISOString() ?? null,
      rescheduleDates: a.rescheduleDates ?? null,
      rescheduleChosen: a.rescheduleChosen ?? null,
      createdAt: a.createdAt?.toISOString() ?? null,
      prescription: (photoPath || r.prescription?.notes || clinicalNotes) ? {
        id: r.prescription?.id ?? a.id,
        photoObjectPath: photoPath,
        notes: r.prescription?.notes ?? a.notes ?? null,
        updatedAt: rxUpdatedAt,
      } : null,
    };
  });

  res.json(result);
});

// ── GET /api/patient/prescriptions/appointment/:type/:id ──────────
// Fetch prescription for a specific consultation/appointment strictly belonging to the authenticated patient
router.get("/prescriptions/appointment/:type/:id", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const apptType = req.params.type; // "online" | "offline"
  const apptId = parseInt(req.params.id, 10);

  if (!apptId || isNaN(apptId)) {
    res.status(400).json({ error: "invalid_id", message: "Valid appointment ID is required." });
    return;
  }

  if (apptType === "online") {
    const [row] = await db
      .select({
        appt: onlineAppointmentsTable,
        slot: onlineSlotsTable,
        prescription: prescriptionsTable,
      })
      .from(onlineAppointmentsTable)
      .innerJoin(onlineSlotsTable, and(
        eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id),
        eq(onlineSlotsTable.deleteColumn, 0)
      ))
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(and(
        eq(onlineAppointmentsTable.id, apptId),
        eq(onlineAppointmentsTable.patientId, patient.id),
        eq(onlineAppointmentsTable.deleteColumn, 0)
      ));

    if (!row) {
      res.status(404).json({ error: "not_found", message: "Consultation not found or unauthorized." });
      return;
    }

    const rx = row.prescription;
    res.json({
      appointmentId: row.appt.id,
      type: "online",
      date: row.slot.date,
      time: `${row.slot.startTime} – ${row.slot.endTime}`,
      prescription: rx ? {
        id: rx.id,
        photoObjectPath: rx.photoObjectPath,
        notes: rx.notes,
        updatedAt: rx.updatedAt.toISOString(),
      } : null,
    });
  } else {
    // Offline hospital appointment
    const conditions = [
      and(
        eq(appointmentsTable.patientId, patient.id),
        eq(appointmentsTable.deleteColumn, 0)
      )
    ];
    if (patient.email) {
      conditions.push(and(
        sql`lower(${appointmentsTable.patientEmail}) = ${patient.email.toLowerCase().trim()}`,
        eq(appointmentsTable.deleteColumn, 0)
      ));
    }
    if (patient.phone) {
      conditions.push(and(
        eq(appointmentsTable.patientPhone, patient.phone),
        eq(appointmentsTable.deleteColumn, 0)
      ));
    }

    const [row] = await db
      .select({
        appt: appointmentsTable,
        prescription: prescriptionsTable,
      })
      .from(appointmentsTable)
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.appointmentId, appointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(and(eq(appointmentsTable.id, apptId), eq(appointmentsTable.deleteColumn, 0), or(...conditions)));

    if (!row) {
      res.status(404).json({ error: "not_found", message: "Consultation not found or unauthorized." });
      return;
    }

    const rx = row.prescription;
    res.json({
      appointmentId: row.appt.id,
      type: "offline",
      date: row.appt.date,
      time: row.appt.timeSlot,
      prescription: rx ? {
        id: rx.id,
        photoObjectPath: rx.photoObjectPath,
        notes: rx.notes,
        updatedAt: rx.updatedAt.toISOString(),
      } : (row.appt.notes ? {
        id: row.appt.id,
        photoObjectPath: null,
        notes: row.appt.notes,
        updatedAt: row.appt.createdAt?.toISOString() ?? new Date().toISOString(),
      } : null),
    });
  }
});

// ── GET /api/patient/prescriptions/:id/download ────────────────────
router.get("/prescriptions/:id/download", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const requestedFileName = typeof req.query.filename === "string" ? req.query.filename : undefined;
  await streamPrescriptionDownload({
    rxIdOrApptParam: String(req.params.id),
    requestedFileName,
    authenticatedPatientId: patient.id,
    res,
  });
});

// ── GET /api/patient/prescriptions/appointment/:type/:id/download ──
router.get("/prescriptions/appointment/:type/:id/download", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const requestedFileName = typeof req.query.filename === "string" ? req.query.filename : undefined;
  await streamPrescriptionDownload({
    rxIdOrApptParam: `appt-${String(req.params.type)}-${String(req.params.id)}`,
    requestedFileName,
    authenticatedPatientId: patient.id,
    res,
  });
});

// ── Book Appointment ──────────────────────────────────────────
const BookBody = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timeSlot: z.string(),
  reason: z.string().optional(),
  patientName: z.string().min(1),
  patientPhone: z.string().min(6),
});

router.post("/appointments", requirePatient, async (req, res) => {
  const patient = (req as any).patient;
  const parsed = BookBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "validation_error", message: "Invalid input" });
    return;
  }
  const { date, timeSlot, reason, patientName, patientPhone } = parsed.data;

  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;

  const isSunday = new Date(date + "T12:00:00+05:30").getDay() === 0;

  const [settings] = await db.select().from(siteSettingsTable);
  const schedulingType = settings?.offlineSchedulingType || "TIME_BASED";

  const configuredTimeMStart = settings?.timeMorningStart || "10:00 AM";
  const configuredTimeMEnd = settings?.timeMorningEnd || "01:30 PM";
  const configuredTimeEStart = settings?.timeEveningStart || "06:00 PM";
  const configuredTimeEEnd = settings?.timeEveningEnd || "10:00 PM";
  const interval = settings?.timeSlotIntervalMinutes || 15;

  const isMorning =
    timeSlot.includes("10 AM") ||
    timeSlot.includes("1:30 PM") ||
    timeSlot.includes("12:30 PM") ||
    timeSlot.includes("1 PM") ||
    timeSlot.includes("Morning") ||
    timeSlot.includes("9 AM") ||
    timeSlot.includes(configuredTimeMStart) ||
    timeSlot.includes(configuredTimeMEnd);
  const isEvening =
    timeSlot.includes("6 PM") ||
    timeSlot.includes("10 PM") ||
    timeSlot.includes("Evening") ||
    timeSlot.includes("4 PM") ||
    timeSlot.includes("5 PM") ||
    timeSlot.includes(configuredTimeEStart) ||
    timeSlot.includes(configuredTimeEEnd);

  const [customTiming] = await db
    .select()
    .from(customDayTimingsTable)
    .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));

  let morningCutoffMins = isSunday ? 13 * 60 : parseTimeString(configuredTimeMEnd);
  let morningEnabled = isSunday ? false : (settings?.timeMorningEnabled ?? true);
  let eveningCutoffMins = isSunday ? 0 : parseTimeString(configuredTimeEEnd);
  let eveningEnabled = isSunday ? false : (settings?.timeEveningEnabled ?? true);

  if (schedulingType === "TOKEN_BASED") {
    morningEnabled = customTiming ? customTiming.morningEnabled : (settings?.tokenMorningEnabled ?? true);
    morningCutoffMins = parseTimeString(customTiming ? customTiming.morningEnd : (settings?.tokenMorningEnd || "01:30 PM"));
    eveningEnabled = customTiming ? customTiming.eveningEnabled : (settings?.tokenEveningEnabled ?? true);
    eveningCutoffMins = parseTimeString(customTiming ? customTiming.eveningEnd : (settings?.tokenEveningEnd || "10:00 PM"));
  } else if (customTiming) {
    morningEnabled = customTiming.morningEnabled;
    morningCutoffMins = parseTimeString(customTiming.morningEnd);
    eveningEnabled = customTiming.eveningEnabled;
    eveningCutoffMins = parseTimeString(customTiming.eveningEnd);
  }

  if (date < todayStr) {
    res.status(400).json({ error: "date_passed", message: "Cannot book appointments for past dates." });
    return;
  }

  if (date === todayStr) {
    if (isMorning && (!morningEnabled || currentMinutes >= morningCutoffMins)) {
      res.status(400).json({ error: "session_expired", message: "Morning session has already ended. Please select another date or evening session." });
      return;
    }
    if (isEvening && (!eveningEnabled || currentMinutes >= eveningCutoffMins)) {
      res.status(400).json({ error: "session_expired", message: "Evening session has already ended. Please select another date." });
      return;
    }
  }

  let generatedToken: string | null = null;
  let allocatedTokenNum: number | null = null;
  const sessionNameForBooking: "morning" | "evening" | null = isMorning ? "morning" : isEvening ? "evening" : null;

  if (schedulingType === "TOKEN_BASED" && sessionNameForBooking) {
    const isSessionEnabled = sessionNameForBooking === "morning" ? morningEnabled : eveningEnabled;
    if (!isSessionEnabled) {
      res.status(400).json({
        error: "session_disabled",
        message: `${sessionNameForBooking === "morning" ? "Morning" : "Evening"} session is closed on this date.`,
      });
      return;
    }

    const maxTokens = sessionNameForBooking === "morning"
      ? (customTiming?.morningMaxTokens ?? settings?.tokenMorningMaxTokens ?? 30)
      : (customTiming?.eveningMaxTokens ?? settings?.tokenEveningMaxTokens ?? 40);

    try {
      await db.transaction(async (tx) => {
        await assertSessionCapacity(tx, date, sessionNameForBooking, maxTokens);
      });
    } catch (err: any) {
      res.status(409).json({ error: "slot_unavailable", message: err.message || "Maximum capacity reached for this session." });
      return;
    }
  } else if (isMorning || isEvening) {
    // TIME_BASED session check
    let maxSlots = isMorning
      ? (customTiming
          ? (customTiming.morningEnabled ? generateTimeSlots(customTiming.morningStart, customTiming.morningEnd, customTiming.slotIntervalMinutes).length : 0)
          : (morningEnabled ? generateTimeSlots(configuredTimeMStart, isSunday ? "01:00 PM" : configuredTimeMEnd, interval).length : 0))
      : (customTiming
          ? (customTiming.eveningEnabled ? generateTimeSlots(customTiming.eveningStart, customTiming.eveningEnd, customTiming.slotIntervalMinutes).length : 0)
          : (eveningEnabled ? (isSunday ? 0 : generateTimeSlots(configuredTimeEStart, configuredTimeEEnd, interval).length) : 0));

    const existingOffline = await db.select().from(appointmentsTable).where(
      and(
        eq(appointmentsTable.date, date),
        ne(appointmentsTable.status, "cancelled"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );

    const sessionBooked = existingOffline.filter((a) => {
      if (isMorning) {
        return (
          a.timeSlot.includes("10 AM") ||
          a.timeSlot.includes("1:30 PM") ||
          a.timeSlot.includes("1 PM") ||
          a.timeSlot.includes("9 AM") ||
          a.timeSlot.includes("Morning") ||
          a.timeSlot.startsWith("08:") ||
          a.timeSlot.startsWith("09:") ||
          a.timeSlot.startsWith("10:") ||
          a.timeSlot.startsWith("11:") ||
          a.timeSlot.startsWith("12:") ||
          a.timeSlot.startsWith("13:") ||
          a.timeSlot.startsWith("01:") ||
          a.timeSlot.startsWith("1:")
        );
      } else {
        return (
          a.timeSlot.includes("6 PM") ||
          a.timeSlot.includes("4 PM") ||
          a.timeSlot.includes("5 PM") ||
          a.timeSlot.includes("Evening") ||
          a.timeSlot.startsWith("16:") ||
          a.timeSlot.startsWith("17:") ||
          a.timeSlot.startsWith("18:") ||
          a.timeSlot.startsWith("19:") ||
          a.timeSlot.startsWith("20:") ||
          a.timeSlot.startsWith("21:") ||
          a.timeSlot.startsWith("04:") ||
          a.timeSlot.startsWith("05:") ||
          a.timeSlot.startsWith("06:") ||
          a.timeSlot.startsWith("07:") ||
          a.timeSlot.startsWith("08:") ||
          a.timeSlot.startsWith("09:")
        );
      }
    });

    if (sessionBooked.length >= maxSlots) {
      res.status(409).json({ error: "slot_unavailable", message: `No slots available for ${timeSlot} on this date.` });
      return;
    }
  } else {
    const existing = await db.select().from(appointmentsTable).where(
      and(
        eq(appointmentsTable.date, date),
        eq(appointmentsTable.timeSlot, timeSlot),
        eq(appointmentsTable.status, "confirmed"),
        eq(appointmentsTable.deleteColumn, 0)
      )
    );
    if (existing.length > 0) {
      res.status(409).json({ error: "slot_unavailable", message: "This time slot is already taken" });
      return;
    }
  }

  const uploadToken = randomBytes(32).toString("hex");

  const notesObj: any = {
    ...(generatedToken ? { token: generatedToken } : {}),
    ...(allocatedTokenNum !== null ? { tokenNumber: allocatedTokenNum } : {}),
    sessionName: sessionNameForBooking,
    schedulingType: (isMorning || isEvening) ? schedulingType : "TIME_BASED",
    isOfflineRegister: true,
    ...(patient.patientCode ? { patientCode: patient.patientCode } : {}),
    uploadToken,
  };

  const [appt] = await db.insert(appointmentsTable).values({
    patientId: patient.id,
    patientName,
    patientPhone,
    patientEmail: patient.email,
    date,
    timeSlot,
    schedulingType: (isMorning || isEvening) ? schedulingType : "TIME_BASED",
    sessionName: sessionNameForBooking,
    tokenNumber: allocatedTokenNum,
    tokenStatus: "waiting",
    reason: reason ?? null,
    notes: JSON.stringify(notesObj),
    status: "confirmed",
    deleteColumn: 0,
  }).returning();

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  await db.insert(offlineQrTokensTable).values({
    token: uploadToken,
    patientId: patient.id,
    appointmentId: appt.id,
    expiresAt,
  });

  const frontendUrl = getFrontendUrl(req);
  const uploadUrl = `${frontendUrl}/portal/document-upload?token=${uploadToken}`;

  const serialized = {
    ...appt,
    patientId: patient.id,
    patientCode: patient.patientCode,
    token: generatedToken,
    tokenNumber: allocatedTokenNum,
    schedulingType: (isMorning || isEvening) ? schedulingType : "TIME_BASED",
    sessionName: sessionNameForBooking,
    uploadToken,
    uploadUrl,
    createdAt: appt.createdAt?.toISOString() ?? null,
    arrivedAt: null
  };
  notifyNewAppointment(serialized);

  const emailToUse = patient.email || appt.patientEmail;
  if (emailToUse) {
    console.log("[appointment-email] Sending offline appointment notification.");
    sendAppointmentAckEmail({
      to: emailToUse,
      patientName,
      type: "offline",
      date,
      timeSlot,
      reason: reason ?? undefined,
    }).catch((err) => console.error("[email] offline ack failed:", err));
  }

  res.status(201).json(serialized);
});

// ── Confirm Follow-up ─────────────────────────────────────────
router.patch("/appointments/:id/confirm-followup", requirePatient, async (req, res) => {
  const patient = (req as any).patient;
  const id = parseInt(req.params.id);
  const [appt] = await db.select().from(appointmentsTable).where(
    and(
      eq(appointmentsTable.id, id),
      eq(appointmentsTable.patientId, patient.id),
      eq(appointmentsTable.deleteColumn, 0)
    )
  );
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  const [updated] = await db.update(appointmentsTable)
    .set({ followUpConfirmed: true })
    .where(eq(appointmentsTable.id, id))
    .returning();
  res.json({ ...updated, createdAt: updated.createdAt?.toISOString() ?? null });
});


async function handleOnlineRescheduleChoice(req: any, res: any, patient: any, id: number, { chosenDate, chosenTime, optionIndex, slotId }: any) {
  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
      patient: patientsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, and(eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id), eq(onlineSlotsTable.deleteColumn, 0)))
    .innerJoin(patientsTable, and(eq(onlineAppointmentsTable.patientId, patientsTable.id), eq(patientsTable.deleteColumn, 0)))
    .where(and(
      eq(onlineAppointmentsTable.id, id),
      eq(onlineAppointmentsTable.patientId, patient.id),
      eq(onlineAppointmentsTable.deleteColumn, 0)
    ));

  if (rows.length === 0) {
    res.status(404).json({ error: "not_found", message: "Online appointment not found." });
    return;
  }

  const { appt, slot: oldSlot } = rows[0];
  if (appt.status !== "reschedule_proposed") {
    res.status(400).json({ error: "invalid_state", message: "Appointment is not awaiting reschedule confirmation." });
    return;
  }

  const rawOptions: any[] = JSON.parse(appt.rescheduleDates ?? "[]");
  if (!rawOptions || rawOptions.length === 0) {
    res.status(400).json({ error: "no_options", message: "No reschedule options available." });
    return;
  }

  let matched: { date: string; time?: string; slotId?: number } | null = null;
  if (typeof optionIndex === "number" && rawOptions[optionIndex]) {
    matched = rawOptions[optionIndex];
  } else if (slotId) {
    matched = rawOptions.find((d: any) => d.slotId === slotId) || null;
  }
  if (!matched && chosenDate) {
    matched = rawOptions.find((d: any) => {
      const dStr = typeof d === "string" ? d : d?.date;
      const tStr = typeof d === "object" ? d?.time : "";
      if (chosenTime && tStr) {
        return dStr === chosenDate && tStr.toLowerCase().replace(/[\s–-]+/g, "") === chosenTime.toLowerCase().replace(/[\s–-]+/g, "");
      }
      return dStr === chosenDate;
    }) || null;
  }

  if (!matched) {
    res.status(400).json({ error: "invalid_option", message: "Selected reschedule option is invalid." });
    return;
  }

  // Find target slot in onlineSlotsTable
  let targetSlotId = matched.slotId;
  if (!targetSlotId) {
    const dateSlots = await db
      .select()
      .from(onlineSlotsTable)
      .where(and(eq(onlineSlotsTable.date, matched.date), eq(onlineSlotsTable.deleteColumn, 0)));
    const s = dateSlots.find((s) => {
      const timeFormatted = `${s.startTime} – ${s.endTime}`;
      return timeFormatted.toLowerCase().replace(/[\s–-]+/g, "") === (matched?.time || "").toLowerCase().replace(/[\s–-]+/g, "");
    });
    if (s) targetSlotId = s.id;
  }

  if (!targetSlotId) {
    res.status(400).json({ error: "slot_not_found", message: "Selected slot could not be found." });
    return;
  }

  // CRITICAL RE-VALIDATION: Check slot is still available (isBooked: false)
  const [targetSlot] = await db
    .select()
    .from(onlineSlotsTable)
    .where(and(eq(onlineSlotsTable.id, targetSlotId), eq(onlineSlotsTable.deleteColumn, 0)));

  if (!targetSlot || targetSlot.isBooked) {
    res.status(409).json({
      error: "slot_taken",
      message: "This time slot is no longer available. Please select another available option.",
    });
    return;
  }

  // Check slot is not passed
  const now = new Date();
  const todayStr = now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = parseInt(parts.find(p => p.type === "hour")?.value || "0", 10);
  const minute = parseInt(parts.find(p => p.type === "minute")?.value || "0", 10);
  const currentMinutes = hour * 60 + minute;
  const [slotH, slotM] = targetSlot.startTime.split(":").map(Number);
  const slotMinutes = (slotH || 0) * 60 + (slotM || 0);

  if (targetSlot.date < todayStr || (targetSlot.date === todayStr && slotMinutes <= currentMinutes)) {
    res.status(400).json({
      error: "slot_expired",
      message: "This time slot is no longer available. Please select another available option.",
    });
    return;
  }

  // Update in transaction: claim target slot, release old slot, update appointment
  const updatedAppt = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(onlineSlotsTable)
      .set({ isBooked: true })
      .where(and(eq(onlineSlotsTable.id, targetSlot.id), eq(onlineSlotsTable.isBooked, false), eq(onlineSlotsTable.deleteColumn, 0)))
      .returning();
    if (!claimed) return null;

    if (oldSlot.id !== targetSlot.id) {
      await tx
        .update(onlineSlotsTable)
        .set({ isBooked: false })
        .where(eq(onlineSlotsTable.id, oldSlot.id));
    }

    const [up] = await tx
      .update(onlineAppointmentsTable)
      .set({
        slotId: targetSlot.id,
        status: "confirmed",
        rescheduleChosen: targetSlot.date,
        rescheduleDates: null,
      })
      .where(eq(onlineAppointmentsTable.id, id))
      .returning();

    return up;
  });

  if (!updatedAppt) {
    res.status(409).json({
      error: "slot_taken",
      message: "This time slot is no longer available. Please select another available option.",
    });
    return;
  }

  // Send ONE confirmation email to patient
  if (patient.email && patient.email.includes("@")) {
    try {
      const rescheduleTimings = await resolvePatientOnlineTimings(targetSlot, updatedAppt.schedulingType);
      await sendOnlineRescheduleConfirmedEmail({
        to: patient.email,
        patientName: patient.name,
        slotDate: targetSlot.date,
        startTime: rescheduleTimings.startTime,
        endTime: rescheduleTimings.endTime,
      });
    } catch (emailErr) {
      console.error("[email] Failed to send reschedule confirmation email:", emailErr);
    }
  }

  broadcastAppointmentUpdated({
    id,
    joinEnabled: false,
    status: "confirmed",
    patientName: patient.name,
  });

  notifyPatientAppointmentUpdated(patient.id);

  res.json({
    ...updatedAppt,
    slot: targetSlot,
    patient,
  });
}

// ── Choose Reschedule Date ────────────────────────────────────
router.patch("/appointments/:id/choose-reschedule", requirePatient, async (req, res) => {
  const patient = (req as any).patient;
  const id = parseInt(req.params.id);
  const { chosenDate, chosenTime, optionIndex, slotId, type } = req.body;

  if (type === "online") {
    return handleOnlineRescheduleChoice(req, res, patient, id, { chosenDate, chosenTime, optionIndex, slotId });
  }

  const patientConditions = [
    eq(appointmentsTable.patientId, patient.id),
  ];
  if (patient.email) {
    patientConditions.push(sql`lower(${appointmentsTable.patientEmail}) = ${patient.email.toLowerCase().trim()}`);
  }
  if (patient.phone) {
    patientConditions.push(eq(appointmentsTable.patientPhone, patient.phone));
  }

  const [appt] = await db.select().from(appointmentsTable).where(
    and(
      eq(appointmentsTable.id, id),
      eq(appointmentsTable.deleteColumn, 0),
      or(...patientConditions)
    )
  );
  if (!appt) {
    // Check if it is an online appointment
    return handleOnlineRescheduleChoice(req, res, patient, id, { chosenDate, chosenTime, optionIndex, slotId });
  }
  if (appt.status !== "reschedule_proposed") {
    res.status(400).json({ error: "invalid_state", message: "Appointment is not awaiting reschedule confirmation." });
    return;
  }
  const rawDates: any[] = JSON.parse(appt.rescheduleDates ?? "[]");
  if (!rawDates || rawDates.length === 0) {
    res.status(400).json({ error: "no_options", message: "No reschedule options available." });
    return;
  }

  let matched: { date: string; time?: string } | null = null;
  if (typeof optionIndex === "number" && rawDates[optionIndex]) {
    const opt = rawDates[optionIndex];
    matched = typeof opt === "string" ? { date: opt } : opt;
  } else if (chosenDate) {
    matched = rawDates.find((d: any) => {
      const dStr = typeof d === "string" ? d : d?.date;
      const tStr = typeof d === "object" ? d?.time : "";
      if (chosenTime && tStr) {
        return dStr === chosenDate && tStr === chosenTime;
      }
      return dStr === chosenDate;
    }) || null;
    if (!matched && rawDates.includes(chosenDate)) {
      matched = { date: chosenDate };
    }
  }

  if (!matched) {
    res.status(400).json({ error: "invalid_date", message: "Selected reschedule option is invalid." });
    return;
  }

  const newDate = (matched.date || chosenDate).slice(0, 10);
  const newTimeSlot = (matched.time ? String(matched.time).trim().slice(0, 20) : (chosenTime ? String(chosenTime).trim().slice(0, 20) : appt.timeSlot));

  const [updated] = await db.update(appointmentsTable)
    .set({
      patientId: patient.id,
      date: newDate,
      timeSlot: newTimeSlot,
      rescheduleChosen: newDate,
      status: "pending",
      rescheduleDates: null,
      arrivedAt: null,
      queueEnteredAt: null,
      queuePosition: null,
      sentToDoctorAt: null,
    })
    .where(eq(appointmentsTable.id, id))
    .returning();

  notifyPatientAppointmentUpdated(patient.id);
  res.json({ ...updated, createdAt: updated.createdAt?.toISOString() ?? null });
});

// ── GET /api/patient/documents — list saved documents ─────────
router.get("/documents", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const docs = await db
    .select()
    .from(patientDocumentsTable)
    .where(and(
      eq(patientDocumentsTable.patientId, patient.id),
      eq(patientDocumentsTable.deleteColumn, 0)
    ))
    .orderBy(desc(patientDocumentsTable.createdAt));
  res.json(docs.map(d => ({
    id: d.id,
    name: d.name,
    objectPath: d.objectPath,
    contentType: d.contentType,
    size: d.size,
    createdAt: d.createdAt?.toISOString() ?? null,
  })));
});

// ── POST /api/patient/documents — save a document reference ───
router.post("/documents", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const { name, objectPath, contentType, size } = req.body;
  if (!name || !objectPath || !contentType || typeof size !== "number") {
    res.status(400).json({ error: "missing_fields" }); return;
  }
  const [existing] = await db
    .select()
    .from(patientDocumentsTable)
    .where(and(eq(patientDocumentsTable.patientId, patient.id), eq(patientDocumentsTable.objectPath, objectPath)));
  if (existing) {
    if (existing.deleteColumn === 1) {
      const [reactivated] = await db.update(patientDocumentsTable)
        .set({ deleteColumn: 0, name, contentType, size })
        .where(eq(patientDocumentsTable.id, existing.id))
        .returning();
      res.json({ id: reactivated.id, name: reactivated.name, objectPath: reactivated.objectPath, contentType: reactivated.contentType, size: reactivated.size, createdAt: reactivated.createdAt?.toISOString() ?? null });
      return;
    }
    res.json({ id: existing.id, name: existing.name, objectPath: existing.objectPath, contentType: existing.contentType, size: existing.size, createdAt: existing.createdAt?.toISOString() ?? null });
    return;
  }
  const [doc] = await db.insert(patientDocumentsTable).values({
    patientId: patient.id,
    name,
    objectPath,
    contentType,
    size,
  }).returning();
  res.json({ id: doc.id, name: doc.name, objectPath: doc.objectPath, contentType: doc.contentType, size: doc.size, createdAt: doc.createdAt?.toISOString() ?? null });
});

// ── DELETE /api/patient/documents/:id — delete a saved doc ────
router.delete("/documents/:id", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const id = parseInt(req.params.id);
  const [doc] = await db
    .select()
    .from(patientDocumentsTable)
    .where(and(
      eq(patientDocumentsTable.id, id),
      eq(patientDocumentsTable.patientId, patient.id),
      eq(patientDocumentsTable.deleteColumn, 0)
    ));
  if (!doc) { res.status(404).json({ error: "not_found" }); return; }
  await db.transaction(async (tx) => {
    // Remove this file from every appointment belonging to this patient.
    // Filter in SQL so concurrent attachment updates are not overwritten.
    await tx.update(onlineAppointmentsTable).set({
      documents: sql`coalesce((
        select json_agg(document order by position)
        from json_array_elements(${onlineAppointmentsTable.documents}) with ordinality as attached(document, position)
        where document->>'objectPath' is distinct from ${doc.objectPath}
      ), '[]'::json)`,
    }).where(eq(onlineAppointmentsTable.patientId, patient.id));
    await tx.update(patientDocumentsTable).set({ deleteColumn: 1 }).where(and(
      eq(patientDocumentsTable.patientId, patient.id),
      eq(patientDocumentsTable.objectPath, doc.objectPath),
    ));
  });
  res.json({ ok: true, objectPath: doc.objectPath });
});

// ── GET /api/patient/donations/:id — own donation verification status ──
router.get("/donations/:id", requirePatient, async (req: any, res) => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: "invalid_donation_id" });
    return;
  }
  try {
    const [donation] = await db.select().from(donationsTable).where(and(
      eq(donationsTable.id, id), eq(donationsTable.patientId, req.patient.id), eq(donationsTable.deleteColumn, 0),
    )).limit(1);
    if (!donation) { res.status(404).json({ error: "donation_not_found" }); return; }
    res.set("Cache-Control", "no-store").json(donation);
  } catch {
    res.status(500).json({ error: "donation_status_unavailable" });
  }
});

// ── POST /api/patient/donations — record a donation ───────────
router.post("/donations", requirePatient, async (req: any, res) => {
  const patient = req.patient;
  const { amount, lastSixDigits, appointmentId } = req.body;
  const submissionKey = req.get("Idempotency-Key")?.trim() || null;
  if (submissionKey && !/^[a-zA-Z0-9_-]{16,64}$/.test(submissionKey)) {
    res.status(400).json({ error: "invalid_submission_key", message: "Invalid donation request. Please reopen the donation form." });
    return;
  }
  let message: string | null;
  try {
    message = normalizeDonationMessage(req.body.message);
  } catch {
    res.status(400).json({ error: "invalid_message", message: "Your message must be 1,000 characters or fewer." });
    return;
  }

  const amountCheck = validateDonationAmount(amount);
  if (!amountCheck.valid) {
    res.status(400).json({ error: amountCheck.errorCode, message: amountCheck.message });
    return;
  }
  if (!lastSixDigits || typeof lastSixDigits !== "string" || lastSixDigits.trim().length < 4) {
    res.status(400).json({ error: "last_six_required", message: "Please enter the last 4 to 6 digits of your transaction reference." });
    return;
  }

  const apptId = appointmentId ? parseInt(appointmentId) : null;
  let validAppointmentId: number | null = null;
  if (apptId && !isNaN(apptId) && apptId > 0) {
    try {
      const [existing] = await db
        .select({ id: onlineAppointmentsTable.id })
        .from(onlineAppointmentsTable)
        .where(eq(onlineAppointmentsTable.id, apptId))
        .limit(1);
      if (existing) {
        validAppointmentId = existing.id;
      } else {
        console.warn("[Donations] Related appointment was not found; saving without that reference.");
      }
    } catch (checkErr) {
      console.warn("[Donations] Error validating online appointment id:", checkErr);
    }
  }

  try {
    const submission = {
      amount: amountCheck.normalizedAmount,
      lastSixDigits: lastSixDigits.trim().slice(-6),
      appointmentId: validAppointmentId,
      message,
    };
    const [donation] = await db.insert(donationsTable).values({
      ...submission,
      patientId: patient.id,
      patientCode: patient.patientCode ?? null,
      patientName: patient.name,
      patientEmail: patient.email,
      submissionKey,
      status: "pending",
      thankYouSent: false,
      isSeen: false,
      deleteColumn: 0,
    }).onConflictDoNothing({ target: [donationsTable.patientId, donationsTable.submissionKey] }).returning();

    if (!donation && submissionKey) {
      const [existing] = await db.select().from(donationsTable).where(and(
        eq(donationsTable.patientId, patient.id), eq(donationsTable.submissionKey, submissionKey),
      )).limit(1);
      if (!existing || !matchesDonationSubmission(existing, submission)) {
        res.status(409).json({ error: "submission_conflict", message: "This donation request was already used with different details. Please reopen the donation form." });
        return;
      }
      res.json(existing);
      return;
    }
    if (!donation) throw new Error("Failed to record donation. Please try again.");

    const donationPayload = {
      ...donation,
      createdAt: donation.createdAt instanceof Date ? donation.createdAt.toISOString() : new Date(donation.createdAt).toISOString(),
    };

    // Notify doctor and admin portals in real time
    try {
      broadcastNewDonation(donationPayload);
      notifyAdminNewDonation(donationPayload);
    } catch (sseErr) {
      console.error("[Donation SSE Broadcast Error]", sseErr);
    }

    res.json(donation);
  } catch (err: any) {
    console.error("[Donation Creation Error]", err);
    res.status(500).json({ error: "database_error", message: err?.message || "Failed to record donation. Please try again." });
  }
});

// ── Patient Self-Reschedule (Offline & Online) ────────────────
router.patch("/appointments/:id/self-reschedule", requirePatient, async (req: any, res) => {
  try {
    const patient = req.patient;
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      res.status(400).json({ error: "invalid_id", message: "Invalid appointment ID." });
      return;
    }

    const { type, date, timeSlot, sessionName, slotId } = req.body || {};
    const todayIst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

    if (type === "online") {
      const targetSlotId = Number(slotId);
      if (!Number.isFinite(targetSlotId) || targetSlotId <= 0) {
        res.status(400).json({ error: "invalid_slot", message: "Please select an available online slot." });
        return;
      }

      const result = await db.transaction(async (tx) => {
        const [appt] = await tx
          .select()
          .from(onlineAppointmentsTable)
          .where(
            and(
              eq(onlineAppointmentsTable.id, id),
              eq(onlineAppointmentsTable.patientId, patient.id),
              eq(onlineAppointmentsTable.deleteColumn, 0)
            )
          );

        if (!appt) {
          throw { status: 404, error: "not_found", message: "Online appointment not found." };
        }
        if (["cancelled", "completed", "in_progress"].includes(appt.status)) {
          throw { status: 400, error: "invalid_state", message: "This appointment can no longer be rescheduled." };
        }

        const [targetSlot] = await tx
          .select()
          .from(onlineSlotsTable)
          .where(and(eq(onlineSlotsTable.id, targetSlotId), eq(onlineSlotsTable.deleteColumn, 0)));

        if (!targetSlot) {
          throw { status: 404, error: "slot_not_found", message: "Selected slot was not found." };
        }
        const [targetSession] = await tx
          .select()
          .from(onlineSlotSessionsTable)
          .where(and(eq(onlineSlotSessionsTable.id, targetSlot.sessionId), eq(onlineSlotSessionsTable.deleteColumn, 0)));
        const [siteSettings] = await tx.select().from(siteSettingsTable);
        const activeOnlineMode = siteSettings?.onlineSchedulingType || "TIME_BASED";
        if (targetSession && targetSession.schedulingType !== activeOnlineMode) {
          throw {
            status: 400,
            error: "mode_mismatch",
            message: `Selected slot belongs to ${targetSession.schedulingType} scheduling, which does not match the active ${activeOnlineMode} mode.`,
          };
        }
        if (targetSlot.date < todayIst) {
          throw { status: 400, error: "past_date", message: "Cannot reschedule to a past date." };
        }
        if (targetSlot.isBooked && targetSlot.id !== appt.slotId) {
          throw { status: 409, error: "slot_taken", message: "That slot was just booked. Please select another slot." };
        }

        const [oldSlot] = await tx
          .select()
          .from(onlineSlotsTable)
          .where(eq(onlineSlotsTable.id, appt.slotId));

        if (appt.slotId !== targetSlot.id) {
          await tx.update(onlineSlotsTable).set({ isBooked: false }).where(eq(onlineSlotsTable.id, appt.slotId));
          await tx.update(onlineSlotsTable).set({ isBooked: true }).where(eq(onlineSlotsTable.id, targetSlot.id));
        }

        const [updated] = await tx
          .update(onlineAppointmentsTable)
          .set({
            slotId: targetSlot.id,
            status: "rescheduled",
            rescheduleChosen: targetSlot.date,
            rescheduleDates: null,
          })
          .where(eq(onlineAppointmentsTable.id, id))
          .returning();

        res.locals.auditLogged = true;
        await logAuditEvent(
          {
            action: "PATIENT_ONLINE_APPOINTMENT_RESCHEDULED",
            module: "appointments",
            portal: "Patient Portal",
            actorId: patient.id,
            actorName: patient.name || patient.patientCode || "Patient",
            actorRole: "patient",
            targetType: "online_appointment",
            targetId: id,
            entityLabel: `Online #${id}`,
            status: "success",
            changes: {
              date: { old: oldSlot?.date || null, new: targetSlot.date },
              slot: {
                old: oldSlot ? `${oldSlot.startTime} - ${oldSlot.endTime}` : null,
                new: `${targetSlot.startTime} - ${targetSlot.endTime}`,
              },
            },
            ipAddress: req.ip || null,
          },
          tx
        );

        return { updated, targetSlot };
      });

      broadcastAppointmentUpdated({
        id,
        status: "rescheduled",
        slot: result.targetSlot,
      });
      notifyAdminAppointmentUpdated({ id, type: "online", status: "rescheduled" });
      notifyPatientAppointmentUpdated(patient.id);

      rescheduleAppointmentReminders({
        patientId: patient.id,
        appointmentId: id,
        appointmentType: "online",
        schedulingType: "SLOT_BASED",
        date: result.targetSlot.date,
        startTime: result.targetSlot.startTime,
      }).catch(() => {});

      createPatientNotification({
        patientId: patient.id,
        appointmentId: id,
        appointmentType: "online",
        notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
        title: "Online Appointment Rescheduled",
        message: `Your online consultation has been rescheduled to ${result.targetSlot.date} (${result.targetSlot.startTime} – ${result.targetSlot.endTime}).`,
        relatedEntity: "appointment",
        navTarget: `appointments:${id}`,
        dedupeKey: `self_resched:online:${id}:${result.targetSlot.id}:${Date.now()}`,
      }).catch(() => {});

      if (patient.email) {
        deliverEmailWithTracking({
          patientId: patient.id,
          recipientEmail: patient.email,
          eventType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
          dedupeKey: `email:self_resched:online:${id}:${result.targetSlot.id}:${Date.now()}`,
          sendFn: () =>
            sendAppointmentEventEmail({
              to: patient.email,
              patientName: patient.name || "Patient",
              eventType: "APPOINTMENT_RESCHEDULED",
              consultationType: "online",
              date: result.targetSlot.date,
              timeSlot: `${result.targetSlot.startTime} – ${result.targetSlot.endTime}`,
              statusLabel: "Rescheduled",
            }),
        }).catch(() => {});
      }

      res.json({ success: true, appointment: result.updated, slot: result.targetSlot });
      return;
    }

    // ── Offline Consultation Self-Reschedule ──
    if (!date || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: "invalid_date", message: "Please select a valid date." });
      return;
    }
    if (date < todayIst) {
      res.status(400).json({ error: "past_date", message: "Cannot reschedule to a past date." });
      return;
    }
    if (!timeSlot || typeof timeSlot !== "string" || !timeSlot.trim()) {
      res.status(400).json({ error: "invalid_slot", message: "Please select an available slot or session." });
      return;
    }

    const [blocked] = await db
      .select()
      .from(blockedDatesTable)
      .where(and(eq(blockedDatesTable.date, date), eq(blockedDatesTable.deleteColumn, 0)));
    if (blocked) {
      res.status(400).json({ error: "date_blocked", message: "Selected date is blocked/closed." });
      return;
    }

    const [openMonth] = await db
      .select()
      .from(openMonthsTable)
      .where(and(eq(openMonthsTable.month, date.slice(0, 7)), eq(openMonthsTable.deleteColumn, 0)));
    if (openMonth && !openMonth.isOpen) {
      res.status(400).json({ error: "month_closed", message: "Bookings are closed for the selected month." });
      return;
    }

    const patientConditions = [eq(appointmentsTable.patientId, patient.id)];
    if (patient.phone) patientConditions.push(eq(appointmentsTable.patientPhone, patient.phone));
    if (patient.email) patientConditions.push(sql`lower(${appointmentsTable.patientEmail}) = ${patient.email.toLowerCase()}`);

    const [appt] = await db
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0), or(...patientConditions)));

    if (!appt) {
      res.status(404).json({ error: "not_found", message: "Appointment not found." });
      return;
    }
    if (["cancelled", "completed", "in_progress"].includes(appt.status)) {
      res.status(400).json({ error: "invalid_state", message: "This appointment can no longer be rescheduled." });
      return;
    }

    const resolvedSession: "morning" | "evening" =
      sessionName?.toLowerCase() === "evening" ||
      timeSlot.toLowerCase().includes("evening") ||
      timeSlot.toLowerCase().includes("6 pm") ||
      timeSlot.toLowerCase().includes("18:")
        ? "evening"
        : "morning";

    const updated = await db.transaction(async (tx) => {
      let nextTokenNumber = appt.tokenNumber;
      if (appt.schedulingType === "TOKEN_BASED") {
        const [customTiming] = await tx
          .select()
          .from(customDayTimingsTable)
          .where(and(eq(customDayTimingsTable.date, date), eq(customDayTimingsTable.deleteColumn, 0)));
        const [settings] = await tx.select().from(siteSettingsTable);
        const maxTokens =
          resolvedSession === "morning"
            ? (customTiming?.morningMaxTokens ?? settings?.tokenMorningMaxTokens ?? 30)
            : (customTiming?.eveningMaxTokens ?? settings?.tokenEveningMaxTokens ?? 40);
        await assertSessionCapacity(tx, date, resolvedSession, maxTokens);
        const alloc = await allocateSessionToken(tx, date, resolvedSession, maxTokens);
        nextTokenNumber = alloc.tokenNumber;
      }

      const [row] = await tx
        .update(appointmentsTable)
        .set({
          date,
          timeSlot: timeSlot.trim(),
          sessionName: resolvedSession,
          tokenNumber: nextTokenNumber,
          status: "pending",
          rescheduleChosen: date,
          rescheduleDates: null,
          arrivedAt: null,
          queueEnteredAt: null,
          queuePosition: null,
          sentToDoctorAt: null,
        })
        .where(eq(appointmentsTable.id, id))
        .returning();

      res.locals.auditLogged = true;
      await logAuditEvent(
        {
          action: "PATIENT_OFFLINE_APPOINTMENT_RESCHEDULED",
          module: "appointments",
          portal: "Patient Portal",
          actorId: patient.id,
          actorName: patient.name || patient.patientCode || "Patient",
          actorRole: "patient",
          targetType: "appointment",
          targetId: id,
          entityLabel: `Offline #${id}`,
          status: "success",
          changes: {
            date: { old: appt.date, new: date },
            timeSlot: { old: appt.timeSlot, new: timeSlot.trim() },
          },
          ipAddress: req.ip || null,
        },
        tx
      );
      return row;
    });

    notifyAdminAppointmentUpdated({ id: updated.id, type: "offline", status: updated.status });
    broadcastInHouseQueueUpdated({
      id: updated.id,
      status: updated.status,
      paymentStatus: updated.paymentStatus,
    });
    notifyPatientAppointmentUpdated(patient.id);

    rescheduleAppointmentReminders({
      patientId: patient.id,
      appointmentId: updated.id,
      appointmentType: "offline",
      schedulingType: updated.schedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "SLOT_BASED",
      date: updated.date,
      startTime: updated.timeSlot,
      sessionName: updated.sessionName,
    }).catch(() => {});

    createPatientNotification({
      patientId: patient.id,
      appointmentId: updated.id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
      title: "Offline Appointment Rescheduled",
      message: `Your offline consultation has been rescheduled from ${appt.date} (${appt.timeSlot}) to ${updated.date} (${updated.timeSlot}).`,
      relatedEntity: "appointment",
      navTarget: `appointments:${updated.id}`,
      dedupeKey: `self_resched:offline:${updated.id}:${date}:${Date.now()}`,
    }).catch(() => {});

    if (patient.email) {
      deliverEmailWithTracking({
        patientId: patient.id,
        recipientEmail: patient.email,
        eventType: NOTIFICATION_EVENT_TYPES.APPOINTMENT_RESCHEDULED,
        dedupeKey: `email:self_resched:offline:${updated.id}:${date}:${Date.now()}`,
        sendFn: () =>
          sendAppointmentEventEmail({
            to: patient.email,
            patientName: patient.name || "Patient",
            eventType: "APPOINTMENT_RESCHEDULED",
            consultationType: "offline",
            date: updated.date,
            timeSlot: updated.timeSlot,
            statusLabel: "Rescheduled",
            previousDate: appt.date,
            previousTimeSlot: appt.timeSlot,
          }),
      }).catch(() => {});
    }

    res.json({ success: true, appointment: updated });
  } catch (err: any) {
    if (err?.status) {
      res.status(err.status).json({ error: err.error || "reschedule_failed", message: err.message });
      return;
    }
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to reschedule appointment." });
  }
});

// ── Patient Notifications (In-App + SSE) ──────────────────────
router.get("/notifications", requirePatient, async (req: any, res) => {
  try {
    const limit = Number(req.query.limit) || 30;
    const offset = Number(req.query.offset) || 0;
    const result = await getPatientNotifications(req.patient.id, limit, offset);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to load notifications" });
  }
});

router.get("/notifications/unread-count", requirePatient, async (req: any, res) => {
  try {
    const unreadCount = await getPatientUnreadCount(req.patient.id);
    res.json({ unreadCount });
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to get unread count" });
  }
});

router.get("/notifications/events", requirePatient, (req: any, res) => {
  addPatientNotificationSseClient(req.patient.id, res);
});

router.patch("/notifications/read-all", requirePatient, async (req: any, res) => {
  try {
    const result = await markAllNotificationsAsRead(req.patient.id);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to mark all as read" });
  }
});

router.patch("/notifications/:id/read", requirePatient, async (req: any, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "invalid_id", message: "Invalid notification ID" });
      return;
    }
    const updated = await markNotificationAsRead(req.patient.id, id);
    if (!updated) {
      res.status(404).json({ error: "not_found", message: "Notification not found" });
      return;
    }
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to mark notification as read" });
  }
});

// ── WhatsApp Notification Consent Preferences ─────────────────
router.get("/preferences/whatsapp", requirePatient, async (req: any, res) => {
  res.json({
    whatsappOptIn: req.patient.whatsappOptIn !== false,
    whatsappConsentUpdatedAt: req.patient.whatsappConsentUpdatedAt ?? null,
  });
});

router.patch("/preferences/whatsapp", requirePatient, async (req: any, res) => {
  const optIn = Boolean(req.body?.whatsappOptIn);
  const now = new Date();
  const [updated] = await db
    .update(patientsTable)
    .set({
      whatsappOptIn: optIn,
      whatsappConsentUpdatedAt: now,
    })
    .where(eq(patientsTable.id, req.patient.id))
    .returning();

  res.json({
    whatsappOptIn: updated?.whatsappOptIn !== false,
    whatsappConsentUpdatedAt: updated?.whatsappConsentUpdatedAt ?? now,
  });
});

export default router;
