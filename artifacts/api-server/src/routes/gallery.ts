import { Router } from "express";
import { db, pool, galleryTable } from "@workspace/db";
import { eq, and, asc } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";

const router = Router();

let tableReadyPromise: Promise<void> | null = null;

function ensureGalleryTable(): Promise<void> {
  if (!tableReadyPromise) {
    tableReadyPromise = pool
      .query(`
        CREATE TABLE IF NOT EXISTS gallery (
          id SERIAL PRIMARY KEY,
          title VARCHAR(255),
          image_url TEXT NOT NULL,
          display_order INTEGER NOT NULL DEFAULT 0,
          is_published BOOLEAN NOT NULL DEFAULT true,
          delete_column INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        );
      `)
      .then(() => undefined)
      .catch((err) => {
        tableReadyPromise = null;
        throw err;
      });
  }
  return tableReadyPromise;
}

const normalizeImageUrl = (url: string) =>
  url.replace(/\/api\/objects\//, "/api/storage/objects/");

// Public: list published gallery images
router.get("/", async (_req, res) => {
  try {
    await ensureGalleryTable();
    const items = await db
      .select()
      .from(galleryTable)
      .where(and(eq(galleryTable.isPublished, true), eq(galleryTable.deleteColumn, 0)))
      .orderBy(asc(galleryTable.displayOrder), asc(galleryTable.createdAt));

    res.json(
      items.map((item) => ({
        ...item,
        imageUrl: normalizeImageUrl(item.imageUrl),
        createdAt: item.createdAt.toISOString(),
      }))
    );
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to load gallery" });
  }
});

// Admin: list all non-deleted gallery images
router.get("/all", requireAdmin, async (_req, res) => {
  try {
    await ensureGalleryTable();
    const items = await db
      .select()
      .from(galleryTable)
      .where(eq(galleryTable.deleteColumn, 0))
      .orderBy(asc(galleryTable.displayOrder), asc(galleryTable.createdAt));

    res.json(
      items.map((item) => ({
        ...item,
        imageUrl: normalizeImageUrl(item.imageUrl),
        createdAt: item.createdAt.toISOString(),
      }))
    );
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to load gallery" });
  }
});

// Admin: create gallery image
router.post("/", requireAdmin, async (req, res) => {
  try {
    await ensureGalleryTable();
    const { title, imageUrl, displayOrder, isPublished } = req.body;
    if (!imageUrl || typeof imageUrl !== "string") {
      res.status(400).json({ error: "missing_fields", message: "imageUrl is required" });
      return;
    }

    const [item] = await db
      .insert(galleryTable)
      .values({
        title: title ? String(title).trim() : null,
        imageUrl: imageUrl.trim(),
        displayOrder: Number.isFinite(Number(displayOrder)) ? Number(displayOrder) : 0,
        isPublished: isPublished ?? true,
        deleteColumn: 0,
      })
      .returning();

    res.status(201).json({ ...item, createdAt: item.createdAt.toISOString() });
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to save gallery image" });
  }
});

// Admin: update gallery image
router.patch("/:id", requireAdmin, async (req, res) => {
  try {
    await ensureGalleryTable();
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "invalid_id", message: "Invalid gallery ID" });
      return;
    }

    const { title, isPublished, displayOrder } = req.body;
    const updates: Partial<typeof galleryTable.$inferInsert> = {};
    if (title !== undefined) updates.title = title ? String(title).trim() : null;
    if (isPublished !== undefined) updates.isPublished = Boolean(isPublished);
    if (displayOrder !== undefined && Number.isFinite(Number(displayOrder))) {
      updates.displayOrder = Number(displayOrder);
    }

    const [updated] = await db
      .update(galleryTable)
      .set(updates)
      .where(and(eq(galleryTable.id, id), eq(galleryTable.deleteColumn, 0)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: "not_found", message: "Gallery item not found" });
      return;
    }

    res.json({ ...updated, createdAt: updated.createdAt.toISOString() });
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to update gallery image" });
  }
});

// Admin: soft-delete gallery image
router.delete("/:id", requireAdmin, async (req, res) => {
  try {
    await ensureGalleryTable();
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) {
      res.status(400).json({ error: "invalid_id", message: "Invalid gallery ID" });
      return;
    }

    const [deleted] = await db
      .update(galleryTable)
      .set({ deleteColumn: 1 })
      .where(and(eq(galleryTable.id, id), eq(galleryTable.deleteColumn, 0)))
      .returning();

    if (!deleted) {
      res.status(404).json({ error: "not_found", message: "Gallery item not found" });
      return;
    }

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: "server_error", message: err?.message || "Failed to delete gallery image" });
  }
});

export default router;
