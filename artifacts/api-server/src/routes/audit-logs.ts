import { Router } from "express";
import { db, auditLogsTable } from "@workspace/db";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";
import { ensureAuditLogsSchema } from "../lib/audit-logger";

const router = Router();

// Read-only: List audit logs with server-side pagination, search, and portal filter
router.get("/", requireAdmin, async (req, res) => {
  try {
    await ensureAuditLogsSchema();

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = (page - 1) * limit;
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const portal = typeof req.query.portal === "string" ? req.query.portal.trim() : "";

    const conditions: any[] = [];

    if (portal && portal !== "all") {
      if (portal === "Public / System") {
        conditions.push(
          inArray(auditLogsTable.portal, [
            "Landing Page",
            "System",
            "Public / System",
            "Queue Display Portal",
          ])
        );
      } else if (portal === "Admin Portal") {
        conditions.push(
          inArray(auditLogsTable.portal, ["Admin Portal", "In-House Admin Portal"])
        );
      } else {
        conditions.push(eq(auditLogsTable.portal, portal));
      }
    }

    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          ilike(auditLogsTable.action, pattern),
          ilike(auditLogsTable.module, pattern),
          ilike(auditLogsTable.portal, pattern),
          ilike(auditLogsTable.actorName, pattern),
          ilike(auditLogsTable.entityLabel, pattern),
          ilike(auditLogsTable.targetType, pattern)
        )
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(auditLogsTable)
      .where(whereClause);

    const rows = await db
      .select()
      .from(auditLogsTable)
      .where(whereClause)
      .orderBy(desc(auditLogsTable.createdAt), desc(auditLogsTable.id))
      .limit(limit)
      .offset(offset);

    res.json({
      logs: rows.map((row) => ({
        ...row,
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
      })),
      total: count,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(count / limit)),
    });
  } catch (err: any) {
    res.status(500).json({
      error: "server_error",
      message: err?.message || "Failed to load audit logs",
    });
  }
});

export default router;
