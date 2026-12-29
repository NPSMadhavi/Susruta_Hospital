import { useState, useEffect, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { AdminPagination } from "@/components/admin/AdminPagination";
import {
  RefreshCw,
  Search,
  Loader2,
  ScrollText,
  ChevronDown,
  ChevronUp,
  Calendar,
  CheckCircle2,
  XCircle,
} from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const PAGE_SIZE = 20;

const PORTAL_OPTIONS = [
  { value: "all", label: "All Portals" },
  { value: "Admin Portal", label: "Admin Portal" },
  { value: "Patient Portal", label: "Patient Portal" },
  { value: "Doctor Portal", label: "Doctor Portal" },
  { value: "Public / System", label: "Public / System" },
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

const EXACT_ACTION_MAP: Record<string, string> = {
  APPOINTMENTS_CANCEL_UPDATED: "Appointment Cancelled",
  APPOINTMENTS_RESCHEDULE_UPDATED: "Appointment Rescheduled",
  APPOINTMENTS_CONFIRM_UPDATED: "Appointment Confirmed",
  APPOINTMENTS_CREATED: "Offline Appointment Booked",
  PATIENT_AUTH_LOGIN_CREATED: "Patient Logged In",
  PATIENT_LOGOUT_CREATED: "Patient Logged Out",
  PATIENT_REGISTER_CREATED: "Patient Registered",
  "ONLINE-APPOINTMENTS_CREATED": "Online Appointment Booked",
  "ONLINE-APPOINTMENTS_NEXT-NOTIFY-ACK_CREATED": "Online Appointment Notification Acknowledged",
  "ONLINE-APPOINTMENTS_ADMIN_NEXT-NOTIFY_CREATED": "Online Appointment Notification Sent",
  "ONLINE-APPOINTMENTS_ADMIN_COMPLETE_CREATED": "Online Appointment Completed",
  "ONLINE-APPOINTMENTS_ADMIN_CANCEL_CREATED": "Online Appointment Cancelled",
  "ADMIN_PUSH-NOTIFICATIONS_ESTIMATE_CREATED": "Push Notification Campaign Created",
  "ADMIN_PUSH-NOTIFICATIONS_SEND_CREATED": "Push Notification Sent",
  ADMIN_LOGIN_CREATED: "Admin Logged In",
  ADMIN_LOGOUT_CREATED: "Admin Logged Out",
  DOCTOR_LOGIN_CREATED: "Doctor Logged In",
  DOCTOR_LOGOUT_CREATED: "Doctor Logged Out",
  PRESCRIPTION_CREATED: "Prescription Created",
  PRESCRIPTION_UPLOADED: "Prescription Uploaded",
};

function titleCase(str: string): string {
  return str
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function formatReadableAction(action: string): string {
  const key = (action || "").trim().toUpperCase();
  if (!key) return "System Activity";
  if (EXACT_ACTION_MAP[key]) return EXACT_ACTION_MAP[key];

  // Clean up technical middleware patterns like MODULE_SUBACTION_CREATED
  let cleaned = key
    .replace(/^ADMIN_/, "")
    .replace(/^ONLINE-APPOINTMENTS_/, "ONLINE_APPOINTMENT_")
    .replace(/^APPOINTMENTS_/, "APPOINTMENT_")
    .replace(/[-_]+/g, " ")
    .trim();

  // Avoid redundant trailing verbs like "CANCEL UPDATED" or "LOGIN CREATED"
  cleaned = cleaned
    .replace(/\bCANCEL (CREATED|UPDATED)\b/g, "CANCELLED")
    .replace(/\bRESCHEDULE (CREATED|UPDATED)\b/g, "RESCHEDULED")
    .replace(/\bCONFIRM (CREATED|UPDATED)\b/g, "CONFIRMED")
    .replace(/\bCOMPLETE (CREATED|UPDATED)\b/g, "COMPLETED")
    .replace(/\bLOGIN CREATED\b/g, "LOGGED IN")
    .replace(/\bLOGOUT CREATED\b/g, "LOGGED OUT")
    .replace(/\bBOOKED CREATED\b/g, "BOOKED")
    .replace(/\bSEND CREATED\b/g, "SENT")
    .replace(/\bESTIMATE CREATED\b/g, "ESTIMATED")
    .replace(/\bACK CREATED\b/g, "ACKNOWLEDGED")
    .replace(/\bNEXT NOTIFY\b/g, "NOTIFICATION");

  return titleCase(cleaned);
}

function normalizeSourcePortal(portal: string): string {
  if (!portal) return "Public / System";
  const lower = portal.toLowerCase();
  if (lower.includes("in-house") || lower.includes("inhouse") || lower === "admin portal") {
    return "Admin Portal";
  }
  if (lower.includes("patient")) return "Patient Portal";
  if (lower.includes("doctor")) return "Doctor Portal";
  if (lower.includes("landing") || lower.includes("system") || lower.includes("queue")) {
    return "Public / System";
  }
  return portal;
}

function resolveAffectedPortal(log: AuditLogItem, sourcePortal: string): string {
  const combined = `${log.action} ${log.module} ${log.targetType}`.toLowerCase();
  if (
    combined.includes("patient") ||
    combined.includes("appointment") ||
    combined.includes("prescription") ||
    combined.includes("push") ||
    combined.includes("medicine_order") ||
    combined.includes("next-notify")
  ) {
    return "Patient Portal";
  }
  if (combined.includes("doctor")) return "Doctor Portal";
  if (
    combined.includes("admin") ||
    combined.includes("setting") ||
    combined.includes("gallery") ||
    combined.includes("testimonial") ||
    combined.includes("subscriber") ||
    combined.includes("blocked_date")
  ) {
    return "Admin Portal";
  }
  return sourcePortal;
}

function formatRecordType(targetType: string, moduleName: string): string {
  const raw = (targetType || moduleName || "").trim();
  if (!raw) return "";
  return titleCase(raw.replace(/[-_]+/g, " "));
}

function extractPatientInfo(log: AuditLogItem): { name: string | null; id: string | null } {
  const d = log.details || {};
  let name: string | null =
    (typeof d.patientName === "string" && d.patientName.trim()) ||
    (typeof d.patient?.name === "string" && d.patient.name.trim()) ||
    null;
  let id: string | null =
    (typeof d.patientCode === "string" && d.patientCode.trim()) ||
    (d.patientId ? String(d.patientId) : null) ||
    null;

  if (!name && log.actorRole === "patient" && log.actorName) {
    name = log.actorName;
  }
  if (!name && log.entityLabel && !/^([a-z_-]+\s*)?#\d+$/i.test(log.entityLabel.trim())) {
    const match = log.entityLabel.match(/^(.+?)\s*\(([^)]+)\)$/);
    if (match) {
      name = match[1].trim();
      if (!id) id = match[2].trim();
    } else if (log.targetType.toLowerCase().includes("patient")) {
      name = log.entityLabel.trim();
    }
  }
  if (!id && log.targetType.toLowerCase() === "patient" && log.targetId) {
    id = String(log.targetId);
  }
  return { name, id };
}

function extractFailureReason(log: AuditLogItem): string | null {
  if (log.status !== "failure") return null;
  const d = log.details || {};
  const msg = d.error || d.message || d.reason || d.failureReason;
  if (typeof msg === "string" && msg.trim()) return msg.trim();
  if (typeof d.statusCode === "number") {
    return `Request failed with HTTP ${d.statusCode}`;
  }
  return "Action did not complete successfully.";
}

function formatDateTimeIst(iso: string): string {
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatTodayHeaderIst(): string {
  return new Date().toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function formatValue(val: any): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

function buildAdditionalDetails(log: AuditLogItem, failureReason: string | null): string | null {
  const parts: string[] = [];
  if (failureReason) {
    parts.push(`Failure Reason: ${failureReason}`);
  }
  const changeEntries = log.changes ? Object.entries(log.changes) : [];
  if (changeEntries.length > 0) {
    const formatted = changeEntries.map(
      ([field, diff]) => `${titleCase(field.replace(/[_-]+/g, " "))}: ${formatValue(diff?.old)} → ${formatValue(diff?.new)}`
    );
    parts.push(formatted.join("; "));
  }
  if (parts.length === 0 && log.details) {
    const ignored = new Set(["method", "endpoint", "statusCode", "patientName", "patientCode", "patientId", "patient", "error", "message", "reason", "failureReason"]);
    const extra = Object.entries(log.details)
      .filter(([k, v]) => !ignored.has(k) && v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${titleCase(k.replace(/[_-]+/g, " "))}: ${formatValue(v)}`);
    if (extra.length > 0) parts.push(extra.join("; "));
  }
  return parts.length > 0 ? parts.join(" | ") : null;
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
  const [expandedId, setExpandedId] = useState<number | null>(null);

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

  return (
    <AdminLayout title="Audit Logs">
      <div className="space-y-5">
        {/* Header Bar */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#1B3227] tracking-tight">Audit Logs</h1>
            <p className="text-sm text-[#5C6B63] mt-0.5">
              Track all activities across Susruta Hospital
            </p>
          </div>

          <button
            type="button"
            onClick={fetchLogs}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#E2E6E0] bg-white text-xs font-semibold text-[#1B3227] hover:bg-[#FAFBF9] transition shadow-xs disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>

        {/* Search & Portal Filter */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1 max-w-md">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#8C938B]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search activities, patients or users..."
              className="w-full pl-9 pr-3.5 py-2.5 rounded-full border border-[#E2E6E0] bg-white text-sm text-[#1B3227] placeholder:text-[#8C938B] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F]"
            />
          </div>

          <select
            value={portalFilter}
            onChange={(e) => {
              setPortalFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by portal"
            className="px-4 py-2.5 rounded-full border border-[#E2E6E0] bg-white text-sm font-medium text-[#1B3227] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] cursor-pointer"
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

        {/* Recent Activities Card */}
        <div className="bg-white rounded-2xl border border-[#E5E8EB] shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-[#EDEFEB] flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#1B3227]">Recent Activities</h2>
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C6B63]">
              <Calendar size={14} className="text-[#5C6B63]" />
              <span>{formatTodayHeaderIst()}</span>
            </div>
          </div>

          {/* Desktop Column Headers */}
          <div className="hidden lg:grid lg:grid-cols-[minmax(190px,2fr)_minmax(110px,1.1fr)_minmax(115px,1.1fr)_minmax(115px,1.1fr)_minmax(140px,1.2fr)_105px_64px] gap-3 px-5 py-3 bg-[#FAFBF9] border-b border-[#EDEFEB] text-xs font-semibold text-[#5C6B63]">
            <div>Activity</div>
            <div>Performed By</div>
            <div>Source Portal</div>
            <div>Affected Portal</div>
            <div>Date &amp; Time</div>
            <div>Status</div>
            <div className="text-right">Details</div>
          </div>

          {loading ? (
            <div className="py-14 flex items-center justify-center text-sm text-[#5C6B63]">
              <Loader2 size={20} className="animate-spin mr-2" />
              Loading audit logs...
            </div>
          ) : logs.length === 0 ? (
            <div className="py-14 text-center text-sm text-[#5C6B63]">
              <ScrollText size={28} className="mx-auto mb-2 opacity-40" />
              No audit logs found.
            </div>
          ) : (
            <div className="divide-y divide-[#EDEFEB]">
              {logs.map((log) => {
                const isExpanded = expandedId === log.id;
                const activityDesc = formatReadableAction(log.action);
                const performedBy = log.actorName || (log.actorRole ? titleCase(log.actorRole) : "System");
                const sourcePortal = normalizeSourcePortal(log.portal);
                const affectedPortal = resolveAffectedPortal(log, sourcePortal);
                const dateTime = formatDateTimeIst(log.createdAt);
                const isFailure = log.status === "failure";
                const failureReason = extractFailureReason(log);
                const recordType = formatRecordType(log.targetType, log.module);
                const recordRef = log.entityLabel || (log.targetId ? `#${log.targetId}` : null);
                const patientInfo = extractPatientInfo(log);
                const additionalDetails = buildAdditionalDetails(log, failureReason);

                const detailRows: Array<{ label: string; value: string; isStatus?: boolean }> = [
                  { label: "Activity Description", value: activityDesc },
                  ...(recordType ? [{ label: "Record / Entity Type", value: recordType }] : []),
                  ...(recordRef ? [{ label: "Record Reference", value: recordRef }] : []),
                  ...(patientInfo.name ? [{ label: "Patient Name", value: patientInfo.name }] : []),
                  ...(patientInfo.id ? [{ label: "Patient ID", value: patientInfo.id }] : []),
                  { label: "Performed By", value: performedBy },
                  { label: "Source Portal", value: sourcePortal },
                  { label: "Affected Portal", value: affectedPortal },
                  { label: "Date & Time", value: dateTime },
                  { label: "Status", value: isFailure ? "Failed" : "Success", isStatus: true },
                  ...(additionalDetails
                    ? [{ label: "Additional Details", value: additionalDetails }]
                    : []),
                ];

                return (
                  <div key={log.id} className="bg-white">
                    {/* Desktop Row */}
                    <div
                      onClick={() => setExpandedId(isExpanded ? null : log.id)}
                      className="hidden lg:grid lg:grid-cols-[minmax(190px,2fr)_minmax(110px,1.1fr)_minmax(115px,1.1fr)_minmax(115px,1.1fr)_minmax(140px,1.2fr)_105px_64px] gap-3 items-center px-5 py-3.5 hover:bg-[#FAFBF9] transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#1B3227] leading-snug">
                          {activityDesc}
                        </p>
                        {isFailure && failureReason && (
                          <p className="text-xs text-red-600 mt-0.5 line-clamp-1">
                            {failureReason}
                          </p>
                        )}
                      </div>
                      <div className="text-sm text-[#334155] truncate">{performedBy}</div>
                      <div className="text-sm text-[#334155] truncate">{sourcePortal}</div>
                      <div className="text-sm text-[#334155] truncate">{affectedPortal}</div>
                      <div className="text-xs text-[#475569]">{dateTime}</div>
                      <div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold ${
                            isFailure
                              ? "bg-red-50 text-red-700"
                              : "bg-emerald-50 text-emerald-700"
                          }`}
                        >
                          {isFailure ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                          {isFailure ? "Failed" : "Success"}
                        </span>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedId(isExpanded ? null : log.id);
                          }}
                          aria-label={isExpanded ? "Collapse activity details" : "Expand activity details"}
                          aria-expanded={isExpanded}
                          className="w-8 h-8 rounded-full border border-[#E2E6E0] bg-white hover:bg-[#F1F5F9] flex items-center justify-center text-[#475569] transition-colors cursor-pointer"
                        >
                          {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </button>
                      </div>
                    </div>

                    {/* Mobile / Tablet Card Row */}
                    <div
                      onClick={() => setExpandedId(isExpanded ? null : log.id)}
                      className="lg:hidden p-4 space-y-2.5 hover:bg-[#FAFBF9] transition-colors cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-[#1B3227] leading-snug">
                            {activityDesc}
                          </p>
                          <p className="text-xs text-[#64748B] mt-0.5">{dateTime}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                              isFailure
                                ? "bg-red-50 text-red-700"
                                : "bg-emerald-50 text-emerald-700"
                            }`}
                          >
                            {isFailure ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
                            {isFailure ? "Failed" : "Success"}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedId(isExpanded ? null : log.id);
                            }}
                            aria-label={isExpanded ? "Collapse activity details" : "Expand activity details"}
                            className="w-7 h-7 rounded-full border border-[#E2E6E0] bg-white flex items-center justify-center text-[#475569]"
                          >
                            {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs text-[#475569]">
                        <div>
                          <span className="text-[#8C938B] block">Performed By</span>
                          <span className="font-medium text-[#1B3227]">{performedBy}</span>
                        </div>
                        <div>
                          <span className="text-[#8C938B] block">Source Portal</span>
                          <span className="font-medium text-[#1B3227]">{sourcePortal}</span>
                        </div>
                        <div>
                          <span className="text-[#8C938B] block">Affected Portal</span>
                          <span className="font-medium text-[#1B3227]">{affectedPortal}</span>
                        </div>
                      </div>
                      {isFailure && failureReason && (
                        <p className="text-xs text-red-600">{failureReason}</p>
                      )}
                    </div>

                    {/* Expandable Activity Details */}
                    {isExpanded && (
                      <div className="px-4 sm:px-5 pb-4">
                        <div className="rounded-xl bg-[#F8FAFC] border border-[#E5E8EB] p-4">
                          <h3 className="text-xs font-bold text-[#1B3227] mb-3">
                            Activity Details
                          </h3>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 text-xs">
                            {detailRows.map((row) => (
                              <div
                                key={row.label}
                                className={`flex items-start gap-2 ${
                                  row.label === "Additional Details" ? "md:col-span-2" : ""
                                }`}
                              >
                                <span className="text-[#64748B] w-40 shrink-0 font-medium">
                                  {row.label}
                                </span>
                                <span className="text-[#94A3B8]">:</span>
                                {row.isStatus ? (
                                  <span
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                      isFailure
                                        ? "bg-red-50 text-red-700"
                                        : "bg-emerald-50 text-emerald-700"
                                    }`}
                                  >
                                    {row.value}
                                  </span>
                                ) : (
                                  <span className="text-[#1E293B] font-medium break-words">
                                    {row.value}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          <AdminPagination
            currentPage={page}
            totalItems={total}
            pageSize={PAGE_SIZE}
            onPageChange={setPage}
            itemLabel="activities"
          />
        </div>
      </div>
    </AdminLayout>
  );
}
