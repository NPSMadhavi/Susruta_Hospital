import { useState, useEffect, useRef } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Image as ImageIcon, Upload, Trash2, Eye, EyeOff, Loader2, Plus } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

interface GalleryItem {
  id: number;
  imageUrl: string;
  displayOrder: number;
  isPublished: boolean;
  createdAt: string;
}

export default function AdminGallery() {
  const { toast } = useToast();
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletingItem, setDeletingItem] = useState<GalleryItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const fetchGallery = async () => {
    try {
      setLoading(true);
      const res = await fetch(`${BASE}/api/gallery/all`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load gallery");
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err.message || "Failed to load gallery");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchGallery();
  }, []);

  const handleUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    setUploading(true);
    setError(null);

    try {
      for (const file of files) {
        if (!file.type.startsWith("image/")) {
          throw new Error(`"${file.name}" is not a valid image file.`);
        }

        const urlRes = await fetch(`${BASE}/api/storage/uploads/request-url`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: file.name,
            size: file.size,
            contentType: file.type,
          }),
        });

        if (!urlRes.ok) {
          const errData = await urlRes.json().catch(() => ({}));
          throw new Error(errData.message || `Upload request failed (${urlRes.status})`);
        }

        const { uploadURL, objectPath } = await urlRes.json();

        const putRes = await fetch(uploadURL, {
          method: "PUT",
          headers: { "Content-Type": file.type },
          body: file,
        });

        if (!putRes.ok) {
          throw new Error(`Failed to upload "${file.name}"`);
        }

        const imageUrl = `${BASE}/api/storage${objectPath}`;
        const createRes = await fetch(`${BASE}/api/gallery`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageUrl,
            isPublished: true,
          }),
        });

        if (!createRes.ok) {
          const errData = await createRes.json().catch(() => ({}));
          throw new Error(errData.message || `Failed to save "${file.name}" to gallery`);
        }
      }

      if (fileInputRef.current) fileInputRef.current.value = "";
      await fetchGallery();
    } catch (err: any) {
      setError(err.message || "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const togglePublished = async (item: GalleryItem) => {
    try {
      const res = await fetch(`${BASE}/api/gallery/${item.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublished: !item.isPublished }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      setItems((prev) =>
        prev.map((g) => (g.id === item.id ? { ...g, isPublished: !g.isPublished } : g))
      );
    } catch (err: any) {
      setError(err.message || "Failed to update status");
    }
  };

  const confirmDeleteItem = async () => {
    if (!deletingItem || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch(`${BASE}/api/gallery/${deletingItem.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to delete image");
      setItems((prev) => prev.filter((g) => g.id !== deletingItem.id));
      setDeletingItem(null);
      toast({ title: "Gallery image deleted." });
    } catch (err: any) {
      setError(err.message || "Failed to delete image");
      toast({
        title: "Failed to delete image",
        description: err.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AdminLayout title="Gallery">
      <div className="space-y-6">
        {/* Upload Card */}
        <div className="bg-white rounded-2xl border border-[#E5E0D5] p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-[#2C3E2D]">Upload Hospital Images</h2>
              <p className="text-xs text-[#6B7268] mt-0.5">
                Select one or multiple images to display on the hospital page.
              </p>
            </div>

            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleUploadFiles}
                className="hidden"
                id="gallery-upload-input"
              />
              <label
                htmlFor="gallery-upload-input"
                className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium text-white transition cursor-pointer ${
                  uploading
                    ? "bg-[#2E5A36]/60 pointer-events-none"
                    : "bg-[#2E5A36] hover:bg-[#23472A]"
                }`}
              >
                {uploading ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    Uploading...
                  </>
                ) : (
                  <>
                    <Plus size={16} />
                    Upload Images
                  </>
                )}
              </label>
            </div>
          </div>

          {error && (
            <p className="mt-3 text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </p>
          )}
        </div>

        {/* Gallery Grid */}
        <div className="bg-white rounded-2xl border border-[#E5E0D5] p-6 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-[#2C3E2D] flex items-center gap-2">
              <ImageIcon size={20} />
              Hospital Images ({items.length})
            </h2>
          </div>

          {loading ? (
            <div className="py-12 flex items-center justify-center text-[#6B7268]">
              <Loader2 size={24} className="animate-spin mr-2" />
              Loading gallery...
            </div>
          ) : items.length === 0 ? (
            <label
              htmlFor="gallery-upload-input"
              className="block py-12 text-center text-[#6B7268] border-2 border-dashed border-[#E5E0D5] rounded-xl cursor-pointer hover:border-[#2E5A36]/50 transition"
            >
              <Upload size={32} className="mx-auto mb-2 opacity-50" />
              <p className="text-sm font-medium">No hospital images uploaded yet.</p>
              <p className="text-xs mt-1">
                Click here or use "Upload Images" above to add multiple images.
              </p>
            </label>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="group rounded-xl border border-[#E5E0D5] overflow-hidden bg-[#FAF8F4] flex flex-col"
                >
                  <div className="relative h-52 bg-[#E8E4DA] overflow-hidden">
                    <img
                      src={item.imageUrl}
                      alt="Hospital image"
                      className="w-full h-full object-cover"
                    />
                    {!item.isPublished && (
                      <span className="absolute top-2 left-2 px-2.5 py-0.5 rounded-full text-xs font-medium bg-black/70 text-white">
                        Hidden
                      </span>
                    )}
                    <div className="absolute top-2 right-2 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => togglePublished(item)}
                        title={item.isPublished ? "Hide from hospital images" : "Show on hospital images"}
                        className="p-1.5 rounded-lg bg-white/90 text-[#2C3E2D] hover:bg-white shadow-sm transition"
                      >
                        {item.isPublished ? <Eye size={16} /> : <EyeOff size={16} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingItem(item)}
                        title="Delete image"
                        className="p-1.5 rounded-lg bg-white/90 text-red-600 hover:bg-white shadow-sm transition cursor-pointer"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Delete Confirmation Popup */}
      <Dialog open={!!deletingItem} onOpenChange={(open) => !open && !deleting && setDeletingItem(null)}>
        <DialogContent className="max-w-sm rounded-2xl bg-white p-6 border border-[#E5E0D5] shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3 text-red-600">
              <div className="p-3 bg-red-100 rounded-2xl shrink-0">
                <Trash2 size={20} />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-[#1F2D22]" style={{ fontFamily: "'DM Sans', sans-serif" }}>
                  Delete Hospital Image
                </DialogTitle>
                <DialogDescription className="text-xs text-[#6B7268] mt-0.5">
                  This action cannot be undone.
                </DialogDescription>
              </div>
            </div>

            <p className="text-xs text-[#5C665E] leading-relaxed">
              Are you sure you want to remove this image from the hospital images?
            </p>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeletingItem(null)}
                className="px-4 py-2 rounded-xl border border-[#E2DDD2] text-xs font-semibold text-[#5C665E] hover:bg-[#FAF8F4] transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={confirmDeleteItem}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deleting ? <Loader2 size={14} className="animate-spin" /> : ""}
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}
