import { Request, Response, NextFunction } from "express";
import { db, adminSessionsTable } from "@workspace/db";
import { eq, gt } from "drizzle-orm";
import crypto from "crypto";

export async function createAdminSession(): Promise<string> {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await db.insert(adminSessionsTable).values({ sessionToken: token, expiresAt });
  return token;
}

export async function getAdminSession(token: string) {
  if (!token) return null;
  const now = new Date();
  const sessions = await db
    .select()
    .from(adminSessionsTable)
    .where(eq(adminSessionsTable.sessionToken, token));
  if (sessions.length === 0) return null;
  if (sessions[0].expiresAt <= now) return null;
  return sessions[0];
}

export async function verifyAdminSession(token: string): Promise<boolean> {
  const session = await getAdminSession(token);
  return !!session;
}

export async function deleteAdminSession(token: string): Promise<void> {
  await db.delete(adminSessionsTable).where(eq(adminSessionsTable.sessionToken, token));
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.admin_session || req.headers.authorization?.replace("Bearer ", "");
  if (!token) {
    res.status(401).json({ error: "unauthorized", message: "Admin access required" });
    return;
  }
  const session = await getAdminSession(token);
  if (!session) {
    res.status(401).json({ error: "unauthorized", message: "Admin access required" });
    return;
  }
  (req as any).adminSession = session;
  next();
}

export async function requireAdminOrDoctorOrPharmacy(req: Request, res: Response, next: NextFunction): Promise<void> {
  const adminToken = req.cookies?.admin_session || req.headers.authorization?.replace("Bearer ", "");
  if (adminToken && (await getAdminSession(adminToken))) {
    (req as any).actorRole = "admin";
    next();
    return;
  }

  const { verifyDoctorSession } = await import("./doctor-auth");
  const doctorToken = req.cookies?.doctor_session;
  if (doctorToken && (await verifyDoctorSession(doctorToken))) {
    (req as any).actorRole = "doctor";
    next();
    return;
  }

  const { verifyPharmacySession } = await import("./pharmacy-auth");
  const pharmacyToken = req.cookies?.pharmacy_session;
  if (pharmacyToken && (await verifyPharmacySession(pharmacyToken))) {
    (req as any).actorRole = "pharmacy";
    next();
    return;
  }

  // If authenticated as another role (e.g. patient or inhouse_admin), return 403 Forbidden
  const { verifyPatientSession } = await import("./patient-auth");
  const patientToken = req.cookies?.patient_session;
  if (patientToken && (await verifyPatientSession(patientToken))) {
    res.status(403).json({ error: "forbidden", message: "Insufficient permissions for medicine catalog." });
    return;
  }

  const { verifyInHouseAdminSession, INHOUSE_ADMIN_COOKIE } = await import("./inhouse-admin-auth");
  const inhouseToken = req.cookies?.[INHOUSE_ADMIN_COOKIE];
  if (inhouseToken && (await verifyInHouseAdminSession(inhouseToken))) {
    res.status(403).json({ error: "forbidden", message: "Insufficient permissions for medicine catalog." });
    return;
  }

  res.status(401).json({ error: "unauthorized", message: "Authentication required." });
}
