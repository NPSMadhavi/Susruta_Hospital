import { useState, useEffect, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { RefreshCw, Search, Loader2, ScrollText, ArrowRight } from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const PAGE_SIZE = 20;

const PORTAL_OPTIONS = [
  { value: "all", label: "All Portals" },
  { value: "Landing Page", label: "Landing Page" },
  { value: "Patient Portal", label: "Patient Portal" },
  { value: "Admin Portal", label: "Admin Portal" },
  { value: "In-House Admin Portal", label: "In-House Admin Portal" },
  { value: "Doctor Portal", label: "Doctor Portal" },
  { value: "Queue Display Portal", label: "Queue Display Portal" },
  { value: "System", label: "System" },
];

interface AuditLogItem {
  id: number;
  action: string;
  module: string;
  portal: string;
  actorId: number | null;
  actorName: string | null;
  actorRole: string | null;
  targetType: string;
  targetId: number | null;
  entityLabel: string | null;
  status: string;
  changes: Record<string, { old: any; new: any }>;
  details: Record<string, any>;
  ipAddress: string | null;
  createdAt: string;
}

function formatIst(iso: string): string {
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

function formatValue(val: any): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export default function AdminAuditLogs() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [portalFilter, setPortalFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchLogs = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({
        page: String(page),
        limit: String(PAGE_SIZE),
      });
      if (debouncedSearch.trim()) params.set("q", debouncedSearch.trim());
      if (portalFilter !== "all") params.set("portal", portalFilter);

      const res = await fetch(`${BASE}/api/admin/audit-logs?${params.toString()}`, {
        credentials: "include",
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || "Failed to load audit logs");
      }
      const data = await res.json();
      setLogs(Array.isArray(data.logs) ? data.logs : []);
      setTotal(Number(data.total) || 0);
    } catch (err: any) {
      setError(err?.message || "Failed to load audit logs");
    } finally {
      setLoading(false);
    }
  }, [page, debouncedSearch, portalFilter]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const changedEntries = selectedLog?.changes ? Object.entries(selectedLog.changes) : [];

  return (
    <AdminLayout title="Audit Logs">
      <div className="space-y-4">
        {/* Header Bar: Title + Refresh */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold text-[#1F2D22] tracking-tight">Audit Logs</h1>
          </div>

          <button
            type="button"
            onClick={fetchLogs}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E2DDD2] bg-white text-xs font-semibold text-[#2C3E2D] hover:bg-[#FAF8F4] transition shadow-xs disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>

        {/* Search & Portal Filter */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1 max-w-md">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8C938B]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by action, record, or actor..."
              className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-[#E2DDD2] bg-white text-sm text-[#1F2D22] placeholder:text-[#8C938B] focus:outline-none focus:ring-2 focus:ring-[#2E5A36]/20 focus:border-[#2E5A36]"
            />
          </div>

          <select
            value={portalFilter}
            onChange={(e) => {
              setPortalFilter(e.target.value);
              setPage(1);
            }}
            className="px-3.5 py-2 rounded-xl border border-[#E2DDD2] bg-white text-sm text-[#1F2D22] focus:outline-none focus:ring-2 focus:ring-[#2E5A36]/20 focus:border-[#2E5A36]"
          >
            {PORTAL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {error && (
          <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
            {error}
          </div>
        )}

        {/* Compact List Container */}
        <div className="bg-white rounded-2xl border border-[#E5E0D5] p-3 sm:p-4 shadow-xs space-y-2">
          {loading ? (
            <div className="py-14 flex items-center justify-center text-sm text-[#6B7268]">
              <Loader2 size={20} className="animate-spin mr-2" />
              Loading audit logs...
            </div>
          ) : logs.length === 0 ? (
            <div className="py-14 text-center text-sm text-[#6B7268]">
              <ScrollText size={28} className="mx-auto mb-2 opacity-40" />
              No audit logs found.
            </div>
          ) : (
            logs.map((log) => {
              const affectedRecord =
                log.entityLabel ||
                (log.targetId ? `${log.targetType} #${log.targetId}` : log.targetType);
              const actor = log.actorName || log.actorRole || "System";

              return (
                <button
                  key={log.id}
                  type="button"
                  onClick={() => setSelectedLog(log)}
                  className="w-full text-left px-4 py-3 rounded-xl bg-[#FAF9F6] hover:bg-[#F3EFE6]/70 border border-[#ECE7DC] transition flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 cursor-pointer"
                >
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm min-w-0">
                    <span className="font-bold text-[#1F2D22] tracking-tight">
                      {log.action}
                    </span>
                    {affectedRecord && (
                      <>
                        <span className="text-[#9CA39B]">·</span>
                        <span className="font-medium text-[#2C3E2D] truncate">
                          {affectedRecord}
                        </span>
                      </>
                    )}
                    <span className="text-[#9CA39B]">·</span>
                    <span className="text-[#5C665E]">by {actor}</span>
                    <span className="text-[#9CA39B]">·</span>
                    <span className="text-xs font-medium text-[#2E5A36] bg-[#EBF2EC] px-2 py-0.5 rounded-md">
                      {log.portal}
                    </span>
                    {log.status === "failure" && (
                      <span className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded-md">
                        Failed
                      </span>
                    )}
                  </div>

                  <span className="text-xs text-[#7D857E] shrink-0 font-mono">
                    {formatIst(log.createdAt)}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Server-side Pagination */}
        <AdminPagination
          currentPage={page}
          totalItems={total}
          pageSize={PAGE_SIZE}
          onPageChange={setPage}
          itemLabel="logs"
        />
      </div>

      {/* Log Details Modal */}
      <Dialog open={!!selectedLog} onOpenChange={(open) => !open && setSelectedLog(null)}>
        <DialogContent className="max-w-lg rounded-2xl bg-white p-6 border border-[#E5E0D5] shadow-xl">
          {selectedLog && (
            <div className="space-y-4">
              <div>
                <DialogTitle className="text-base font-bold text-[#1F2D22]">
                  {selectedLog.action}
                </DialogTitle>
                <DialogDescription className="text-xs text-[#6B7268] mt-1">
                  {formatIst(selectedLog.createdAt)} IST · {selectedLog.portal}
                </DialogDescription>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs bg-[#FAF8F4] p-3.5 rounded-xl border border-[#ECE7DC]">
                <div>
                  <span className="text-[#7D857E] block">Affected Record</span>
                  <span className="font-semibold text-[#1F2D22]">
                    {selectedLog.entityLabel ||
                      (selectedLog.targetId
                        ? `${selectedLog.targetType} #${selectedLog.targetId}`
                        : selectedLog.targetType)}
                  </span>
                </div>
                <div>
                  <span className="text-[#7D857E] block">Performed By</span>
                  <span className="font-semibold text-[#1F2D22]">
                    {selectedLog.actorName || "System"}{" "}
                    {selectedLog.actorRole ? `(${selectedLog.actorRole})` : ""}
                  </span>
                </div>
                <div>
                  <span className="text-[#7D857E] block">Module</span>
                  <span className="font-semibold text-[#1F2D22]">{selectedLog.module}</span>
                </div>
                <div>
                  <span className="text-[#7D857E] block">Status</span>
                  <span
                    className={`font-semibold ${
                      selectedLog.status === "failure" ? "text-red-600" : "text-[#2E5A36]"
                    }`}
                  >
                    {selectedLog.status}
                  </span>
                </div>
              </div>

              {/* Old vs New Values */}
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#6B7268] mb-2">
                  Changed Fields
                </h4>
                {changedEntries.length === 0 ? (
                  <p className="text-xs text-[#7D857E] italic">
                    No field-level diff recorded for this event.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {changedEntries.map(([field, diff]) => (
                      <div
                        key={field}
                        className="p-2.5 rounded-xl border border-[#ECE7DC] bg-[#FAF9F6] text-xs"
                      >
                        <div className="font-semibold text-[#2C3E2D] mb-1">{field}</div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-red-50 text-red-700 line-through break-all">
                            {formatValue(diff?.old)}
                          </span>
                          <ArrowRight size={12} className="text-[#8C938B] shrink-0" />
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 font-medium break-all">
                            {formatValue(diff?.new)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {selectedLog.details && Object.keys(selectedLog.details).length > 0 && (
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#6B7268] mb-1.5">
                    Details
                  </h4>
                  <pre className="text-[11px] bg-[#FAF8F4] border border-[#ECE7DC] rounded-xl p-3 overflow-x-auto text-[#2C3E2D]">
                    {JSON.stringify(selectedLog.details, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
}
