import { Router } from "express";
import { db, onlineAppointmentsTable, patientsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { addGuestSseClient, getGuestWaitingCount } from "../lib/guestSse";
import { setPermission, getPermissions } from "../lib/permissionStore";
import { broadcastPermissionUpdate } from "../lib/appointmentSse";
import { createGuestInviteToken, verifyGuestInviteToken } from "../lib/guest-invite";
import { verifyAdminSession } from "../lib/auth";
import { verifyDoctorSession } from "../lib/doctor-auth";
import { verifyPatientSession } from "../lib/patient-auth";

const router = Router();

async function isAuthorizedStaffOrOwner(req: any, apptId: number): Promise<boolean> {
  const adminToken = req.cookies?.admin_session || req.headers.authorization?.replace("Bearer ", "");
  if (adminToken && (await verifyAdminSession(adminToken))) return true;

  const doctorToken = req.cookies?.doctor_session;
  if (doctorToken && (await verifyDoctorSession(doctorToken))) return true;

  const patientToken = req.cookies?.patient_session;
  if (patientToken) {
    const patient = await verifyPatientSession(patientToken);
    if (patient) {
      const [appt] = await db
        .select({ patientId: onlineAppointmentsTable.patientId })
        .from(onlineAppointmentsTable)
        .where(and(eq(onlineAppointmentsTable.id, apptId), eq(onlineAppointmentsTable.deleteColumn, 0)));
      if (appt && appt.patientId === patient.id) return true;
    }
  }
  return false;
}

function extractGuestToken(req: any): string | null {
  if (typeof req.query?.token === "string" && req.query.token.trim()) return req.query.token.trim();
  if (typeof req.headers?.["x-guest-token"] === "string" && req.headers["x-guest-token"].trim()) {
    return req.headers["x-guest-token"].trim();
  }
  if (typeof req.body?.token === "string" && req.body.token.trim()) return req.body.token.trim();
  return null;
}

// GET /api/guest/invite/:apptId — authenticated patient/doctor/admin generates scoped guest link token
router.get("/invite/:apptId", async (req: any, res) => {
  const apptId = parseInt(req.params.apptId, 10);
  if (isNaN(apptId)) { res.status(400).json({ error: "bad_id" }); return; }

  const allowed = await isAuthorizedStaffOrOwner(req, apptId);
  if (!allowed) {
    res.status(401).json({ error: "unauthorized", message: "Authentication required to generate guest invitation." });
    return;
  }

  const [appt] = await db
    .select({ id: onlineAppointmentsTable.id })
    .from(onlineAppointmentsTable)
    .where(and(eq(onlineAppointmentsTable.id, apptId), eq(onlineAppointmentsTable.deleteColumn, 0)));
  if (!appt) { res.status(404).json({ error: "not_found" }); return; }

  const token = createGuestInviteToken(apptId);
  res.json({ token });
});

// GET /api/guest/sse/:apptId — SSE stream for invited guests in the waiting room
router.get("/sse/:apptId", (req, res) => {
  const apptId = parseInt(req.params.apptId, 10);
  if (isNaN(apptId)) { res.status(400).json({ error: "bad_id" }); return; }

  const token = extractGuestToken(req);
  if (!verifyGuestInviteToken(token, apptId)) {
    res.status(401).json({ error: "unauthorized", message: "Valid guest invitation token required." });
    return;
  }

  addGuestSseClient(apptId, res);
});

// GET /api/guest/status/:apptId — returns joinEnabled + waiting count + patient first name for invited guest or staff/owner
router.get("/status/:apptId", async (req: any, res) => {
  const apptId = parseInt(req.params.apptId, 10);
  if (isNaN(apptId)) { res.status(400).json({ error: "bad_id" }); return; }

  const token = extractGuestToken(req);
  const validInvite = verifyGuestInviteToken(token, apptId);
  if (!validInvite && !(await isAuthorizedStaffOrOwner(req, apptId))) {
    res.status(401).json({ error: "unauthorized", message: "Valid guest invitation token required." });
    return;
  }

  const rows = await db
    .select({
      joinEnabled: onlineAppointmentsTable.joinEnabled,
      patientName: patientsTable.name,
    })
    .from(onlineAppointmentsTable)
    .innerJoin(patientsTable, and(
      eq(onlineAppointmentsTable.patientId, patientsTable.id),
      eq(patientsTable.deleteColumn, 0)
    ))
    .where(and(
      eq(onlineAppointmentsTable.id, apptId),
      eq(onlineAppointmentsTable.deleteColumn, 0)
    ));

  if (rows.length === 0) { res.status(404).json({ error: "not_found" }); return; }

  const { joinEnabled, patientName } = rows[0];
  const firstName = (patientName ?? "").split(" ")[0] || "Patient";

  res.json({
    joinEnabled,
    waitingCount: getGuestWaitingCount(apptId),
    patientFirstName: firstName,
  });
});

// POST /api/guest/permissions/:apptId — Invited guest reports camera/mic status
router.post("/permissions/:apptId", async (req, res) => {
  const apptId = parseInt(req.params.apptId, 10);
  if (isNaN(apptId)) { res.status(400).json({ error: "bad_id" }); return; }

  const token = extractGuestToken(req);
  if (!verifyGuestInviteToken(token, apptId)) {
    res.status(401).json({ error: "unauthorized", message: "Valid guest invitation token required." });
    return;
  }

  const { name, camera, mic } = req.body || {};
  const guestKey = `guest-${(typeof name === "string" && name ? name : "Guest").slice(0, 60)}`;

  setPermission(apptId, guestKey, {
    name: typeof name === "string" && name ? name.slice(0, 60) : "Guest",
    role: "guest",
    camera: typeof camera === "boolean" ? camera : null,
    mic: typeof mic === "boolean" ? mic : null,
    updatedAt: Date.now(),
  });
  broadcastPermissionUpdate(apptId, getPermissions(apptId));
  res.json({ ok: true });
});

export default router;
