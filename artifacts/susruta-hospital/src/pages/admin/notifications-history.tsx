import React, { useEffect, useState, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { History, Search, RefreshCw, Eye, X, Loader2, ChevronLeft, ChevronRight } from "lucide-react";

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

interface CampaignRow {
  id: number;
  senderAdmin: string;
  title: string;
  message: string;
  recipientType: string;
  locationsJson: string | null;
  channelsJson: string;
  targetedPatientCount: number;
  subscribedDeviceCount: number;
  pushSent: number;
  pushFailed: number;
  whatsappSent: number;
  whatsappFailed: number;
  emailSent: number;
  emailFailed: number;
  status: string;
  createdAt: string;
}

export default function AdminNotificationsHistory() {
  const [campaigns, setCampaigns] = useState<CampaignRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const limit = 15;
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [selectedCampaign, setSelectedCampaign] = useState<any>(null);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  const loadCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (search.trim()) qs.set("search", search.trim());

      const res = await fetch(`${API_BASE}/admin/push-notifications/campaigns?${qs.toString()}`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        setCampaigns(Array.isArray(data?.campaigns) ? data.campaigns : []);
        setTotal(typeof data?.total === "number" ? data.total : 0);
      }
    } finally {
      setLoading(false);
    }
  }, [page, search]);

  useEffect(() => {
    loadCampaigns();
  }, [loadCampaigns]);

  async function openDetails(id: number) {
    setDetailsOpen(true);
    setDetailsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/admin/push-notifications/campaigns/${id}`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        setSelectedCampaign(data.campaign);
        setDeliveries(Array.isArray(data.deliveries) ? data.deliveries : []);
      }
    } finally {
      setDetailsLoading(false);
    }
  }

  async function handleRetry(id: number) {
    setRetryingId(id);
    try {
      await fetch(`${API_BASE}/admin/push-notifications/campaigns/${id}/retry`, {
        method: "POST",
        credentials: "include",
      });
      await loadCampaigns();
      if (selectedCampaign?.id === id) await openDetails(id);
    } finally {
      setRetryingId(null);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <AdminLayout title="Push Notification History">
      <div className="space-y-5">
        <div className="text-xs text-[#6B7280] flex items-center gap-2">
          <span>Push Notification</span>
          <span>&gt;</span>
          <span className="font-semibold text-[#1B3227]">Push Notification History</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-[#1B3227] flex items-center gap-2">
              <History size={20} className="text-[#14533C]" />
              Push Notification History
            </h1>
            <p className="text-xs sm:text-sm text-[#6B7280] mt-0.5">
              Track Push, WhatsApp, and Email broadcasts sent to patients.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#6B7280]" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setPage(1);
                  setSearch(e.target.value);
                }}
                placeholder="Search title or message..."
                className="pl-8 pr-3 py-2 rounded-xl border border-[#DCE0D8] bg-white text-xs"
              />
            </div>
            <button
              type="button"
              onClick={loadCampaigns}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#DCE0D8] bg-white text-xs font-semibold hover:bg-[#F7F8F6] cursor-pointer"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
              Refresh
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-[#E6E8E3] shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#FAFBF9] text-[#6B7280] uppercase border-b border-[#EDEFEB]">
                <tr>
                  <th className="text-left px-4 py-3">Date &amp; Admin</th>
                  <th className="text-left px-4 py-3">Title &amp; Message</th>
                  <th className="text-left px-4 py-3">Audience &amp; Devices</th>
                  <th className="text-left px-4 py-3">Channel Results</th>
                  <th className="text-left px-4 py-3">Status</th>
                  <th className="text-right px-4 py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F2F4F0]">
                {loading && campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#6B7280]">
                      Loading notification history...
                    </td>
                  </tr>
                ) : campaigns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-[#6B7280]">
                      No notifications sent yet.
                    </td>
                  </tr>
                ) : (
                  campaigns.map((c) => {
                    const locs: string[] = c.locationsJson ? JSON.parse(c.locationsJson) : [];
                    const chs: string[] = JSON.parse(c.channelsJson || "[]");
                    const hasFailures = c.pushFailed + c.whatsappFailed + c.emailFailed > 0;
                    return (
                      <tr key={c.id} className="hover:bg-[#FAFBF9]">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-medium text-[#1B3227]">
                            {new Date(c.createdAt).toLocaleString("en-IN")}
                          </div>
                          <div className="text-[11px] text-[#6B7280]">By {c.senderAdmin}</div>
                        </td>
                        <td className="px-4 py-3 max-w-xs">
                          <div className="font-bold text-[#1B3227] truncate">{c.title}</div>
                          <div className="text-[#6B7280] line-clamp-2 mt-0.5">{c.message}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-[#1B3227]">
                            {c.recipientType === "all_patients" ? "All Patients" : "By Location"} ({c.targetedPatientCount})
                          </div>
                          <div className="text-[11px] text-[#6B7280]">
                            Devices: {c.subscribedDeviceCount} {locs.length > 0 ? `• ${locs.join(", ")}` : ""}
                          </div>
                        </td>
                        <td className="px-4 py-3 space-y-0.5 whitespace-nowrap">
                          {chs.includes("push") && (
                            <div>Push: {c.pushSent} accepted / {c.pushFailed} failed</div>
                          )}
                          {chs.includes("whatsapp") && (
                            <div>WhatsApp: {c.whatsappSent} accepted / {c.whatsappFailed} failed</div>
                          )}
                          {chs.includes("email") && (
                            <div>Email: {c.emailSent} sent / {c.emailFailed} failed</div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              c.status === "COMPLETED"
                                ? "bg-emerald-100 text-emerald-800"
                                : c.status === "FAILED"
                                ? "bg-red-100 text-red-800"
                                : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {c.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => openDetails(c.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#DCE0D8] hover:bg-[#F7F8F6] font-semibold cursor-pointer"
                          >
                            <Eye size={12} /> Details
                          </button>
                          {hasFailures && (
                            <button
                              type="button"
                              disabled={retryingId === c.id}
                              onClick={() => handleRetry(c.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#14533C] text-white font-semibold disabled:opacity-50 cursor-pointer"
                            >
                              {retryingId === c.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                              Retry
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-3 border-t border-[#EDEFEB] flex items-center justify-between text-xs text-[#6B7280]">
            <span>
              Page {page} of {totalPages} ({total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-[#DCE0D8] disabled:opacity-40"
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-lg border border-[#DCE0D8] disabled:opacity-40"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {detailsOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl max-h-[85vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1B3227]">
                {selectedCampaign?.title || "Campaign Details"}
              </h3>
              <button type="button" onClick={() => setDetailsOpen(false)}>
                <X size={18} className="text-[#6B7280]" />
              </button>
            </div>
            {detailsLoading ? (
              <div className="py-8 text-center text-xs text-[#6B7280]">Loading deliveries...</div>
            ) : (
              <div className="overflow-x-auto border border-[#EDEFEB] rounded-xl">
                <table className="w-full text-xs">
                  <thead className="bg-[#FAFBF9] text-[#6B7280]">
                    <tr>
                      <th className="text-left px-3 py-2">Patient</th>
                      <th className="text-left px-3 py-2">Channel</th>
                      <th className="text-left px-3 py-2">Status</th>
                      <th className="text-left px-3 py-2">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F2F4F0]">
                    {deliveries.map((d) => (
                      <tr key={d.id}>
                        <td className="px-3 py-2">
                          <div className="font-semibold">{d.patientName || `Patient #${d.patientId}`}</div>
                          <div className="text-[11px] text-[#6B7280]">{d.location || ""}</div>
                        </td>
                        <td className="px-3 py-2 uppercase font-semibold">{d.channel}</td>
                        <td className="px-3 py-2 font-semibold">{d.status}</td>
                        <td className="px-3 py-2 text-[#6B7280]">
                          {d.errorMessage || d.providerMessageId || (d.httpStatus ? `HTTP ${d.httpStatus}` : "—")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
