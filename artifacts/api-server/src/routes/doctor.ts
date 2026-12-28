import { Router } from "express";
import multer from "multer";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import {
  db,
  siteSettingsTable,
  doctorSessionsTable,
  onlineAppointmentsTable,
  onlineSlotsTable,
  patientsTable,
  prescriptionsTable,
  appointmentsTable,
  patientDocumentsTable,
  donationsTable,
} from "@workspace/db";
import { eq, desc, inArray, and, gte, lte, lt } from "drizzle-orm";
import { requireDoctor, verifyDoctorSession } from "../lib/doctor-auth";
import { notifyPatientSessionEnded } from "./patient";
import { roomService, makeRoomName } from "./livekit";
import { notifyGuestsSessionEnded } from "../lib/guestSse";
import { notifyAdminCallEnded, notifyAdminAppointmentUpdated, promoteNextInSessionQueue, allocateSessionToken } from "./appointments";
import { notifyPatientAppointmentUpdated } from "./patient";
import { broadcastAppointmentUpdated, broadcastInHouseQueueUpdated, addAppointmentSseClient } from "../lib/appointmentSse";
import { formatToken } from "../lib/token-utils";
import { createPatientNotification, dispatchPatientEvent, NOTIFICATION_EVENT_TYPES } from "../lib/notification-service";
import { sendDocumentOrPrescriptionEmail } from "../lib/email";
import { addDonationSseClient, broadcastDonationUpdate } from "../lib/donationSse";
import {
  streamPrescriptionDownload,
  invalidateCachedPrescriptionPdf,
  saveDigitalPreviewPrescriptionPdf,
} from "../lib/prescription-service";
import { verifyRecaptcha } from "../lib/recaptcha";
import { ensureSiteSettingsAndInhouseSchema } from "../migrations/ensure_site_settings_and_inhouse_schema";
import { resolvePrescriptionMedicines } from "../lib/prescription-medicine-resolver";
import { registerNewPatientWithNextId } from "../lib/patient-id";
import { logAuditEvent } from "../lib/audit-logger";
import { sendWhatsAppNotification } from "../services/whatsapp/whatsapp.service";
import { parsePhoneNumberWithError } from "libphonenumber-js";

const router = Router();
const COOKIE = "doctor_session";
const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });
const SESSION_DAYS = 7;

// ── POST /api/doctor/login ────────────────────────────────────
router.post("/login", verifyRecaptcha("doctor_login"), async (req, res) => {
  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    const { password } = body || {};
    if (!password) {
      res.status(400).json({ error: "password_required", message: "Password is required." });
      return;
    }

    await ensureSiteSettingsAndInhouseSchema();
    const [settings] = await db.select().from(siteSettingsTable);
    if (!settings?.doctorPasswordHash) {
      res.json({
        ok: false,
        error: "not_configured",
        message: "Doctor portal is not yet configured. Ask the admin to set the doctor password in Settings.",
      });
      return;
    }

    const ok = await bcrypt.compare(password, settings.doctorPasswordHash);
    if (!ok) {
      res.json({ ok: false, error: "invalid_password", message: "Incorrect password." });
      return;
    }

    const token = randomBytes(48).toString("hex");
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    await db.insert(doctorSessionsTable).values({ sessionToken: token, expiresAt });

    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    });
    res.json({ ok: true, success: true });
  } catch (err: any) {
    console.error("[Doctor Login Error]:", err);
    res.status(500).json({
      error: "login_error",
      message: "Unable to sign in right now. Please try again later.",
    });
  }
});

// ── POST /api/doctor/logout ───────────────────────────────────
router.post("/logout", async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (token) {
    await db.delete(doctorSessionsTable).where(eq(doctorSessionsTable.sessionToken, token));
  }
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

// ── GET /api/doctor/me ────────────────────────────────────────
router.get("/me", async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (!token) { res.json(null); return; }
  const valid = await verifyDoctorSession(token);
  if (!valid) { res.clearCookie(COOKIE); res.json(null); return; }
  res.json({ name: "Dr. P. Murali Krishna", role: "doctor" });
});

// ── GET /api/doctor/appointments ─────────────────────────────
router.get("/appointments", requireDoctor, async (_req, res) => {
  const rows = await db
    .select({
      appt: onlineAppointmentsTable,
      slot: onlineSlotsTable,
      patient: patientsTable,
      prescription: prescriptionsTable,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(onlineSlotsTable, and(
      eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id),
      eq(onlineSlotsTable.deleteColumn, 0)
    ))
    .innerJoin(patientsTable, and(
      eq(onlineAppointmentsTable.patientId, patientsTable.id),
      eq(patientsTable.deleteColumn, 0)
    ))
    .leftJoin(prescriptionsTable, and(
      eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id),
      eq(prescriptionsTable.deleteColumn, 0)
    ))
    .where(eq(onlineAppointmentsTable.deleteColumn, 0))
    .orderBy(desc(onlineSlotsTable.date), onlineSlotsTable.startTime);

  const patientIds = Array.from(new Set(rows.map((r) => r.patient.id)));
  const docsByPatient = new Map<number, Array<{ id: number; name: string; objectPath: string; contentType: string; size: number }>>();
  if (patientIds.length > 0) {
    const docs = await db
      .select({
        id: patientDocumentsTable.id,
        patientId: patientDocumentsTable.patientId,
        name: patientDocumentsTable.name,
        objectPath: patientDocumentsTable.objectPath,
        contentType: patientDocumentsTable.contentType,
        size: patientDocumentsTable.size,
      })
      .from(patientDocumentsTable)
      .where(and(eq(patientDocumentsTable.deleteColumn, 0), inArray(patientDocumentsTable.patientId, patientIds)));
    for (const d of docs) {
      let list = docsByPatient.get(d.patientId);
      if (!list) {
        list = [];
        docsByPatient.set(d.patientId, list);
      }
      list.push({ id: d.id, name: d.name, objectPath: d.objectPath, contentType: d.contentType, size: d.size });
    }
  }

  res.json(rows.map((r) => ({
    id: r.appt.id,
    status: r.appt.status,
    reason: r.appt.reason,
    documents: r.appt.documents,
    patientDocs: docsByPatient.get(r.patient.id) ?? [],
    joinEnabled: r.appt.joinEnabled,
    createdAt: r.appt.createdAt.toISOString(),
    slot: {
      id: r.slot.id,
      date: r.slot.date,
      startTime: r.slot.startTime,
      endTime: r.slot.endTime,
    },
    patient: {
      id: r.patient.id,
      patientCode: r.patient.patientCode ?? null,
      name: r.patient.name,
      email: r.patient.email,
      phone: r.patient.phone,
      avatarUrl: r.patient.avatarUrl,
      age: r.patient.age ?? null,
      gender: r.patient.gender ?? null,
    },
    prescription: r.prescription ? {
      id: r.prescription.id,
      photoObjectPath: r.prescription.photoObjectPath ?? null,
      notes: r.prescription.notes ?? null,
      updatedAt: r.prescription.updatedAt.toISOString(),
    } : null,
  })));
});

import { sql } from "drizzle-orm";

async function ensureOfflinePrescriptionSchema() {
  try {
    await db.execute(sql`
      ALTER TABLE public.prescriptions ADD COLUMN IF NOT EXISTS appointment_id INTEGER UNIQUE REFERENCES public.appointments(id) ON DELETE CASCADE;
      ALTER TABLE public.prescriptions ALTER COLUMN online_appointment_id DROP NOT NULL;
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS is_companion BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS parent_appointment_id INTEGER;
      ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS parent_online_appointment_id INTEGER;
    `);
  } catch (err: any) {
    console.error("⚠️ Failed to ensure offline prescription schema:", err.message);
  }
}
ensureOfflinePrescriptionSchema();

export function extractClinicalNotes(notes: string | null | undefined): string | null {
  if (!notes || typeof notes !== "string") return null;
  const trimmed = notes.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed.notes === "string" && parsed.notes.trim()) {
        return parsed.notes.trim();
      }
      return null;
    } catch {
      return null;
    }
  }
  if (trimmed.includes("DOCTOR NOTES:")) {
    const parts = trimmed.split("DOCTOR NOTES:");
    const extracted = parts[parts.length - 1].trim();
    return extracted || null;
  }
  if (trimmed.startsWith("AYURVEDIC MEDICINAL FORMULATIONS:")) {
    return null;
  }
  return trimmed;
}

export function isRealClinicalNotes(notes: string | null | undefined): boolean {
  if (!notes || typeof notes !== "string") return false;
  const trimmed = notes.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("{") && (trimmed.includes('"token"') || trimmed.includes('"amount"') || trimmed.includes('"paymentMode"'))) {
    return false;
  }
  return true;
}

export function isPrescriptionComplete(
  photoObjectPath: string | null | undefined,
  notes: string | null | undefined
): boolean {
  if (photoObjectPath && typeof photoObjectPath === "string" && photoObjectPath.trim().length > 0) {
    return true;
  }
  if (!notes || typeof notes !== "string") {
    return false;
  }
  const trimmed = notes.trim();
  if (!trimmed) return false;

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      // Exclude tokens/payments without actual prescription data
      if (parsed.token || parsed.amount || parsed.paymentMode) {
        const hasExplicitRx = Boolean(
          parsed.digitalPrescription === true ||
          (parsed.diagnosis && typeof parsed.diagnosis === "string" && parsed.diagnosis.trim().length > 0) ||
          (Array.isArray(parsed.formulationRows) && parsed.formulationRows.length > 0) ||
          (typeof parsed.notes === "string" && parsed.notes.trim().length > 0)
        );
        if (!hasExplicitRx) return false;
      }
      if (parsed.digitalPrescription === true) return true;
      if (parsed.diagnosis && typeof parsed.diagnosis === "string" && parsed.diagnosis.trim().length > 0) return true;
      if (Array.isArray(parsed.formulationRows) && parsed.formulationRows.length > 0) return true;
      if (typeof parsed.notes === "string" && parsed.notes.trim().length > 0) return true;
    } catch {
      // not JSON, fallback to text checks
    }
  }

  if (trimmed.includes("DOCTOR NOTES:") || trimmed.includes("AYURVEDIC MEDICINAL FORMULATIONS:") || /^Diagnosis:/i.test(trimmed)) {
    return true;
  }

  if (isRealClinicalNotes(trimmed)) {
    return true;
  }

  return false;
}

// ── GET /api/doctor/all-appointments — Both types ────────────
router.get("/all-appointments", requireDoctor, async (_req, res) => {
  const [onlineRows, offlineRows] = await Promise.all([
    db
      .select({
        appt: onlineAppointmentsTable,
        slot: onlineSlotsTable,
        patient: patientsTable,
        prescription: prescriptionsTable,
      })
      .from(onlineAppointmentsTable)
      .innerJoin(onlineSlotsTable, and(
        eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id),
        eq(onlineSlotsTable.deleteColumn, 0)
      ))
      .innerJoin(patientsTable, and(
        eq(onlineAppointmentsTable.patientId, patientsTable.id),
        eq(patientsTable.deleteColumn, 0)
      ))
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(and(
        eq(onlineAppointmentsTable.deleteColumn, 0),
        inArray(onlineAppointmentsTable.status, ["pending", "confirmed", "completed"])
      ))
      .orderBy(desc(onlineSlotsTable.date), onlineSlotsTable.startTime),
    db
      .select({
        appt: appointmentsTable,
        patient: patientsTable,
        prescription: prescriptionsTable,
      })
      .from(appointmentsTable)
      .leftJoin(patientsTable, and(
        eq(appointmentsTable.patientId, patientsTable.id),
        eq(patientsTable.deleteColumn, 0)
      ))
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.appointmentId, appointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(and(
        eq(appointmentsTable.deleteColumn, 0),
        inArray(appointmentsTable.status, ["pending", "confirmed", "arrived", "in_queue", "in_progress", "completed"])
      ))
      .orderBy(desc(appointmentsTable.date), desc(appointmentsTable.createdAt)),
  ]);

  const patientIdSet = new Set<number>();
  for (const r of onlineRows) patientIdSet.add(r.patient.id);
  for (const r of offlineRows) {
    if (r.patient?.id) patientIdSet.add(r.patient.id);
  }
  const patientIds = Array.from(patientIdSet);
  const docsByPatient = new Map<number, Array<{ id: number; name: string; objectPath: string; contentType: string; size: number }>>();
  if (patientIds.length > 0) {
    const docs = await db
      .select({
        id: patientDocumentsTable.id,
        patientId: patientDocumentsTable.patientId,
        name: patientDocumentsTable.name,
        objectPath: patientDocumentsTable.objectPath,
        contentType: patientDocumentsTable.contentType,
        size: patientDocumentsTable.size,
      })
      .from(patientDocumentsTable)
      .where(and(eq(patientDocumentsTable.deleteColumn, 0), inArray(patientDocumentsTable.patientId, patientIds)));
    for (const d of docs) {
      let list = docsByPatient.get(d.patientId);
      if (!list) {
        list = [];
        docsByPatient.set(d.patientId, list);
      }
      list.push({ id: d.id, name: d.name, objectPath: d.objectPath, contentType: d.contentType, size: d.size });
    }
  }

  const online = onlineRows.map((r) => {
    const photoPath = r.prescription?.photoObjectPath ?? null;
    const rxNotes = r.prescription?.notes ?? null;
    const rxComplete = isPrescriptionComplete(photoPath, rxNotes);
    const rxType = photoPath ? "uploaded" : (rxComplete ? "digital" : null);

    return {
      id: r.appt.id,
      type: "online" as const,
      status: r.appt.status,
      reason: r.appt.reason ?? null,
      documents: r.appt.documents,
      patientDocs: docsByPatient.get(r.patient.id) ?? [],
      joinEnabled: r.appt.joinEnabled,
      nextNotifiedAt: r.appt.nextNotifiedAt?.toISOString() ?? null,
      createdAt: r.appt.createdAt.toISOString(),
      date: r.slot.date,
      timeLabel: `${fmtTime(r.slot.startTime)} – ${fmtTime(r.slot.endTime)}`,
      slotId: r.slot.id,
      patient: {
        id: r.patient.id,
        patientCode: r.patient.patientCode ?? `A${String(r.patient.id).padStart(3, "0")}`,
        name: r.patient.name,
        email: r.patient.email,
        phone: r.patient.phone ?? null,
        age: r.patient.age ?? null,
        gender: r.patient.gender ?? null,
      },
      prescription: r.prescription ? {
        id: r.prescription.id,
        photoObjectPath: photoPath,
        notes: rxNotes ?? extractClinicalNotes(rxNotes),
        updatedAt: r.prescription.updatedAt.toISOString(),
      } : null,
      hasPrescription: rxComplete,
      prescriptionType: rxType,
    };
  });

  const offline = offlineRows
    .filter((r) => ["pending", "confirmed", "arrived", "in_queue", "in_progress", "completed"].includes(r.appt.status))
    .map((r) => {
    const pCode = r.patient?.patientCode || (r.appt.patientId ? `P${String(r.appt.patientId).padStart(3, "0")}` : `P${String(r.appt.id).padStart(3, "0")}`);
    const patId = r.patient?.id;
    const photoPath = r.prescription?.photoObjectPath ?? null;
    const rxNotes = r.prescription?.notes ?? null;
    const clinicalNotes = extractClinicalNotes(rxNotes ?? r.appt.notes);
    const rxComplete = isPrescriptionComplete(photoPath, rxNotes);
    const rxType = photoPath ? "uploaded" : (rxComplete ? "digital" : null);
    let parsedToken: string | null = null;
    if (r.appt.notes && typeof r.appt.notes === "string" && r.appt.notes.startsWith("{")) {
      try {
        const parsed = JSON.parse(r.appt.notes);
        if (parsed.token) parsedToken = formatToken(parsed.token);
      } catch {}
    }
    const displayToken = r.appt.tokenNumber ? formatToken(r.appt.tokenNumber) : parsedToken;

    return {
      id: r.appt.id,
      type: "offline" as const,
      status: r.appt.status,
      paymentStatus: r.appt.paymentStatus,
      paymentThrough: r.appt.paymentThrough ?? null,
      token: displayToken,
      tokenNumber: r.appt.tokenNumber ?? null,
      sessionName: r.appt.sessionName ?? null,
      schedulingType: r.appt.schedulingType ?? "TIME_BASED",
      queuePosition: r.appt.queuePosition ?? null,
      queueEnteredAt: r.appt.queueEnteredAt?.toISOString() ?? null,
      sentToDoctorAt: r.appt.sentToDoctorAt?.toISOString() ?? null,
      completedAt: r.appt.completedAt?.toISOString() ?? null,
      reason: r.appt.reason ?? null,
      documents: [] as any[],
      patientDocs: patId ? (docsByPatient.get(patId) ?? []) : [],
      joinEnabled: false,
      createdAt: r.appt.createdAt?.toISOString() ?? "",
      date: r.appt.date,
      timeLabel: r.appt.timeSlot,
      patient: {
        id: r.patient?.id ?? r.appt.patientId ?? null,
        patientCode: pCode,
        name: r.appt.patientName,
        email: r.appt.patientEmail ?? null,
        phone: r.appt.patientPhone,
        age: r.patient?.age ?? null,
        gender: r.patient?.gender ?? null,
      },
      prescription: r.prescription ? {
        id: r.prescription.id,
        photoObjectPath: photoPath,
        notes: r.prescription.notes ?? clinicalNotes,
        updatedAt: r.prescription.updatedAt.toISOString(),
      } : null,
      notes: r.prescription?.notes ?? clinicalNotes ?? null,
      hasPrescription: rxComplete,
      prescriptionType: rxType,
      isCompanion: Boolean(r.appt.isCompanion),
      parentAppointmentId: r.appt.parentAppointmentId ?? null,
      parentOnlineAppointmentId: r.appt.parentOnlineAppointmentId ?? null,
    };
  });

  const rxNeeded = [
    ...online.filter(a => a.status === "completed" && !a.joinEnabled && !a.hasPrescription),
    ...offline.filter(a => a.status === "completed" && !a.hasPrescription),
  ].sort((a, b) => b.date.localeCompare(a.date));

  res.json({ online, offline, rxNeeded });
});

// ── GET /api/doctor/rx-needed — Dedicated pending prescriptions query ──────
router.get("/rx-needed", requireDoctor, async (_req, res) => {
  const [onlineRows, offlineRows] = await Promise.all([
    db
      .select({
        appt: onlineAppointmentsTable,
        slot: onlineSlotsTable,
        patient: patientsTable,
        prescription: prescriptionsTable,
      })
      .from(onlineAppointmentsTable)
      .innerJoin(onlineSlotsTable, and(
        eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id),
        eq(onlineSlotsTable.deleteColumn, 0)
      ))
      .innerJoin(patientsTable, and(
        eq(onlineAppointmentsTable.patientId, patientsTable.id),
        eq(patientsTable.deleteColumn, 0)
      ))
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(and(
        eq(onlineAppointmentsTable.deleteColumn, 0),
        eq(onlineAppointmentsTable.status, "completed")
      ))
      .orderBy(desc(onlineSlotsTable.date), onlineSlotsTable.startTime),
    db
      .select({
        appt: appointmentsTable,
        patient: patientsTable,
        prescription: prescriptionsTable,
      })
      .from(appointmentsTable)
      .leftJoin(patientsTable, and(
        eq(appointmentsTable.patientId, patientsTable.id),
        eq(patientsTable.deleteColumn, 0)
      ))
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.appointmentId, appointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(and(
        eq(appointmentsTable.deleteColumn, 0),
        eq(appointmentsTable.status, "completed")
      ))
      .orderBy(desc(appointmentsTable.date), desc(appointmentsTable.createdAt)),
  ]);

  const online = onlineRows
    .filter(r => !isPrescriptionComplete(r.prescription?.photoObjectPath, r.prescription?.notes))
    .map(r => ({
      id: r.appt.id,
      type: "online" as const,
      status: r.appt.status,
      date: r.slot.date,
      timeLabel: `${fmtTime(r.slot.startTime)} – ${fmtTime(r.slot.endTime)}`,
      patient: {
        id: r.patient.id,
        patientCode: r.patient.patientCode ?? `A${String(r.patient.id).padStart(3, "0")}`,
        name: r.patient.name,
        email: r.patient.email,
        phone: r.patient.phone ?? null,
      },
      hasPrescription: false,
    }));

  const offline = offlineRows
    .filter(r => !isPrescriptionComplete(r.prescription?.photoObjectPath, r.prescription?.notes))
    .map(r => {
      const pCode = r.patient?.patientCode || (r.appt.patientId ? `P${String(r.appt.patientId).padStart(3, "0")}` : `P${String(r.appt.id).padStart(3, "0")}`);
      return {
        id: r.appt.id,
        type: "offline" as const,
        status: r.appt.status,
        date: r.appt.date,
        timeLabel: r.appt.timeSlot,
        patient: {
          id: r.patient?.id ?? r.appt.patientId ?? null,
          patientCode: pCode,
          name: r.appt.patientName,
          email: r.appt.patientEmail ?? null,
          phone: r.appt.patientPhone,
        },
        hasPrescription: false,
      };
    });

  const rxNeeded = [...online, ...offline].sort((a, b) => b.date.localeCompare(a.date));
  res.json({ rxNeeded, count: rxNeeded.length });
});

// ── DELETE prescription endpoints ────────────────────────────
router.delete("/offline-appointments/:id/prescription", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  await db.update(prescriptionsTable)
    .set({ deleteColumn: 1, updatedAt: new Date() })
    .where(and(eq(prescriptionsTable.appointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));

  res.json({ ok: true });
});

router.delete("/online-appointments/:id/prescription", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  await db.update(prescriptionsTable)
    .set({ deleteColumn: 1, updatedAt: new Date() })
    .where(and(eq(prescriptionsTable.onlineAppointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));

  res.json({ ok: true });
});

// ── POST /api/doctor/companion-consultation ──────────────────
router.post("/companion-consultation", requireDoctor, async (req, res) => {
  const { primaryType, primaryAppointmentId, name, phone, age, gender, symptoms } = req.body || {};
  const apptIdNum = Number(primaryAppointmentId);
  if (!["online", "offline"].includes(primaryType) || !Number.isInteger(apptIdNum) || apptIdNum <= 0) {
    res.status(400).json({ error: "invalid_primary", message: "Valid primary consultation reference is required." });
    return;
  }
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (cleanName.length < 2) {
    res.status(400).json({ error: "invalid_name", message: "Patient name must be at least 2 characters." });
    return;
  }
  // Accept E.164 international format (sent from frontend) or fall back to 10-digit India normalization
  const rawPhone = typeof phone === "string" ? phone.trim() : "";
  const allDigits = rawPhone.replace(/\D/g, "");
  let normalizedPhone: string;
  if (rawPhone.startsWith("+") && allDigits.length >= 7 && allDigits.length <= 15) {
    // Already a valid international number sent from the frontend
    normalizedPhone = `+${allDigits}`;
  } else if (allDigits.length === 10) {
    // Fallback: treat bare 10-digit number as India
    normalizedPhone = `+91${allDigits}`;
  } else {
    res.status(400).json({ error: "invalid_phone", message: "A valid international mobile number is required." });
    return;
  }
  // Validate using libphonenumber-js — catches invalid prefixes (e.g. 0XXXXXXXXX for India),
  // all-zero numbers, dummy numbers, and structurally invalid numbers for every country.
  try {
    const parsed = parsePhoneNumberWithError(normalizedPhone);
    if (!parsed.isPossible() || !parsed.isValid()) {
      res.status(400).json({ error: "invalid_phone", message: "Invalid mobile number. Please enter a valid number for the selected country." });
      return;
    }
  } catch {
    res.status(400).json({ error: "invalid_phone", message: "Invalid mobile number. Please enter a valid number for the selected country." });
    return;
  }
  // India-specific mobile range: TRAI allocates 6–9 as mobile prefixes.
  // libphonenumber-js marks 1–5 prefix numbers as valid (they are valid landlines),
  // so we apply this additional guard here for Indian numbers only.
  if (normalizedPhone.startsWith("+91")) {
    const nationalDigits = allDigits.slice(2); // remove "91"
    if (!/^[6-9]/.test(nationalDigits)) {
      res.status(400).json({ error: "invalid_phone", message: "Indian mobile numbers must start with 6, 7, 8 or 9." });
      return;
    }
  }
  // Derive the last-10 digits for duplicate-check queries (keeps backward compat with existing DB data)
  const phoneDigits = allDigits.slice(-10);
  const parsedAge = age !== undefined && age !== null && String(age).trim() !== "" ? Number(age) : null;
  if (parsedAge !== null && (!Number.isInteger(parsedAge) || parsedAge <= 0 || parsedAge > 150)) {
    res.status(400).json({ error: "invalid_age", message: "Age must be a whole number between 1 and 150." });
    return;
  }
  const cleanGender = typeof gender === "string" && gender.trim() ? gender.trim() : null;
  if (!cleanGender) {
    res.status(400).json({ error: "invalid_gender", message: "Gender is required." });
    return;
  }
  const cleanSymptoms = typeof symptoms === "string" && symptoms.trim() ? symptoms.trim() : null;

  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`companion_reg_${primaryType}_${apptIdNum}`}))`);

      let primaryDate = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      let sessionName: "morning" | "evening" = "morning";
      let timeSlot = "10:00 AM – 01:30 PM";

      if (primaryType === "offline") {
        const [primary] = await tx
          .select()
          .from(appointmentsTable)
          .where(and(eq(appointmentsTable.id, apptIdNum), eq(appointmentsTable.deleteColumn, 0)));
        if (!primary || primary.status === "cancelled") {
          return { errorStatus: 404 as const, error: "not_found", message: "Primary offline consultation not found." };
        }
        primaryDate = primary.date || primaryDate;
        const tsLower = (primary.timeSlot || "").toLowerCase();
        sessionName = primary.sessionName === "evening" || tsLower.includes("6 pm") || tsLower.includes("evening") ? "evening" : "morning";
        timeSlot = primary.timeSlot || (sessionName === "evening" ? "06:00 PM – 10:00 PM" : "10:00 AM – 01:30 PM");
      } else {
        const [primaryOnline] = await tx
          .select({ appt: onlineAppointmentsTable, slot: onlineSlotsTable })
          .from(onlineAppointmentsTable)
          .innerJoin(onlineSlotsTable, eq(onlineAppointmentsTable.slotId, onlineSlotsTable.id))
          .where(and(eq(onlineAppointmentsTable.id, apptIdNum), eq(onlineAppointmentsTable.deleteColumn, 0)));
        if (!primaryOnline || primaryOnline.appt.status === "cancelled") {
          return { errorStatus: 404 as const, error: "not_found", message: "Primary online consultation not found." };
        }
        primaryDate = primaryOnline.slot.date || primaryDate;
        const hour = parseInt((primaryOnline.slot.startTime || "10:00").split(":")[0], 10);
        sessionName = hour >= 16 ? "evening" : "morning";
        timeSlot = sessionName === "evening" ? "06:00 PM – 10:00 PM" : "10:00 AM – 01:30 PM";
      }

      // Prevent duplicate companion registration for the same primary appointment + person
      const existingCompanions = await tx
        .select()
        .from(appointmentsTable)
        .where(
          and(
            eq(appointmentsTable.deleteColumn, 0),
            eq(appointmentsTable.isCompanion, true),
            primaryType === "offline"
              ? eq(appointmentsTable.parentAppointmentId, apptIdNum)
              : eq(appointmentsTable.parentOnlineAppointmentId, apptIdNum)
          )
        );
      const duplicate = existingCompanions.find(
        (c) =>
          c.status !== "cancelled" &&
          c.patientName.trim().toLowerCase() === cleanName.toLowerCase() &&
          c.patientPhone.replace(/\D/g, "").slice(-10) === phoneDigits
      );
      if (duplicate) {
        return {
          errorStatus: 409 as const,
          error: "duplicate_companion",
          message: "This patient is already registered for this consultation.",
        };
      }

      // Reuse an existing patient only if BOTH 10-digit phone and name match; otherwise create a separate patient record
      const matchingPhones = await tx
        .select()
        .from(patientsTable)
        .where(
          and(
            eq(patientsTable.deleteColumn, 0),
            sql`right(regexp_replace(${patientsTable.phone}, '\\D', '', 'g'), 10) = ${phoneDigits}`
          )
        );
      let companionPatient = matchingPhones.find((p) => p.name.trim().toLowerCase() === cleanName.toLowerCase());
      if (!companionPatient) {
        companionPatient = await registerNewPatientWithNextId({
          name: cleanName,
          phone: normalizedPhone,
          age: parsedAge,
          gender: cleanGender,
          emailVerified: false,
        });
      }

      const allocated = await allocateSessionToken(tx, primaryDate, sessionName, 999);
      const notesPayload = {
        token: allocated.tokenStr,
        tokenNumber: allocated.tokenNumber,
        amount: 200,
        companionOf: { type: primaryType, id: apptIdNum },
      };

      const [created] = await tx
        .insert(appointmentsTable)
        .values({
          patientId: companionPatient.id,
          patientName: companionPatient.name,
          patientPhone: companionPatient.phone || normalizedPhone,
          date: primaryDate,
          timeSlot,
          reason: cleanSymptoms,
          status: "in_progress",
          paymentStatus: "unpaid",
          paymentAmount: 200,
          schedulingType: "TOKEN_BASED",
          sessionName,
          tokenNumber: allocated.tokenNumber,
          tokenStatus: "called",
          arrivedAt: new Date(),
          sentToDoctorAt: new Date(),
          isCompanion: true,
          parentAppointmentId: primaryType === "offline" ? apptIdNum : null,
          parentOnlineAppointmentId: primaryType === "online" ? apptIdNum : null,
          notes: JSON.stringify(notesPayload),
        })
        .returning();

      return { created, patient: companionPatient, tokenStr: allocated.tokenStr };
    });

    if ("errorStatus" in result && result.errorStatus) {
      res.status(result.errorStatus).json({ error: result.error, message: result.message });
      return;
    }

    await logAuditEvent({
      action: "COMPANION_CONSULTATION_CREATED",
      targetType: "appointment",
      targetId: result.created.id,
      status: "success",
      details: {
        primaryType,
        primaryAppointmentId: apptIdNum,
        companionPatientId: result.patient.id,
        companionPatientCode: result.patient.patientCode,
        tokenNumber: result.created.tokenNumber,
        paymentStatus: result.created.paymentStatus,
      },
      ipAddress: req.ip || null,
    });

    broadcastInHouseQueueUpdated({
      id: result.created.id,
      status: result.created.status,
      paymentStatus: result.created.paymentStatus,
    });
    notifyAdminAppointmentUpdated({
      id: result.created.id,
      status: result.created.status,
      paymentStatus: result.created.paymentStatus,
    });

    res.status(201).json({
      id: result.created.id,
      type: "offline" as const,
      status: result.created.status,
      paymentStatus: result.created.paymentStatus,
      paymentThrough: null,
      token: result.tokenStr,
      tokenNumber: result.created.tokenNumber,
      sessionName: result.created.sessionName,
      schedulingType: result.created.schedulingType,
      reason: result.created.reason,
      documents: [],
      patientDocs: [],
      joinEnabled: false,
      createdAt: result.created.createdAt?.toISOString() ?? new Date().toISOString(),
      date: result.created.date,
      timeLabel: result.created.timeSlot,
      isCompanion: true,
      parentAppointmentId: result.created.parentAppointmentId,
      parentOnlineAppointmentId: result.created.parentOnlineAppointmentId,
      patient: {
        id: result.patient.id,
        patientCode: result.patient.patientCode ?? `P${String(result.patient.id).padStart(3, "0")}`,
        name: result.patient.name,
        email: result.patient.email ?? null,
        phone: result.patient.phone ?? normalizedPhone,
        age: result.patient.age ?? null,
        gender: result.patient.gender ?? null,
      },
      prescription: null,
      notes: null,
      hasPrescription: false,
      prescriptionType: null,
    });
  } catch (err: any) {
    console.error("[Doctor Companion Consultation Error]:", err);
    res.status(500).json({ error: "companion_error", message: err?.message || "Failed to add patient." });
  }
});

// ── PATCH /api/doctor/offline-appointments/:id/done ───────────
router.patch("/offline-appointments/:id/done", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "invalid_id", message: "Invalid appointment ID." });
    return;
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.appointments WHERE id = ${id} AND delete_column = 0 FOR UPDATE`);
    const [appt] = await tx
      .select()
      .from(appointmentsTable)
      .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)));

    if (!appt) {
      return { errorStatus: 404 as const, error: "not_found", message: "Appointment not found." };
    }
    if (appt.status === "completed") {
      return { alreadyCompleted: true, updated: appt };
    }
    if (appt.status !== "in_progress") {
      return {
        errorStatus: 400 as const,
        error: "invalid_status",
        message: "Only an In Progress appointment can be marked as Consultation Completed.",
      };
    }

    const [updated] = await tx
      .update(appointmentsTable)
      .set({
        status: "completed",
        tokenStatus: "completed",
        completedAt: new Date(),
      })
      .where(eq(appointmentsTable.id, id))
      .returning();

    const promotedMorning = await promoteNextInSessionQueue(tx, appt.date, "morning");
    const promotedEvening = await promoteNextInSessionQueue(tx, appt.date, "evening");
    const promoted = [...promotedMorning, ...promotedEvening];

    return { alreadyCompleted: false, updated, promoted };
  });

  if ("errorStatus" in result && result.errorStatus) {
    res.status(result.errorStatus).json({ error: result.error, message: result.message });
    return;
  }

  const updatedAppt = result.updated;
  if (!updatedAppt) {
    res.status(404).json({ error: "not_found" });
    return;
  }

  if (!result.alreadyCompleted) {
    broadcastAppointmentUpdated({ id: updatedAppt.id, status: "completed", tokenStatus: "completed" });
    broadcastInHouseQueueUpdated({ id: updatedAppt.id, status: "completed" });
    notifyAdminAppointmentUpdated({ id: updatedAppt.id, status: "completed" });
    if (updatedAppt.patientId || updatedAppt.patientPhone) {
      sendWhatsAppNotification({
        event: "CONSULTATION_COMPLETED",
        patientId: updatedAppt.patientId,
        recipientPhone: updatedAppt.patientPhone,
        appointmentId: updatedAppt.id,
        appointmentType: "offline",
        dedupeKey: `wa:appt_completed:offline:${updatedAppt.id}`,
        data: { patientName: updatedAppt.patientName },
      }).catch(() => {});
    }
    for (const p of result.promoted || []) {
      if (p.patientId) notifyPatientAppointmentUpdated(p.patientId);
      broadcastInHouseQueueUpdated({ id: p.id, status: p.status });
      notifyAdminAppointmentUpdated({ id: p.id, status: p.status });
    }
  }

  res.json({
    ...updatedAppt,
    createdAt: updatedAppt.createdAt?.toISOString(),
    completedAt: updatedAppt.completedAt?.toISOString() ?? null,
  });
});

// ── PUT /api/doctor/offline-appointments/:id/prescription ────
router.put("/offline-appointments/:id/prescription", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  let { photoObjectPath, notes } = req.body;
  if (typeof notes === "string") {
    notes = await resolvePrescriptionMedicines(notes);
  }

  const [existing] = await db
    .select()
    .from(prescriptionsTable)
    .where(and(eq(prescriptionsTable.appointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));

  let rx;
  if (existing) {
    [rx] = await db
      .update(prescriptionsTable)
      .set({
        ...(photoObjectPath !== undefined ? { photoObjectPath } : {}),
        ...(notes !== undefined ? { notes } : {}),
        updatedAt: new Date(),
      })
      .where(eq(prescriptionsTable.appointmentId, id))
      .returning();
  } else {
    [rx] = await db
      .insert(prescriptionsTable)
      .values({
        appointmentId: id,
        photoObjectPath: photoObjectPath ?? null,
        notes: notes ?? null,
      })
      .returning();
  }

  invalidateCachedPrescriptionPdf({ rxId: rx.id, type: "offline", appointmentId: id });
  if (rx) {
    const [apptRow] = await db.select().from(appointmentsTable).where(eq(appointmentsTable.id, id)).limit(1);
    if (apptRow?.patientId || apptRow?.patientPhone) {
      sendWhatsAppNotification({
        event: "PRESCRIPTION_AVAILABLE",
        patientId: apptRow.patientId,
        recipientPhone: apptRow.patientPhone,
        appointmentId: id,
        appointmentType: "offline",
        dedupeKey: `wa:rx_available:offline:${id}:${rx.id}:${rx.updatedAt.getTime()}`,
        data: { patientName: apptRow.patientName },
      }).catch(() => {});
    }
  }

  res.json({
    id: rx.id,
    photoObjectPath: rx.photoObjectPath ?? null,
    notes: rx.notes ?? null,
    updatedAt: rx.updatedAt.toISOString(),
  });
});

// ── PATCH /api/doctor/offline-appointments/:id/notes ──────────
router.patch("/offline-appointments/:id/notes", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  let { notes } = req.body;
  if (typeof notes !== "string") { res.status(400).json({ error: "notes must be a string" }); return; }

  notes = await resolvePrescriptionMedicines(notes);

  const [updated] = await db
    .update(appointmentsTable)
    .set({ notes })
    .where(and(eq(appointmentsTable.id, id), eq(appointmentsTable.deleteColumn, 0)))
    .returning();

  if (!updated) { res.status(404).json({ error: "not_found" }); return; }

  // Also update or insert in prescriptionsTable if present
  const [existingRx] = await db.select().from(prescriptionsTable).where(and(eq(prescriptionsTable.appointmentId, id), eq(prescriptionsTable.deleteColumn, 0)));
  let savedRx;
  if (existingRx) {
    [savedRx] = await db.update(prescriptionsTable).set({ notes, updatedAt: new Date() }).where(eq(prescriptionsTable.id, existingRx.id)).returning();
  } else {
    [savedRx] = await db.insert(prescriptionsTable).values({ appointmentId: id, photoObjectPath: null, notes }).returning();
  }

  invalidateCachedPrescriptionPdf({ rxId: savedRx?.id, type: "offline", appointmentId: id });
  if (updated.patientId || updated.patientEmail) {
    dispatchPatientEvent({
      patientId: updated.patientId,
      recipientEmail: updated.patientEmail,
      appointmentId: id,
      appointmentType: "offline",
      notificationType: NOTIFICATION_EVENT_TYPES.PRESCRIPTION_UPLOADED,
      title: "New Prescription Available",
      message: `Your prescription for your consultation on ${updated.date} is now available in your portal.`,
      relatedEntity: "prescription",
      navTarget: "prescriptions",
      dedupeKey: `rx_available:offline:${id}:${savedRx?.id ?? "0"}`,
      sendEmail: (email) =>
        sendDocumentOrPrescriptionEmail({
          to: email,
          patientName: updated.patientName,
          eventType: "PRESCRIPTION_UPLOADED",
          date: updated.date,
          consultationType: "offline",
        }),
    }).catch(() => {});
  }

  res.json({
    ok: true,
    id: savedRx?.id ?? null,
    notes: updated.notes,
    updatedAt: savedRx?.updatedAt?.toISOString() ?? new Date().toISOString(),
  });
});

// ── POST /api/doctor/online-appointments/:id/complete ─────────
// Called by doctor portal when video call ends — marks appointment completed
router.post("/online-appointments/:id/complete", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }

  const [appt] = await db
    .select({ appt: onlineAppointmentsTable })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, id), eq(onlineAppointmentsTable.deleteColumn, 0)))
    .then(r => r.map(x => x.appt));

  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  const [settings] = await db.select().from(siteSettingsTable);

  await db
    .update(onlineAppointmentsTable)
    .set({ joinEnabled: false, status: "completed" })
    .where(eq(onlineAppointmentsTable.id, id));

  const roomName = appt.livekitRoomName || makeRoomName(id);
  roomService.deleteRoom(roomName).catch(() => {});

  notifyPatientSessionEnded(appt.patientId, id, settings?.phonepeQrObjectPath ?? null);
  notifyGuestsSessionEnded(id);
  notifyAdminCallEnded(id);
  broadcastAppointmentUpdated({ id, joinEnabled: false, status: "completed" });

  res.json({ ok: true });
});

// ── GET /api/doctor/patients — All registered patients with docs + appt history ──
router.get("/patients", requireDoctor, async (_req, res) => {
  const [patients, docs, onlineRows, offlineRows] = await Promise.all([
    db.select().from(patientsTable).where(eq(patientsTable.deleteColumn, 0)).orderBy(patientsTable.name),
    db.select().from(patientDocumentsTable).where(eq(patientDocumentsTable.deleteColumn, 0)),
    db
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
      .where(eq(onlineAppointmentsTable.deleteColumn, 0))
      .orderBy(desc(onlineSlotsTable.date), onlineSlotsTable.startTime),
    db
      .select({
        appt: appointmentsTable,
        prescription: prescriptionsTable,
      })
      .from(appointmentsTable)
      .leftJoin(prescriptionsTable, and(
        eq(prescriptionsTable.appointmentId, appointmentsTable.id),
        eq(prescriptionsTable.deleteColumn, 0)
      ))
      .where(eq(appointmentsTable.deleteColumn, 0))
      .orderBy(desc(appointmentsTable.date)),
  ]);

  res.json(patients.map(p => {
    const onlineAppts = onlineRows
      .filter(r => r.appt.patientId === p.id)
      .map(r => {
        const rawNotes = r.prescription?.notes ?? null;
        const clinicalNotes = extractClinicalNotes(rawNotes);
        const hasNotes = !!(rawNotes || clinicalNotes);
        const hasPhoto = !!r.prescription?.photoObjectPath;
        const reasonText = extractClinicalNotes(r.appt.reason);
        return {
          id: r.appt.id,
          type: "online" as const,
          status: r.appt.status,
          date: r.slot.date,
          timeLabel: `${fmtTime(r.slot.startTime)} – ${fmtTime(r.slot.endTime)}`,
          reason: reasonText,
          joinEnabled: r.appt.joinEnabled,
          documents: (r.appt.documents as any[]) || [],
          prescription: (hasPhoto || hasNotes) ? {
            id: r.prescription?.id ?? null,
            photoObjectPath: r.prescription?.photoObjectPath ?? null,
            notes: rawNotes ?? clinicalNotes,
            updatedAt: r.prescription?.updatedAt?.toISOString() ?? new Date().toISOString(),
          } : null,
        };
      });

    const offlineAppts = offlineRows
      .filter(r => r.appt.patientId === p.id || (r.appt.patientName && p.name && r.appt.patientName.trim().toLowerCase() === p.name.trim().toLowerCase()))
      .map(r => {
        const rawNotes = r.prescription?.notes ?? r.appt.notes ?? null;
        const clinicalNotes = extractClinicalNotes(rawNotes);
        const hasPhoto = !!r.prescription?.photoObjectPath;
        const hasNotes = !!(rawNotes || clinicalNotes);
        const reasonText = extractClinicalNotes(r.appt.reason);
        return {
          id: r.appt.id,
          type: "offline" as const,
          status: r.appt.status,
          date: r.appt.date,
          timeLabel: r.appt.timeSlot,
          reason: reasonText,
          joinEnabled: false,
          documents: [],
          prescription: (hasPhoto || hasNotes) ? {
            id: r.prescription?.id ?? null,
            photoObjectPath: r.prescription?.photoObjectPath ?? null,
            notes: rawNotes ?? clinicalNotes,
            updatedAt: r.prescription?.updatedAt?.toISOString() ?? (r.appt.createdAt ? r.appt.createdAt.toISOString() : new Date().toISOString()),
          } : null,
        };
      });

    const allAppts = [...onlineAppts, ...offlineAppts].sort((a, b) => b.date.localeCompare(a.date));

    return {
      id: p.id,
      patientCode: p.patientCode ?? null,
      name: p.name,
      email: p.email,
      phone: p.phone ?? null,
      age: p.age ?? null,
      gender: p.gender ?? null,
      avatarUrl: p.avatarUrl ?? null,
      createdAt: p.createdAt.toISOString(),
      documents: docs
        .filter(d => d.patientId === p.id)
        .map(d => ({ id: d.id, name: d.name, objectPath: d.objectPath, contentType: d.contentType, size: d.size, createdAt: d.createdAt ? d.createdAt.toISOString() : null })),
      appointments: allAppts,
    };
  }));
});

// ── GET /doctor/patients/:id/documents — documents for a specific patient ──
router.get("/patients/:id/documents", requireDoctor, async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    res.status(400).json({ error: "invalid_patient_id", message: "Invalid patient ID" });
    return;
  }

  const docs = await db
    .select()
    .from(patientDocumentsTable)
    .where(and(eq(patientDocumentsTable.patientId, patientId), eq(patientDocumentsTable.deleteColumn, 0)))
    .orderBy(desc(patientDocumentsTable.createdAt), desc(patientDocumentsTable.id));

  res.json(
    docs.map((d) => ({
      id: d.id,
      patientId: d.patientId,
      name: d.name,
      objectPath: d.objectPath,
      contentType: d.contentType,
      size: d.size,
      createdAt: d.createdAt ? d.createdAt.toISOString() : null,
    }))
  );
});

// ── GET /doctor/online-appointments/sse — live appointment updates ─
router.get("/online-appointments/sse", requireDoctor, (req, res) => {
  addAppointmentSseClient(res);
  res.write(": connected\n\n");
  req.on("close", () => {/* handled by addAppointmentSseClient cleanup */});
});

// ── GET /doctor/donations/sse — live updates ──────────────────
router.get("/donations/sse", requireDoctor, (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write(": connected\n\n");

  const cleanup = addDonationSseClient("doctor", res);
  const heartbeat = setInterval(() => { try { res.write(": ping\n\n"); } catch { clearInterval(heartbeat); } }, 15000);
  req.on("close", () => { cleanup(); clearInterval(heartbeat); });
});

// ── GET /doctor/donations/unseen-count ─────────────────────────
router.get("/donations/unseen-count", requireDoctor, async (_req, res) => {
  try {
    const [result] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(donationsTable)
      .where(and(eq(donationsTable.deleteColumn, 0), eq(donationsTable.isSeen, false)));
    res.json({ count: result?.count ?? 0 });
  } catch (err) {
    console.error("Doctor unseen donations count error:", err);
    res.status(500).json({ error: "Failed to fetch unseen donations count" });
  }
});

// ── POST /doctor/donations/mark-seen ───────────────────────────
router.post("/donations/mark-seen", requireDoctor, async (req, res) => {
  try {
    const { ids } = req.body || {};
    if (Array.isArray(ids) && ids.length > 0) {
      const validIds = ids.filter((id: any) => typeof id === "number" && !isNaN(id));
      if (validIds.length > 0) {
        await db.update(donationsTable)
          .set({ isSeen: true, seenAt: new Date() })
          .where(and(
            inArray(donationsTable.id, validIds),
            eq(donationsTable.deleteColumn, 0),
            eq(donationsTable.isSeen, false)
          ));
      }
    } else {
      await db.update(donationsTable)
        .set({ isSeen: true, seenAt: new Date() })
        .where(and(
          eq(donationsTable.deleteColumn, 0),
          eq(donationsTable.isSeen, false)
        ));
    }
    res.json({ success: true });
  } catch (err) {
    console.error("Doctor mark-seen donations error:", err);
    res.status(500).json({ error: "Failed to mark donations as seen" });
  }
});

// ── GET /doctor/donations ──────────────────────────────────────
router.get("/donations", requireDoctor, async (req, res) => {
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
    res.json(rows);
  } catch (err) {
    console.error("Doctor donations error:", err);
    res.status(500).json({ error: "Failed to fetch donations" });
  }
});

// ── POST /doctor/donations/:id/thank-you ──────────────────────
router.post("/donations/:id/thank-you", requireDoctor, async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "invalid_id" }); return; }
  const [row] = await db.select().from(donationsTable).where(and(eq(donationsTable.id, id), eq(donationsTable.deleteColumn, 0)));
  if (!row) { res.status(404).json({ error: "not_found" }); return; }
  if (row.status !== "verified") {
    res.status(400).json({ error: "not_received", message: "Cannot send thank-you email for a donation that is not marked as Received." });
    return;
  }
  if (!row.patientEmail) { res.status(400).json({ error: "no_email", message: "No email address on record for this donation." }); return; }
  if (row.thankYouSent) { res.json({ success: true, skipped: true }); return; }
  try {
    const { sendDonationThankYou } = await import("../lib/email");
    const donationDate = row.createdAt
      ? row.createdAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" })
      : new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });
    await sendDonationThankYou({
      to: row.patientEmail,
      name: row.patientName || "Patient",
      patientCode: row.patientCode || null,
      amount: row.amount,
      lastSixDigits: row.lastSixDigits || "",
      donationDate,
    });
    await db.update(donationsTable).set({ thankYouSent: true }).where(and(eq(donationsTable.id, id), eq(donationsTable.deleteColumn, 0)));
    broadcastDonationUpdate({ id, status: row.status, thankYouSent: true });
    res.json({ success: true });
  } catch (err) {
    console.error("Doctor donation thank-you error:", err);
    res.status(500).json({ error: "email_failed", message: (err as Error).message });
  }
});

// ── PATCH /doctor/donations/:id/verify ────────────────────────
router.patch("/donations/:id/verify", requireDoctor, async (req, res) => {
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

// ── GET /api/doctor/prescriptions/:id/download ─────────────────
router.get("/prescriptions/:id/download", requireDoctor, async (req, res) => {
  const requestedFileName = typeof req.query.filename === "string" ? req.query.filename : undefined;
  await streamPrescriptionDownload({
    rxIdOrApptParam: String(req.params.id),
    requestedFileName,
    res,
  });
});

// ── POST /api/doctor/appointments/:type/:id/prescription/pdf ──
router.post("/appointments/:type/:id/prescription/pdf", requireDoctor, pdfUpload.single("file"), async (req, res) => {
  const type = String(req.params.type) === "online" ? "online" : String(req.params.type) === "offline" ? "offline" : null;
  const id = parseInt(String(req.params.id), 10);
  if (!type || isNaN(id)) {
    res.status(400).json({ error: "invalid_params", message: "Invalid appointment type or ID." });
    return;
  }
  if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
    res.status(400).json({ error: "no_file", message: "PDF file is required." });
    return;
  }

  const [rx] = await db
    .select()
    .from(prescriptionsTable)
    .where(and(
      type === "online" ? eq(prescriptionsTable.onlineAppointmentId, id) : eq(prescriptionsTable.appointmentId, id),
      eq(prescriptionsTable.deleteColumn, 0)
    ));

  const fileName = typeof req.body?.fileName === "string" ? req.body.fileName : undefined;
  saveDigitalPreviewPrescriptionPdf({
    rxId: rx?.id ?? null,
    type,
    appointmentId: id,
    buffer: req.file.buffer,
    fileName,
  });

  res.json({ ok: true, prescriptionId: rx?.id ?? null });
});

// ── GET /api/doctor/appointments/:type/:id/prescription/download 
router.get("/appointments/:type/:id/prescription/download", requireDoctor, async (req, res) => {
  const requestedFileName = typeof req.query.filename === "string" ? req.query.filename : undefined;
  await streamPrescriptionDownload({
    rxIdOrApptParam: `appt-${String(req.params.type)}-${String(req.params.id)}`,
    requestedFileName,
    res,
  });
});

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return t;
  const ampm = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${m.toString().padStart(2, "0")} ${ampm}`;
}

export default router;
