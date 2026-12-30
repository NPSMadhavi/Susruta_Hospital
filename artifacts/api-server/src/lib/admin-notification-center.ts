import { db, adminNotificationsTable } from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { ensureAdminNotificationsTable } from "../migrations/ensure_admin_notifications_table";

let sseBroadcaster: ((payload: object) => void) | null = null;

export function registerAdminNotificationBroadcaster(fn: (payload: object) => void) {
  sseBroadcaster = fn;
}

export interface CreateAdminNotificationInput {
  targetRole?: string;
  title: string;
  description: string;
  category?: "appointment" | "payment" | "system";
  referenceLabel?: string | null;
  navTarget?: string;
  dedupeKey?: string | null;
}

export async function createAdminNotification(input: CreateAdminNotificationInput) {
  try {
    await ensureAdminNotificationsTable();
    const [created] = await db
      .insert(adminNotificationsTable)
      .values({
        targetRole: input.targetRole || "admin",
        title: input.title,
        description: input.description,
        category: input.category || "system",
        referenceLabel: input.referenceLabel ?? null,
        navTarget: input.navTarget || "/admin/appointments",
        isRead: false,
        dedupeKey: input.dedupeKey ?? null,
      })
      .onConflictDoNothing({ target: adminNotificationsTable.dedupeKey })
      .returning();

    if (created && sseBroadcaster) {
      sseBroadcaster({
        type: "admin_notification_created",
        notification: {
          ...created,
          createdAt: created.createdAt.toISOString(),
          readAt: null,
        },
      });
    }
    return created ?? null;
  } catch (err) {
    console.error("[AdminNotificationCenter] Failed to persist notification:", err);
    return null;
  }
}

export async function listAdminNotifications(targetRole = "admin", limit = 30) {
  await ensureAdminNotificationsTable();
  const [rows, countRows] = await Promise.all([
    db
      .select()
      .from(adminNotificationsTable)
      .where(eq(adminNotificationsTable.targetRole, targetRole))
      .orderBy(desc(adminNotificationsTable.createdAt))
      .limit(limit),
    db
      .select({ unreadCount: sql<number>`count(*)::int` })
      .from(adminNotificationsTable)
      .where(
        and(
          eq(adminNotificationsTable.targetRole, targetRole),
          eq(adminNotificationsTable.isRead, false),
        ),
      ),
  ]);

  return {
    notifications: rows.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
      readAt: r.readAt ? r.readAt.toISOString() : null,
    })),
    unreadCount: countRows[0]?.unreadCount ?? 0,
  };
}

export async function markAdminNotificationRead(id: number, targetRole = "admin") {
  await ensureAdminNotificationsTable();
  const [updated] = await db
    .update(adminNotificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(
      and(
        eq(adminNotificationsTable.id, id),
        eq(adminNotificationsTable.targetRole, targetRole),
      ),
    )
    .returning();
  return updated ?? null;
}

export async function markAllAdminNotificationsRead(targetRole = "admin") {
  await ensureAdminNotificationsTable();
  await db
    .update(adminNotificationsTable)
    .set({ isRead: true, readAt: new Date() })
    .where(
      and(
        eq(adminNotificationsTable.targetRole, targetRole),
        eq(adminNotificationsTable.isRead, false),
      ),
    );
  return { success: true };
}
