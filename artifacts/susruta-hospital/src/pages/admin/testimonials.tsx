import React, { useState, useEffect, useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { Button } from "@/components/ui/button";
import {
  Star, Trash2, Search, ChevronLeft, ChevronRight,
  CheckCircle2, EyeOff, Loader2, X, Plus, MessageSquareQuote,
  RefreshCw,
  Pencil,
  MessageSquare,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const PAGE_SIZE = 10;

function DeleteTestimonialModal({
  testimonial,
  onClose,
  onConfirm,
}: {
  testimonial: any;
  onClose: () => void;
  onConfirm: (id: number) => void;
}) {
  return (

  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
    <div className="relative bg-white rounded-2xl border border-border shadow-2xl w-full max-w-sm overflow-hidden p-6">

      {/* Close Button */}
      <button
        type="button"
        onClick={onClose}
        className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
        aria-label="Close"
        title="Close"
      >
        <X size={18} />
      </button>

      {/* Header */}
      <div className="flex items-center gap-3 text-red-600 mb-3 pr-8">
        <div className="p-3 bg-red-100 rounded-2xl">
          <Trash2 size={22} />
        </div>

        <div>
          <h3 className="font-bold text-base text-foreground">
            Delete Testimonial
          </h3>
          <p className="text-xs text-muted-foreground">
            This action cannot be undone.
          </p>
        </div>
      </div>

      {/* Message */}
      <p className="text-xs text-muted-foreground leading-relaxed my-4">
        Are you sure you want to delete the testimonial from{" "}
        <span className="font-bold text-foreground">
          {testimonial.patientName}
        </span>
        ?
      </p>

      {/* Actions */}
      <div className="flex gap-2 justify-end mt-6">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2.5 rounded-xl border border-border text-xs font-semibold text-muted-foreground hover:bg-muted transition-colors cursor-pointer"
        >
          Cancel
        </button>

        <button
          type="button"
          onClick={() => onConfirm(testimonial.id)}
          className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-colors shadow-sm cursor-pointer"
        >
          Delete
        </button>
      </div>
    </div>
  </div>

  );
}

type TestimonialForm = {
  patientName: string;
  patientLocation: string;
  content: string;
  contentTe: string;
  rating: number;
  isPublished: boolean;
};

const defaultForm: TestimonialForm = {
  patientName: "",
  patientLocation: "",
  content: "",
  contentTe: "",
  rating: 5,
  isPublished: true,
};

export default function AdminTestimonials() {
  const queryClient = useQueryClient();
  const [testimonials, setTestimonials] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [deletingTestimonial, setDeletingTestimonial] = useState<any | null>(null);

  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [form, setForm] = useState<TestimonialForm>(defaultForm);

  // Search & Filter & Pagination states
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "published" | "unpublished">("all");
  const [currentPage, setCurrentPage] = useState(1);

  const loadTestimonials = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch(`${BASE}/api/testimonials/all`, { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setTestimonials(Array.isArray(data) ? data : []);
      }
    } catch (e) {
      console.error("Failed to load testimonials:", e);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTestimonials();
  }, [loadTestimonials]);

  const cancelForm = () => {
    setIsAdding(false);
    setEditingId(null);
    setForm(defaultForm);
  };

  const startEdit = (t: any) => {
    setEditingId(t.id);
    setForm({
      patientName: t.patientName || "",
      patientLocation: t.patientLocation || "",
      content: t.content || "",
      contentTe: t.contentTe || "",
      rating: Number(t.rating) || 5,
      isPublished: Boolean(t.isPublished),
    });
    setIsAdding(true);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isAdding) cancelForm();
        if (deletingTestimonial) setDeletingTestimonial(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isAdding, deletingTestimonial]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const url = editingId ? `${BASE}/api/testimonials/${editingId}` : `${BASE}/api/testimonials`;
      const method = editingId ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (res.ok) {
        cancelForm();
        await loadTestimonials();
        await queryClient.invalidateQueries({ queryKey: ["/api/testimonials"] });
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.message || "Failed to save testimonial.");
      }
    } catch (e) {
      console.error("Failed to save testimonial:", e);
    } finally {
      setIsSaving(false);
    }
  };

  const confirmDelete = async (id: number) => {
    try {
      const res = await fetch(`${BASE}/api/testimonials/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (res.ok) {
        setTestimonials((prev) => prev.filter((t) => t.id !== id));
        setDeletingTestimonial(null);
        await queryClient.invalidateQueries({ queryKey: ["/api/testimonials"] });
      }
    } catch (e) {
      console.error("Failed to delete testimonial:", e);
    }
  };

  const togglePublish = async (id: number, currentStatus: boolean) => {
    try {
      const res = await fetch(`${BASE}/api/testimonials/${id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublished: !currentStatus }),
      });
      if (res.ok) {
        setTestimonials((prev) =>
          prev.map((t) => (t.id === id ? { ...t, isPublished: !currentStatus } : t))
        );
        await queryClient.invalidateQueries({ queryKey: ["/api/testimonials"] });
      }
    } catch (e) {
      console.error("Failed to toggle publish status:", e);
    }
  };

  const { toast } = useToast();
  const [testimonialsEnabled, setTestimonialsEnabled] = useState<boolean>(true);
  const [loadingSectionToggle, setLoadingSectionToggle] = useState<boolean>(true);
  const [savingSectionToggle, setSavingSectionToggle] = useState<boolean>(false);

  useEffect(() => {
    fetch(`${BASE}/api/admin/settings`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data && typeof data.testimonialsEnabled === "boolean") {
          setTestimonialsEnabled(data.testimonialsEnabled);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingSectionToggle(false));
  }, []);

  const handleToggleTestimonialsSection = async () => {
    if (savingSectionToggle) return;
    const prev = testimonialsEnabled;
    const next = !prev;
    setTestimonialsEnabled(next);
    setSavingSectionToggle(true);
    try {
      const res = await fetch(`${BASE}/api/admin/settings`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ testimonialsEnabled: next }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || "Failed to update setting");
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/admin/settings"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
      toast({
        title: `Testimonials section ${next ? "enabled" : "disabled"}`,
      });
    } catch (err: any) {
      setTestimonialsEnabled(prev);
      toast({
        title: "Failed to update Testimonials section",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSavingSectionToggle(false);
    }
  };

  // Stats
  const publishedCount = useMemo(
    () => testimonials.filter((t) => t.isPublished).length,
    [testimonials]
  );
  const unpublishedCount = testimonials.length - publishedCount;

  // Filtered testimonials
  const filteredTestimonials = useMemo(() => {
    return testimonials.filter((t) => {
      if (statusFilter === "published" && !t.isPublished) return false;
      if (statusFilter === "unpublished" && t.isPublished) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = t.patientName?.toLowerCase().includes(q);
        const matchLoc = t.patientLocation?.toLowerCase().includes(q);
        const matchContent = t.content?.toLowerCase().includes(q);
        const matchTe = t.contentTe?.toLowerCase().includes(q);
        if (!matchName && !matchLoc && !matchContent && !matchTe) return false;
      }
      return true;
    });
  }, [testimonials, searchQuery, statusFilter]);

  // Reset to page 1 on filter/search change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, statusFilter]);

  // Pagination calculations (10 items per page)
  const totalItems = filteredTestimonials.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const currentPageClamped = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = totalItems === 0 ? 0 : (currentPageClamped - 1) * PAGE_SIZE;
  const endIndex = Math.min(startIndex + PAGE_SIZE, totalItems);
  const paginatedTestimonials = filteredTestimonials.slice(
    startIndex,
    startIndex + PAGE_SIZE
  );

  return (
    <AdminLayout>
      {deletingTestimonial && (
        <DeleteTestimonialModal
          testimonial={deletingTestimonial}
          onClose={() => setDeletingTestimonial(null)}
          onConfirm={confirmDelete}
        />
      )}

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-sans font-bold text-foreground">Testimonials</h1>
          <p className="text-muted-foreground text-sm mt-0.5">
            Manage patient reviews shown on the website.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={loadTestimonials}
            disabled={isLoading}
            className="p-2.5 rounded-xl border border-border text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer transition-colors disabled:opacity-50"
            title="Refresh testimonials"
          >
            <RefreshCw size={15} className={isLoading ? "animate-spin text-[#D95B2F]" : ""} />
          </button>
          
          <Button
            className="bg-[#D95B2F] hover:bg-[#C84F27] text-white flex items-center gap-1.5 shadow-sm"
            onClick={() => {
              setEditingId(null);
              setForm(defaultForm);
              setIsAdding(true);
            }}
          >
            <Plus size={15} /> Add New
          </Button>

        </div>
      </div>

      {/* Add / Edit Form Modal Popup */}
      {isAdding && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget) cancelForm();
          }}
        >
          <div className="bg-white rounded-2xl md:rounded-3xl border border-border shadow-2xl w-full max-w-4xl max-h-[92vh] overflow-y-auto p-6 sm:p-8 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-start justify-between mb-5">
              <div>
                <h2 className="font-bold text-lg text-foreground">
                  {editingId ? `Edit Testimonial (#${editingId})` : "Add Testimonial"}
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {editingId
                    ? "Update the details and translation for this review."
                    : "Add a new patient experience to be shown in the reviews section."}
                </p>
              </div>
              <button
                type="button"
                onClick={cancelForm}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                title="Close"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">
                    Patient Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    required
                    placeholder="e.g. John Doe"
                    className="w-full px-4 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all"
                    value={form.patientName}
                    onChange={(e) => setForm({ ...form, patientName: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">
                    Location or Department <span className="text-muted-foreground font-normal">(Optional)</span>
                  </label>
                  <input
                    placeholder="e.g. Tirupati"
                    className="w-full px-4 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all"
                    value={form.patientLocation}
                    onChange={(e) => setForm({ ...form, patientLocation: e.target.value })}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1.5">
                  Write a Review (English) <span className="text-red-500">*</span>
                </label>
                <textarea
                  required
                  placeholder="Write the patient's review..."
                  className="w-full px-4 py-2.5 border border-border rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all"
                  rows={3}
                  value={form.content}
                  onChange={(e) => setForm({ ...form, content: e.target.value })}
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1.5">
                  Write a Review (Telugu Translation) <span className="text-muted-foreground font-normal">(Optional)</span>
                </label>
                <textarea
                  placeholder="అభిప్రాయాన్ని రాయండి తెలుగులో..."
                  className="w-full px-4 py-2.5 border border-border rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all"
                  rows={3}
                  value={form.contentTe}
                  onChange={(e) => setForm({ ...form, contentTe: e.target.value })}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-3">
                <div className="flex items-center gap-6">
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-semibold text-foreground">Rating:</label>
                    <select
                      className="px-3 py-1.5 border border-border rounded-xl text-sm bg-white font-medium focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 cursor-pointer"
                      value={form.rating}
                      onChange={(e) => setForm({ ...form, rating: Number(e.target.value) })}
                    >
                      {[5, 4, 3, 2, 1].map((n) => (
                        <option key={n} value={n}>
                          {n} Stars {"★".repeat(n)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer select-none">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded text-[#1a3d2b] focus:ring-[#1a3d2b] accent-[#1a3d2b]"
                      checked={form.isPublished}
                      onChange={(e) => setForm({ ...form, isPublished: e.target.checked })}
                    />
                    <span>Publish Immediately</span>
                  </label>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={cancelForm}
                    className="px-5 py-3 border border-border text-xs font-semibold rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <Button
                    className="bg-[#D95B2F] hover:bg-[#C84F27] text-white shadow-sm text-xs font-bold px-6 py-2.5 rounded-xl cursor-pointer"
                    type="submit"
                    disabled={isSaving}
                  >
                    {isSaving ? (
                      <>
                        <Loader2 size={14} className="animate-spin mr-1.5" /> Saving…
                      </>
                    ) : editingId ? (
                      "Update"
                    ) : (
                      "Save"
                    )}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Show Testimonials Section Toggle Card */}
      <div className="bg-white rounded-2xl border border-border shadow-xs px-4 py-3.5 mb-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-bold text-foreground">
                Show Testimonials Section
              </span>
              
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              Display patient reviews on the public website.
            </p>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={testimonialsEnabled}
          aria-label="Show Testimonials Section"
          disabled={loadingSectionToggle || savingSectionToggle}
          onClick={handleToggleTestimonialsSection}
          className={cn(
            "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60",
            testimonialsEnabled ? "bg-emerald-600" : "bg-gray-300"
          )}
        >
          <span
            className={cn(
              "inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform",
              testimonialsEnabled ? "translate-x-5" : "translate-x-0.5"
            )}
          />
        </button>
      </div>

      {/* Filter and Search Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 mb-4">
        {/* Search */}
        <div className="relative flex-1 max-w-md">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search patient, location, or review..."
            className="w-full pl-10 pr-9 py-2.5 border border-border rounded-xl text-xs sm:text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] transition-all shadow-sm"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 cursor-pointer"
              title="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center gap-1 bg-muted/40 p-1 rounded-xl border border-border self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setStatusFilter("all")}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
              statusFilter === "all"
                ? "bg-white text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            All ({testimonials.length})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("published")}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
              statusFilter === "published"
                ? "bg-white text-emerald-700 shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Published ({publishedCount})
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter("unpublished")}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer",
              statusFilter === "unpublished"
                ? "bg-white text-amber-700 shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            Unpublished ({unpublishedCount})
          </button>
        </div>
      </div>

      {/* Testimonials List / Table View */}
      {isLoading ? (
        <div className="bg-white rounded-2xl border border-border p-12 text-center text-muted-foreground flex items-center justify-center gap-2 shadow-sm">
          <Loader2 size={18} className="animate-spin text-[#D95B2F]" />
          <span className="text-sm font-medium">Loading testimonials…</span>
        </div>
      ) : totalItems === 0 ? (
        <div className="bg-white rounded-2xl border border-border p-12 text-center text-muted-foreground shadow-sm">
          <MessageSquareQuote size={40} className="mx-auto mb-3 opacity-25" />
          <p className="font-semibold text-base text-foreground">
            {searchQuery || statusFilter !== "all"
              ? "No testimonials match your filter"
              : "No testimonials found"}
          </p>
          <p className="text-xs text-muted-foreground mt-1">
            {searchQuery || statusFilter !== "all"
              ? "Try adjusting your search terms or filter selection."
              : 'Click "Add New" above to add the first patient testimonial.'}
          </p>
          {(searchQuery || statusFilter !== "all") && (
            <button
              onClick={() => {
                setSearchQuery("");
                setStatusFilter("all");
              }}
              className="mt-4 px-4 py-2 text-xs font-bold text-[#D95B2F] border border-[#D95B2F]/30 rounded-xl hover:bg-[#D95B2F]/5 transition-colors cursor-pointer"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : (
        <div
          className={cn(
            "bg-white rounded-2xl border border-border overflow-hidden shadow-xs flex flex-col",
            totalItems > PAGE_SIZE && "min-h-[580px]"
          )}
        >
          <div className="flex-1 overflow-x-auto">
            <table className="w-full min-w-[1000px] text-sm text-left border-collapse">
              <colgroup>
                {/* # */}
                <col style={{ width: "60px" }} />

                {/* Patient */}
                <col style={{ width: "170px" }} />

                {/* Rating */}
                <col style={{ width: "160px" }} />

                {/* Review Content */}
                <col />

                {/* Status */}
                <col style={{ width: "150px" }} />

                {/* Actions */}
                <col style={{ width: "210px" }} />
              </colgroup>

              {/* ==================== HEADER ==================== */}
              <thead>
                <tr className="border-b border-border/70 bg-[#f8faf9]">
                  {/* # */}
                  <th className="px-5 py-4 text-left font-bold text-[#1a3d2b] text-sm">
                    #
                  </th>

                  {/* Patient */}
                  <th className="px-5 py-4 text-left font-bold text-[#1a3d2b] text-sm">
                    Patient
                  </th>

                  {/* Rating */}
                  <th className="px-5 py-4 text-left font-bold text-[#1a3d2b] text-sm">
                    Rating
                  </th>

                  {/* Review */}
                  <th className="px-5 py-4 text-left font-bold text-[#1a3d2b] text-sm">
                    Review Content
                  </th>

                  {/* Status */}
                  <th className="px-5 py-4 text-left font-bold text-[#1a3d2b] text-sm">
                    Status
                  </th>

                  {/* Actions */}
                  <th className="px-5 py-4 text-left font-bold text-[#1a3d2b] text-sm">
                    Actions
                  </th>
                </tr>
              </thead>

              {/* ==================== BODY ==================== */}
              <tbody className="divide-y divide-border/60 bg-white">
                {paginatedTestimonials.map((t, idx) => {
                  const rowNum = startIndex + idx + 1;

                  return (
                    <tr
                      key={t.id}
                      className="transition-colors hover:bg-slate-50/50"
                    >
                      {/* ==================== # ==================== */}
                      <td className="px-5 py-4.5 text-left align-middle font-bold text-sm text-foreground">
                        {rowNum}
                      </td>

                      {/* ==================== PATIENT ==================== */}
                      <td className="px-5 py-4.5 text-left align-middle">
                        <span className="font-bold text-foreground text-sm">
                          {t.patientName}
                        </span>
                      </td>

                      {/* ==================== RATING ==================== */}
                      <td className="px-5 py-4.5 text-left align-middle">
                        <div className="flex items-center gap-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-0.5">
                            {[...Array(5)].map((_, i) => (
                              <Star
                                key={i}
                                size={16}
                                className={
                                  i < (t.rating || 5)
                                    ? "fill-amber-400 text-amber-400"
                                    : "fill-gray-200 text-gray-200"
                                }
                              />
                            ))}
                          </div>

                          <span className="text-sm font-bold text-amber-700">
                            {(Number(t.rating) || 5).toFixed(1)}
                          </span>
                        </div>
                      </td>

                      {/* ==================== REVIEW CONTENT ==================== */}
                      <td className="px-5 py-4.5 text-left align-middle">
                        <div className="max-w-xl">
                          <p
                            className={cn(
                              "text-sm text-foreground font-normal leading-relaxed",
                              "break-words"
                            )}
                            title={t.content}
                          >
                            {t.content}
                          </p>

                          {t.contentTe && (
                            <p
                              className="text-xs text-muted-foreground mt-1 italic pl-2 border-l-2 border-[#1a3d2b]/25"
                              title={t.contentTe}
                            >
                              "{t.contentTe}"
                            </p>
                          )}
                        </div>
                      </td>

                      {/* ==================== STATUS ==================== */}
                      <td className="px-5 py-4.5 text-left align-middle">
                        {t.isPublished ? (
                          <span className="inline-flex items-center justify-center px-4 py-1.5 rounded-full text-xs font-semibold bg-[#e8f7ee] text-[#15803d] whitespace-nowrap">
                            Published
                          </span>
                        ) : (
                          <span className="inline-flex items-center justify-center px-4 py-1.5 rounded-full text-xs font-semibold bg-[#fff1e6] text-[#c2410c] whitespace-nowrap">
                            Unpublished
                          </span>
                        )}
                      </td>

                      {/* ==================== ACTIONS ==================== */} 
                      <td className="px-5 py-4 align-middle">
                        <div className="flex items-center justify-start gap-3 whitespace-nowrap">
                          {/* Publish / Unpublish */}
                          <button
                            type="button"
                            onClick={() => togglePublish(t.id, t.isPublished)}
                            className={cn(
                              "w-27 h-9 flex items-center justify-center",
                              "rounded-lg text-xs font-bold",
                              "transition-all cursor-pointer whitespace-nowrap",
                              "shrink-0",

                              t.isPublished
                                ? "bg-white border border-gray-300 text-foreground hover:bg-gray-50 shadow-xs"
                                : "bg-[#059669] hover:bg-[#047857] text-white shadow-xs"
                            )}
                          >
                            {t.isPublished ? "Unpublish" : "Publish"}
                          </button>

                          {/* Edit */}
                          <button
                            type="button"
                            onClick={() => startEdit(t)}
                            className="
                              w-[36px] h-[36px]
                              flex items-center justify-center
                              rounded-lg
                              border border-gray-300
                              hover:border-gray-400
                              bg-white
                              text-gray-700
                              hover:bg-gray-50
                              transition-colors
                              cursor-pointer
                              shrink-0
                              shadow-xs
                            "
                            title="Edit review"
                          >
                            <Pencil size={16} />
                          </button>

                          {/* Delete */}
                          <button
                            type="button"
                            onClick={() => setDeletingTestimonial(t)}
                            className="
                              w-[36px] h-[36px]
                              flex items-center justify-center
                              rounded-lg
                              border border-red-200
                              hover:border-red-300
                              bg-white
                              text-red-500
                              hover:bg-red-50
                              transition-colors
                              cursor-pointer
                              shrink-0
                              shadow-xs
                            "
                            title="Delete review"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* ==================== PAGINATION ==================== */}
          <AdminPagination
            currentPage={currentPageClamped}
            totalItems={totalItems}
            pageSize={PAGE_SIZE}
            onPageChange={setCurrentPage}
            itemLabel="testimonials"
          />
        </div>

      )}
    </AdminLayout>
  );
}
