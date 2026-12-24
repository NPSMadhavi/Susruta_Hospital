import express, { Router, type Request, type Response } from "express";
import { Readable } from "stream";
import { randomUUID, randomBytes, timingSafeEqual } from "crypto";
import fs from "fs";
import path from "path";
import { z } from "zod/v4";
import {
  db,
  offlineQrTokensTable,
  patientDocumentsTable,
  onlineAppointmentsTable,
  appointmentsTable,
  prescriptionsTable,
  siteSettingsTable,
  galleryTable,
} from "@workspace/db";
import { eq, and, gt, or } from "drizzle-orm";
import { verifyAdminSession } from "../lib/auth";
import { verifyDoctorSession } from "../lib/doctor-auth";
import { verifyInHouseAdminSession, INHOUSE_ADMIN_COOKIE } from "../lib/inhouse-admin-auth";
import { verifyPatientSession } from "../lib/patient-auth";
import { verifyPharmacySession } from "../lib/pharmacy-auth";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";

const router = Router();
const objectStorageService = new ObjectStorageService();

// Local uploads directory for local development fallback
const UPLOADS_DIR_1 = path.resolve(process.cwd(), "uploads");
const UPLOADS_DIR_2 = path.resolve(import.meta.dirname, "../../uploads");
const UPLOADS_DIRS = [UPLOADS_DIR_1, UPLOADS_DIR_2];

for (const dir of UPLOADS_DIRS) {
  if (!fs.existsSync(dir)) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  }
}

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const UPLOAD_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const ALLOWED_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

interface PendingLocalUpload {
  token: string;
  expiresAt: number;
  contentType: string;
  maxSize: number;
}

const pendingLocalUploads = new Map<string, PendingLocalUpload>();

function pruneExpiredUploadTokens() {
  const now = Date.now();
  for (const [k, v] of pendingLocalUploads) {
    if (v.expiresAt <= now) pendingLocalUploads.delete(k);
  }
}

function isValidImageSignature(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // GIF
  if (buf.subarray(0, 4).toString("ascii") === "GIF8") return true;
  // BMP
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true;
  // WEBP
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return true;
  // HEIC / HEIF / AVIF (ISO BMFF ftyp box)
  if (buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp") return true;
  return false;
}

function validateFileSignature(buf: Buffer, contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct === "application/pdf") {
    return buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (ct.startsWith("image/")) {
    return isValidImageSignature(buf);
  }
  return true;
}

async function resolveStorageActor(req: Request): Promise<{
  role: "admin" | "doctor" | "inhouse_admin" | "pharmacy" | "patient" | "qr_upload" | null;
  patientId?: number;
  patientAvatarUrl?: string | null;
}> {
  const adminToken = req.cookies?.admin_session || req.headers.authorization?.replace("Bearer ", "");
  if (adminToken && (await verifyAdminSession(adminToken))) return { role: "admin" };

  const doctorToken = req.cookies?.doctor_session;
  if (doctorToken && (await verifyDoctorSession(doctorToken))) return { role: "doctor" };

  const inhouseToken = req.cookies?.[INHOUSE_ADMIN_COOKIE];
  if (inhouseToken && (await verifyInHouseAdminSession(inhouseToken))) return { role: "inhouse_admin" };

  const pharmacyToken = req.cookies?.pharmacy_session;
  if (pharmacyToken && (await verifyPharmacySession(pharmacyToken))) return { role: "pharmacy" };

  const patientToken = req.cookies?.patient_session;
  if (patientToken) {
    const patient = await verifyPatientSession(patientToken);
    if (patient) return { role: "patient", patientId: patient.id, patientAvatarUrl: (patient as any).avatarUrl ?? null };
  }

  const qrHeader = req.headers["x-upload-token"];
  const qrToken = typeof qrHeader === "string" ? qrHeader.trim() : "";
  if (qrToken) {
    const [qr] = await db
      .select()
      .from(offlineQrTokensTable)
      .where(and(eq(offlineQrTokensTable.token, qrToken), gt(offlineQrTokensTable.expiresAt, new Date())));
    if (qr) return { role: "qr_upload", patientId: qr.patientId };
  }

  return { role: null };
}

async function isPublicAssetObject(objectPath: string): Promise<boolean> {
  const apiPrefixed = `/api/storage${objectPath}`;
  const [settings] = await db.select({ phonepeQrObjectPath: siteSettingsTable.phonepeQrObjectPath }).from(siteSettingsTable);
  if (settings?.phonepeQrObjectPath === objectPath || settings?.phonepeQrObjectPath === apiPrefixed) return true;
  const [gallery] = await db
    .select({ id: galleryTable.id })
    .from(galleryTable)
    .where(
      and(
        or(eq(galleryTable.imageUrl, objectPath), eq(galleryTable.imageUrl, apiPrefixed)),
        eq(galleryTable.deleteColumn, 0)
      )
    )
    .limit(1);
  if (gallery) return true;
  return false;
}

async function patientOwnsObject(patientId: number, avatarUrl: string | null | undefined, objectPath: string): Promise<boolean> {
  if (avatarUrl && avatarUrl === objectPath) return true;

  const [doc] = await db
    .select({ id: patientDocumentsTable.id })
    .from(patientDocumentsTable)
    .where(
      and(
        eq(patientDocumentsTable.patientId, patientId),
        eq(patientDocumentsTable.objectPath, objectPath),
        eq(patientDocumentsTable.deleteColumn, 0)
      )
    )
    .limit(1);
  if (doc) return true;

  const rxRows = await db
    .select({
      id: prescriptionsTable.id,
      apptPatientId: appointmentsTable.patientId,
      onlineApptPatientId: onlineAppointmentsTable.patientId,
    })
    .from(prescriptionsTable)
    .leftJoin(appointmentsTable, eq(prescriptionsTable.appointmentId, appointmentsTable.id))
    .leftJoin(onlineAppointmentsTable, eq(prescriptionsTable.onlineAppointmentId, onlineAppointmentsTable.id))
    .where(
      and(
        eq(prescriptionsTable.photoObjectPath, objectPath),
        eq(prescriptionsTable.deleteColumn, 0)
      )
    );
  if (rxRows.some((r) => r.apptPatientId === patientId || r.onlineApptPatientId === patientId)) {
    return true;
  }

  const onlineAppts = await db
    .select({ documents: onlineAppointmentsTable.documents })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.patientId, patientId), eq(onlineAppointmentsTable.deleteColumn, 0)));
  for (const a of onlineAppts) {
    if (Array.isArray(a.documents) && a.documents.some((d: any) => d?.objectPath === objectPath)) {
      return true;
    }
  }

  const offlineAppts = await db
    .select({ notes: appointmentsTable.notes })
    .from(appointmentsTable)
    .where(and(eq(appointmentsTable.patientId, patientId), eq(appointmentsTable.deleteColumn, 0)));
  for (const a of offlineAppts) {
    if (a.notes && a.notes.includes(objectPath)) return true;
  }

  return false;
}

const RequestUploadUrlBody = z.object({
  name: z.string().min(1).max(255),
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  contentType: z.string().min(1).max(150),
});

// ── POST /storage/uploads/request-url ────────────────────────
router.post("/storage/uploads/request-url", async (req: Request, res: Response) => {
  const actor = await resolveStorageActor(req);
  if (!actor.role) {
    res.status(401).json({ error: "unauthorized", message: "Authentication required to upload files." });
    return;
  }

  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "invalid_request", message: "Invalid file metadata or size exceeds 15MB limit." });
    return;
  }

  const safeName = path.basename(parsed.data.name.trim());
  const contentType = parsed.data.contentType.trim().toLowerCase();
  const size = parsed.data.size;

  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    res.status(400).json({ error: "unsupported_file_type", message: "Unsupported file type." });
    return;
  }

  try {
    const uploadURL = await objectStorageService.getObjectEntityUploadURL();
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);
    res.json({ uploadURL, objectPath, metadata: { name: safeName, size, contentType } });
  } catch (_error) {
    pruneExpiredUploadTokens();
    const id = randomUUID();
    const sig = randomBytes(24).toString("hex");
    pendingLocalUploads.set(id, {
      token: sig,
      expiresAt: Date.now() + UPLOAD_TOKEN_TTL_MS,
      contentType,
      maxSize: MAX_UPLOAD_BYTES,
    });

    const uploadURL = `/api/storage/local-upload/${id}?token=${sig}`;
    const objectPath = `/objects/local-${id}`;

    const metaJson = JSON.stringify({
      name: safeName,
      size,
      contentType,
      ownerRole: actor.role,
      ownerPatientId: actor.patientId ?? null,
    });
    for (const dir of UPLOADS_DIRS) {
      try {
        fs.writeFileSync(path.join(dir, `${id}.json`), metaJson, "utf-8");
      } catch {}
    }

    res.json({ uploadURL, objectPath, metadata: { name: safeName, size, contentType } });
  }
});

// ── PUT /storage/local-upload/:id — Handle local file upload ───
router.put(
  "/storage/local-upload/:id",
  express.raw({ type: "*/*", limit: "15mb" }),
  (req: Request, res: Response) => {
    const id = String(req.params.id || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      res.status(400).json({ error: "invalid_upload_id" });
      return;
    }

    const token = typeof req.query.token === "string" ? req.query.token : "";
    const pending = pendingLocalUploads.get(id);
    if (!pending || pending.expiresAt < Date.now()) {
      pendingLocalUploads.delete(id);
      res.status(403).json({ error: "invalid_or_expired_upload_token" });
      return;
    }

    const expectedBuf = Buffer.from(pending.token, "utf8");
    const providedBuf = Buffer.from(token, "utf8");
    if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
      res.status(403).json({ error: "invalid_upload_token" });
      return;
    }

    // Consume single-use token immediately
    pendingLocalUploads.delete(id);

    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || []);
    if (data.length === 0 || data.length > pending.maxSize) {
      res.status(400).json({ error: "invalid_file_size" });
      return;
    }

    if (!validateFileSignature(data, pending.contentType)) {
      res.status(400).json({ error: "invalid_file_content", message: "File content does not match declared file type." });
      return;
    }

    try {
      for (const dir of UPLOADS_DIRS) {
        try {
          fs.writeFileSync(path.join(dir, id), data);
        } catch {}
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error("Local file write error:", err);
      res.status(500).json({ error: "file_write_failed" });
    }
  }
);

async function streamGcsFile(file: any, res: Response, cacheControl: string) {
  const response = await objectStorageService.downloadObject(file);
  const contentType = response.headers.get("content-type") || "application/octet-stream";
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!response.body) { res.status(404).end(); return; }
  const reader = response.body.getReader();
  const nodeStream = new Readable({
    async read() {
      const { done, value } = await reader.read();
      if (done) { this.push(null); } else { this.push(Buffer.from(value)); }
    },
  });
  nodeStream.pipe(res);
}

// ── GET /storage/objects/... — Serve uploaded files ──────────
router.use("/storage/objects", async (req: Request, res: Response) => {
  const reqPath = req.path;
  if (reqPath.includes("..")) {
    res.status(400).json({ error: "invalid_path" });
    return;
  }

  const normalizedObjectPath = reqPath.startsWith("/objects/") ? reqPath : `/objects${reqPath}`;
  const isPublic = await isPublicAssetObject(normalizedObjectPath);

  if (!isPublic) {
    const actor = await resolveStorageActor(req);
    if (!actor.role || actor.role === "qr_upload") {
      res.status(401).json({ error: "unauthorized", message: "Authentication required to access this document." });
      return;
    }
    if (actor.role === "patient") {
      const owns = await patientOwnsObject(actor.patientId!, actor.patientAvatarUrl, normalizedObjectPath);
      if (!owns) {
        res.status(403).json({ error: "forbidden", message: "You do not have permission to access this document." });
        return;
      }
    }
  }

  // Serve local uploads fallback
  if (reqPath.startsWith("/local-") || !reqPath.includes("gcs-")) {
    const rawId = path.basename(reqPath.replace(/^\/(objects\/|local-)?/, "").replace(/^\//, ""));
    const id = rawId.replace(/^local-/, "");

    let filePath: string | null = null;
    let metaPath: string | null = null;

    for (const dir of UPLOADS_DIRS) {
      const possiblePaths = [
        path.join(dir, id),
        path.join(dir, `local-${id}`),
        path.join(dir, rawId),
      ];
      for (const p of possiblePaths) {
        if (fs.existsSync(p)) {
          filePath = p;
          break;
        }
      }
      if (fs.existsSync(path.join(dir, `${id}.json`))) {
        metaPath = path.join(dir, `${id}.json`);
      }
      if (filePath) break;
    }

    if (!filePath) {
      res.status(404).json({ error: "file_not_found", message: "Document file not found on server disk." });
      return;
    }

    let contentType = "application/octet-stream";
    let fileName = "document";
    if (metaPath && fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
        if (meta.contentType) contentType = meta.contentType;
        if (meta.name) fileName = meta.name;
      } catch {}
    } else {
      if (filePath.endsWith(".png")) contentType = "image/png";
      else if (filePath.endsWith(".jpg") || filePath.endsWith(".jpeg")) contentType = "image/jpeg";
      else if (filePath.endsWith(".pdf")) contentType = "application/pdf";
    }

    const stat = fs.statSync(filePath);
    const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    const isDownload = req.query.download === "1" || req.query.download === "true";
    const dispositionType = isDownload ? "attachment" : "inline";
    const downloadName = (typeof req.query.filename === "string" && req.query.filename.trim()) ? path.basename(req.query.filename.trim()) : fileName;

    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", `${dispositionType}; filename="${encodeURIComponent(downloadName)}"`);
    res.setHeader("Cache-Control", isDownload ? "no-cache" : "private, max-age=86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("ETag", etag);

    if (!isDownload && req.headers["if-none-match"] === etag) {
      res.status(304).end();
      return;
    }

    const range = req.headers.range;
    if (range && !isDownload) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(parseInt(match[2], 10), stat.size - 1) : stat.size - 1;
        if (start <= end && start < stat.size) {
          res.status(206);
          res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
          res.setHeader("Content-Length", String(end - start + 1));
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.setHeader("Content-Length", String(stat.size));
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  try {
    const objectPath = `/objects${reqPath}`;
    const file = await objectStorageService.getObjectEntityFile(objectPath);
    await streamGcsFile(file, res, "private, max-age=3600");
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "not_found" });
    } else {
      res.status(500).json({ error: "serve_failed" });
    }
  }
});

// ── GET /storage/public-objects/... — Public assets ──────────
router.use("/storage/public-objects", async (req: Request, res: Response) => {
  try {
    const file = await objectStorageService.searchPublicObject(req.path.slice(1));
    if (!file) { res.status(404).end(); return; }
    await streamGcsFile(file, res, "public, max-age=3600");
  } catch {
    res.status(404).end();
  }
});

export default router;
