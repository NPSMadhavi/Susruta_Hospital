import fs from "fs";
import path from "path";
import { type Response } from "express";
import { db, prescriptionsTable, onlineAppointmentsTable, onlineSlotsTable, appointmentsTable, patientsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { generatePrescriptionPdf, type PrescriptionPdfData } from "./prescription-pdf";

export function getUploadsDirs(): string[] {
  const d1 = path.resolve(process.cwd(), "uploads");
  const d2 = path.resolve(import.meta.dirname, "../../uploads");
  const dirs = [d1, d2];
  for (const d of dirs) {
    if (!fs.existsSync(d)) {
      try { fs.mkdirSync(d, { recursive: true }); } catch {}
    }
  }
  return dirs;
}

export function findExistingFile(filePathOrName: string): string | null {
  if (!filePathOrName) return null;
  const dirs = getUploadsDirs();
  const clean = filePathOrName
    .replace(/^\/(api\/)?(storage\/)?objects\/?(local-)?/, "")
    .replace(/^local-/, "")
    .replace(/^\//, "");

  const candidates = [
    clean,
    `local-${clean}`,
    path.basename(filePathOrName),
  ];

  for (const dir of dirs) {
    for (const c of candidates) {
      const p = path.join(dir, c);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        return p;
      }
    }
  }
  return null;
}

export function saveFileToUploads(
  fileName: string,
  buffer: Buffer,
  contentType = "application/pdf",
  extraMeta?: Record<string, unknown>
) {
  const dirs = getUploadsDirs();
  for (const dir of dirs) {
    try {
      fs.writeFileSync(path.join(dir, fileName), buffer);
      fs.writeFileSync(
        path.join(dir, `${fileName}.json`),
        JSON.stringify({ name: fileName, size: buffer.length, contentType, ...(extraMeta || {}) }),
        "utf-8"
      );
    } catch (err) {
      console.warn("Could not save to upload dir", dir, err);
    }
  }
}

export function isDigitalPreviewPdf(filePath: string): boolean {
  const metaPath = `${filePath}.json`;
  if (!fs.existsSync(metaPath)) return false;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
    return meta?.source === "digital-preview";
  } catch {
    return false;
  }
}

export function invalidateCachedPrescriptionPdf({
  rxId,
  type,
  appointmentId,
}: {
  rxId?: number | null;
  type?: "online" | "offline";
  appointmentId?: number | null;
}) {
  const keys: string[] = [];
  if (rxId) keys.push(`prescription-${rxId}.pdf`);
  if (type && appointmentId) keys.push(`prescription-appt-${type}-${appointmentId}.pdf`);
  if (keys.length === 0) return;

  const dirs = getUploadsDirs();
  for (const dir of dirs) {
    for (const key of keys) {
      for (const target of [path.join(dir, key), path.join(dir, `${key}.json`)]) {
        try {
          if (fs.existsSync(target)) {
            fs.unlinkSync(target);
          }
        } catch (err) {
          console.warn("Could not remove cached prescription PDF", target, err);
        }
      }
    }
  }
}

export function saveDigitalPreviewPrescriptionPdf({
  rxId,
  type,
  appointmentId,
  buffer,
  fileName,
}: {
  rxId?: number | null;
  type: "online" | "offline";
  appointmentId: number;
  buffer: Buffer;
  fileName?: string;
}) {
  const meta = { source: "digital-preview" };
  if (rxId) {
    saveFileToUploads(`prescription-${rxId}.pdf`, buffer, "application/pdf", meta);
  }
  saveFileToUploads(`prescription-appt-${type}-${appointmentId}.pdf`, buffer, "application/pdf", meta);
  if (fileName && fileName.endsWith(".pdf") && !fileName.includes("/") && !fileName.includes("\\")) {
    saveFileToUploads(path.basename(fileName), buffer, "application/pdf", meta);
  }
}

function formatFmtDateShort(d: Date | string | null | undefined): string {
  if (!d) return "Prescription";
  const dateObj = new Date(d);
  if (isNaN(dateObj.getTime())) return "Prescription";
  return dateObj.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });
}

function formatFmtTimeIST(timeStr?: string | null): string {
  if (!timeStr) return "";
  const parts = timeStr.split(":");
  if (parts.length >= 2) {
    let h = parseInt(parts[0], 10);
    const m = parts[1].padStart(2, "0");
    const ampm = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h}:${m} ${ampm}`;
  }
  return timeStr;
}

export interface PrescriptionFileInfo {
  buffer: Buffer;
  fileName: string;
  contentType: string;
}

/**
 * Resolves a prescription to its genuine file buffer (uploaded attachment or generated digital PDF).
 */
export async function getPrescriptionBufferAndName({
  rxIdOrApptParam,
  requestedFileName,
  authenticatedPatientId,
}: {
  rxIdOrApptParam: string | number;
  requestedFileName?: string;
  authenticatedPatientId?: number;
}): Promise<PrescriptionFileInfo | null> {
  let rx: any = null;
  let onlineAppt: any = null;
  let offlineAppt: any = null;
  let slot: any = null;
  let patient: any = null;

  const rawParam = String(rxIdOrApptParam).trim();

  if (rawParam.startsWith("appt-")) {
    const parts = rawParam.split("-");
    const type = parts[1]; // "online" | "offline"
    const id = parseInt(parts[2], 10);

    if (type === "online") {
      const [row] = await db
        .select({
          appt: onlineAppointmentsTable,
          slot: onlineSlotsTable,
          patient: patientsTable,
          rx: prescriptionsTable,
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
          eq(onlineAppointmentsTable.id, id),
          eq(onlineAppointmentsTable.deleteColumn, 0)
        ));

      if (row) {
        onlineAppt = row.appt;
        slot = row.slot;
        patient = row.patient;
        rx = row.rx;
      }
    } else {
      const [row] = await db
        .select({
          appt: appointmentsTable,
          patient: patientsTable,
          rx: prescriptionsTable,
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
          eq(appointmentsTable.id, id),
          eq(appointmentsTable.deleteColumn, 0)
        ));

      if (row) {
        offlineAppt = row.appt;
        patient = row.patient;
        rx = row.rx;
      }
    }
  } else {
    const numId = parseInt(rawParam, 10);
    if (!isNaN(numId)) {
      // 1. Try by prescription ID
      const [pRow] = await db
        .select()
        .from(prescriptionsTable)
        .where(and(
          eq(prescriptionsTable.id, numId),
          eq(prescriptionsTable.deleteColumn, 0)
        ));

      if (pRow) {
        rx = pRow;
      } else {
        // 2. Try by online appointment ID
        const [oRow] = await db
          .select()
          .from(prescriptionsTable)
          .where(and(
            eq(prescriptionsTable.onlineAppointmentId, numId),
            eq(prescriptionsTable.deleteColumn, 0)
          ));
        if (oRow) {
          rx = oRow;
        } else {
          // 3. Try by offline appointment ID
          const [offRow] = await db
            .select()
            .from(prescriptionsTable)
            .where(and(
              eq(prescriptionsTable.appointmentId, numId),
              eq(prescriptionsTable.deleteColumn, 0)
            ));
          if (offRow) rx = offRow;
        }
      }
    }
  }

  // If rx was found by id, fetch its appointment & patient context
  if (rx && !patient) {
    if (rx.onlineAppointmentId) {
      const [row] = await db
        .select({
          appt: onlineAppointmentsTable,
          slot: onlineSlotsTable,
          patient: patientsTable,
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
        .where(and(
          eq(onlineAppointmentsTable.id, rx.onlineAppointmentId),
          eq(onlineAppointmentsTable.deleteColumn, 0)
        ));

      if (row) {
        onlineAppt = row.appt;
        slot = row.slot;
        patient = row.patient;
      }
    } else if (rx.appointmentId) {
      const [row] = await db
        .select({
          appt: appointmentsTable,
          patient: patientsTable,
        })
        .from(appointmentsTable)
        .leftJoin(patientsTable, and(
          eq(appointmentsTable.patientId, patientsTable.id),
          eq(patientsTable.deleteColumn, 0)
        ))
        .where(and(
          eq(appointmentsTable.id, rx.appointmentId),
          eq(appointmentsTable.deleteColumn, 0)
        ));

      if (row) {
        offlineAppt = row.appt;
        patient = row.patient;
      }
    }
  }

  if (!rx && !onlineAppt && !offlineAppt) {
    return null;
  }

  // Security check for patient portal
  if (authenticatedPatientId && patient && patient.id !== authenticatedPatientId) {
    return null;
  }

  // Construct standard filename, e.g. "Prescription_11_Oct.pdf"
  const dateVal = slot?.date || offlineAppt?.date || rx?.createdAt;
  const dateStrShort = formatFmtDateShort(dateVal);
  let standardFileName = `Prescription_${dateStrShort.replace(/ /g, "_")}.pdf`;

  if (requestedFileName && requestedFileName.endsWith(".pdf") && !requestedFileName.includes("/") && !requestedFileName.includes("\\")) {
    standardFileName = requestedFileName;
  }

  // CASE 1: Uploaded Photo/Document file
  if (rx?.photoObjectPath) {
    const existingFilePath = findExistingFile(rx.photoObjectPath);
    if (existingFilePath) {
      const isPdf = existingFilePath.toLowerCase().endsWith(".pdf") || standardFileName.toLowerCase().endsWith(".pdf");
      const contentType = isPdf ? "application/pdf" : "image/jpeg";
      const buffer = fs.readFileSync(existingFilePath);

      let originalName = path.basename(rx.photoObjectPath);
      const metaPath = `${existingFilePath}.json`;
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
          if (meta.name) originalName = meta.name;
        } catch {}
      }
      if (originalName.startsWith("local-") || !originalName.includes(".")) {
        originalName = standardFileName;
      }

      return { buffer, fileName: originalName, contentType };
    }
  }

  // CASE 2: Check if PDF already generated and stored on server disk
  const rxIdKey = rx?.id ? `prescription-${rx.id}.pdf` : `prescription-${rawParam}.pdf`;
  const apptFallbackKey = onlineAppt?.id
    ? `prescription-appt-online-${onlineAppt.id}.pdf`
    : offlineAppt?.id
      ? `prescription-appt-offline-${offlineAppt.id}.pdf`
      : null;

  const candidatePaths = [findExistingFile(rxIdKey), apptFallbackKey ? findExistingFile(apptFallbackKey) : null]
    .filter((p): p is string => Boolean(p));
  const previewMatchedPath = candidatePaths.find((p) => isDigitalPreviewPdf(p));
  const cachedFilePath = previewMatchedPath || candidatePaths[0] || null;

  if (cachedFilePath) {
    const buffer = fs.readFileSync(cachedFilePath);
    return { buffer, fileName: standardFileName, contentType: "application/pdf" };
  }

  // CASE 3: Generate PDF server-side and persist to storage
  let rawNotes = rx?.notes || offlineAppt?.notes || "";
  let digitalData: any = null;
  if (typeof rawNotes === "string" && rawNotes.trim().startsWith("{")) {
    try { digitalData = JSON.parse(rawNotes); } catch {}
  }

  let slotTime = "";
  if (slot?.startTime && slot?.endTime) {
    slotTime = `${formatFmtTimeIST(slot.startTime)} – ${formatFmtTimeIST(slot.endTime)}`;
  } else if (offlineAppt?.timeSlot) {
    slotTime = offlineAppt.timeSlot;
  }

  const consultDateStr = dateStrShort !== "Prescription" 
    ? `${dateStrShort} 2026 • ${slotTime}`
    : "11 Oct 2026 • 10:31 AM – 10:45 AM";

  const patAge = patient?.age ? String(patient.age) : "";
  const patGender = patient?.gender || "";
  const patAgeGender = [patAge, patGender].filter(Boolean).join(" / ") || "-";

  const pdfData: PrescriptionPdfData = {
    patientName: patient?.name || offlineAppt?.patientName || "Patient",
    patientCode: patient?.patientCode || (patient?.id ? `A${String(patient.id).padStart(3, "0")}` : "A001"),
    ageGender: patAgeGender,
    consultDate: consultDateStr,
    diagnosis: digitalData?.diagnosis || "",
    formulationRows: digitalData?.formulationRows || [],
    doctorNotes: digitalData?.notes || (typeof rawNotes === "string" && !rawNotes.startsWith("{") ? rawNotes : ""),
  };

  const pdfBuffer = generatePrescriptionPdf(pdfData);

  // Persist to server uploads disk so future requests stream immediately
  saveFileToUploads(rxIdKey, pdfBuffer);
  saveFileToUploads(standardFileName, pdfBuffer);

  return { buffer: pdfBuffer, fileName: standardFileName, contentType: "application/pdf" };
}

/**
 * Handles downloading a prescription as a real file with application/pdf headers.
 */
export async function streamPrescriptionDownload({
  rxIdOrApptParam,
  requestedFileName,
  authenticatedPatientId,
  res,
}: {
  rxIdOrApptParam: string;
  requestedFileName?: string;
  authenticatedPatientId?: number;
  res: Response;
}) {
  const result = await getPrescriptionBufferAndName({
    rxIdOrApptParam,
    requestedFileName,
    authenticatedPatientId,
  });

  if (!result) {
    res.status(404).json({ error: "prescription_not_found", message: "Prescription record not found." });
    return;
  }

  res.setHeader("Content-Type", result.contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(result.fileName)}"`);
  res.setHeader("Content-Length", result.buffer.length);
  res.setHeader("Cache-Control", "no-cache");
  res.send(result.buffer);
}
