import React, { useEffect, useState, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import {
  Users,
  MapPin,
  Bell,
  MessageCircle,
  Mail,
  Eye,
  Check,
  ChevronDown,
  Loader2,
  CheckCircle2,
  AlertCircle,
  X,
} from "lucide-react";

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

type RecipientType = "all_patients" | "by_location";
type Channel = "push" | "whatsapp" | "email";

interface ChannelStatus {
  push: { configured: boolean; activeDeviceCount: number };
  whatsapp: { configured: boolean };
  email: { configured: boolean };
}

export default function AdminNotificationsSend() {
  const [recipientType, setRecipientType] = useState<RecipientType>("all_patients");
  const [locations, setLocations] = useState<string[]>([]);
  const [selectedLocations, setSelectedLocations] = useState<string[]>([]);
  const [locationDropdownOpen, setLocationDropdownOpen] = useState(false);
  const [locationSearch, setLocationSearch] = useState("");

  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [actionUrl, setActionUrl] = useState("/portal/dashboard");

  const [channels, setChannels] = useState<Record<Channel, boolean>>({
    push: true,
    whatsapp: true,
    email: true,
  });
  const [channelStatus, setChannelStatus] = useState<ChannelStatus | null>(null);

  const [estimate, setEstimate] = useState<{
    targetedPatientCount: number;
    subscribedDeviceCount: number;
    withEmail: number;
    withPhone: number;
  } | null>(null);
  const [estimating, setEstimating] = useState(false);

  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [campaignResult, setCampaignResult] = useState<any>(null);

  useEffect(() => {
    fetch(`${API_BASE}/admin/push-notifications/locations`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.locations)) setLocations(data.locations);
        if (data?.channels) setChannelStatus(data.channels);
      })
      .catch(() => {});
  }, []);

  const refreshEstimate = useCallback(async () => {
    setEstimating(true);
    try {
      const res = await fetch(`${API_BASE}/admin/push-notifications/estimate`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientType,
          locations: recipientType === "by_location" ? selectedLocations : [],
        }),
      });
      if (res.ok) {
        setEstimate(await res.json());
      }
    } finally {
      setEstimating(false);
    }
  }, [recipientType, selectedLocations]);

  useEffect(() => {
    const t = setTimeout(() => {
      refreshEstimate();
    }, 200);
    return () => clearTimeout(t);
  }, [refreshEstimate]);

  const selectedChannels = (Object.entries(channels) as [Channel, boolean][])
    .filter(([, on]) => on)
    .map(([ch]) => ch);

  const filteredLocations = locations.filter(
    (l) => !locationSearch.trim() || l.toLowerCase().includes(locationSearch.trim().toLowerCase()),
  );

  function validateBeforeConfirm(): boolean {
    setError("");
    if (recipientType === "by_location" && selectedLocations.length === 0) {
      setError("Please select at least one location.");
      return false;
    }
    if (!title.trim()) {
      setError("Title is required.");
      return false;
    }
    if (!message.trim()) {
      setError("Message is required.");
      return false;
    }
    if (selectedChannels.length === 0) {
      setError("Please select at least one delivery channel.");
      return false;
    }
    if ((estimate?.targetedPatientCount ?? 0) === 0) {
      setError("No eligible patients found for the selected criteria.");
      return false;
    }
    return true;
  }

  async function handleConfirmSend() {
    if (sending) return;
    setSending(true);
    setError("");
    try {
      const idempotencyKey = `pb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await fetch(`${API_BASE}/admin/push-notifications/send`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientType,
          locations: recipientType === "by_location" ? selectedLocations : [],
          channels: selectedChannels,
          title: title.trim(),
          message: message.trim(),
          actionUrl: actionUrl.trim() || "/portal/dashboard",
          idempotencyKey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.message || "Failed to send notification.");
        setConfirmOpen(false);
        return;
      }

      setConfirmOpen(false);
      setCampaignResult(data.campaign);

      const cid = data.campaign?.id;
      if (cid) {
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const poll = await fetch(`${API_BASE}/admin/push-notifications/campaigns/${cid}`, {
            credentials: "include",
          });
          if (poll.ok) {
            const pollData = await poll.json();
            if (pollData?.campaign) {
              setCampaignResult(pollData.campaign);
              if (["COMPLETED", "PARTIAL_FAILURE", "FAILED"].includes(pollData.campaign.status)) {
                break;
              }
            }
          }
        }
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <AdminLayout title="Send Notification">
      <div className="w-full space-y-6">
        {/* Page Header (outside card) */}
        <div>
          <h1 className="text-3xl font-bold text-[#1B3227]">Send Notification</h1>
          <p className="text-sm text-[#6B7280] mt-0.5">
            Send messages to patients via Push Notifications, WhatsApp and Email
          </p>
        </div>

        {/* Main Card */}
        <div className="bg-white rounded-2xl border border-[#E6E8E3] shadow-sm p-5 sm:p-7 space-y-6">

          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium px-4 py-3 flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* 1. Select Recipients */}
          {/* <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-[#1B3227]">1. Select Recipients</h2>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-[#14533C] bg-[#EEF6F1] px-2.5 py-1 rounded-full">
                  {estimating
                    ? "Calculating..."
                    : `Patients: ${estimate?.targetedPatientCount ?? 0}`}
                </span>
                
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setRecipientType("all_patients");
                  setLocationDropdownOpen(false);
                }}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
                  recipientType === "all_patients"
                    ? "bg-[#14533C] text-white border-[#14533C] shadow-sm"
                    : "bg-white text-[#42493E] border-[#DCE0D8] hover:bg-[#F7F8F6]"
                }`}
              >
                <Users size={15} />
                <span>All Patients</span>
                {recipientType === "all_patients" && (
                  <span className="w-4 h-4 rounded-full bg-white text-[#14533C] flex items-center justify-center">
                    <Check size={11} strokeWidth={3} />
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setRecipientType("by_location");
                  setLocationDropdownOpen((v) => !v);
                }}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
                  recipientType === "by_location"
                    ? "bg-[#14533C] text-white border-[#14533C] shadow-sm"
                    : "bg-white text-[#42493E] border-[#DCE0D8] hover:bg-[#F7F8F6]"
                }`}
              >
                <MapPin size={15} />
                <span>
                  By Location
                  {selectedLocations.length > 0 ? ` (${selectedLocations.length})` : ""}
                </span>
                <ChevronDown size={14} />
              </button>
            </div>

            {recipientType === "by_location" && locationDropdownOpen && (
              <div className="rounded-xl border border-[#DCE0D8] bg-[#FAFBF9] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={locationSearch}
                    onChange={(e) => setLocationSearch(e.target.value)}
                    placeholder="Search hospital locations..."
                    className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg border border-[#DCE0D8] bg-white text-xs"
                  />
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() => setSelectedLocations(locations)}
                      className="font-semibold text-[#14533C] hover:underline cursor-pointer"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedLocations([])}
                      className="font-semibold text-[#6B7280] hover:underline cursor-pointer"
                    >
                      Clear All
                    </button>
                  </div>
                </div>
                <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {filteredLocations.length === 0 ? (
                    <div className="col-span-2 py-3 text-center text-xs text-[#6B7280]">
                      No locations found in the patient database.
                    </div>
                  ) : (
                    filteredLocations.map((loc) => {
                      const checked = selectedLocations.includes(loc);
                      return (
                        <label
                          key={loc}
                          className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs cursor-pointer ${
                            checked
                              ? "bg-[#EEF6F1] border-[#14533C]/40 font-semibold text-[#143628]"
                              : "bg-white border-[#E6E8E3]"
                          }`}
                        >
                          <span className="truncate">{loc}</span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setSelectedLocations((prev) =>
                                e.target.checked ? [...prev, loc] : prev.filter((x) => x !== loc),
                              )
                            }
                            className="accent-[#14533C]"
                          />
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div> */}

          {/* 1. Compose Message */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#1B3227]">Compose Message</h2>

            <div>
              <label className="block text-xs font-semibold text-[#374151] mb-1">
                Title <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Hospital Update – Hyderabad"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#DCE0D8] text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#14533C]/20 focus:border-[#14533C]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#374151] mb-1">
                Message <span className="text-red-500">*</span>
              </label>
              <textarea
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={"Dear Patient,\nOur clinic at Hyderabad will remain open on 26 Dec 2026.\nThank you for your understanding."}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#DCE0D8] text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#14533C]/20 focus:border-[#14533C]"
              />
              <div className="text-right mt-1 text-[11px] text-[#6B7280] tabular-nums">
                {message.length} / 160
              </div>
            </div>

            {/* <div>
              <label className="block text-xs font-semibold text-[#374151] mb-1">
                Action URL <span className="font-normal text-[#6B7280]">(Optional)</span>
              </label>
              <input
                type="text"
                value={actionUrl}
                onChange={(e) => setActionUrl(e.target.value)}
                placeholder="/portal/dashboard"
                className="w-full px-3.5 py-2 rounded-xl border border-[#DCE0D8] text-xs bg-white"
              />
            </div> */}
          </div>

          {/* 2. Delivery Channels */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-[#1B3227]">Delivery Channels</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Push Notification */}
              <div
                onClick={() => setChannels((c) => ({ ...c, push: !c.push }))}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${
                  channels.push
                    ? "border-[#16A36C] bg-[#F2FBF6]"
                    : "border-[#DCE0D8] bg-white"
                }`}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                    <Bell size={16} />
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      channels.push ? "bg-[#16A36C]" : "bg-gray-300"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        channels.push ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </div>
                <div className="text-xs font-bold text-[#1B3227]">Push Notification</div>
                <div className="text-[11px] text-[#6B7280] mt-0.5">Send to registered devices</div>
                {channelStatus && !channelStatus.push.configured && (
                  <div className="text-[10px] text-amber-700 font-semibold mt-1">VAPID not configured</div>
                )}
              </div>

              {/* WhatsApp */}
              <div
                onClick={() => setChannels((c) => ({ ...c, whatsapp: !c.whatsapp }))}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${
                  channels.whatsapp
                    ? "border-[#16A36C] bg-[#F2FBF6]"
                    : "border-[#DCE0D8] bg-white"
                }`}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    <MessageCircle size={16} />
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      channels.whatsapp ? "bg-[#16A36C]" : "bg-gray-300"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        channels.whatsapp ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </div>
                <div className="text-xs font-bold text-[#1B3227]">WhatsApp</div>
                <div className="text-[11px] text-[#6B7280] mt-0.5">Send to mobile numbers</div>
                {channelStatus && !channelStatus.whatsapp.configured && (
                  <div className="text-[10px] text-amber-700 font-semibold mt-1">OpenWA not configured</div>
                )}
              </div>

              {/* Email */}
              <div
                onClick={() => setChannels((c) => ({ ...c, email: !c.email }))}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${
                  channels.email
                    ? "border-[#16A36C] bg-[#F2FBF6]"
                    : "border-[#DCE0D8] bg-white"
                }`}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="w-8 h-8 rounded-lg bg-sky-50 text-sky-600 flex items-center justify-center">
                    <Mail size={16} />
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      channels.email ? "bg-[#16A36C]" : "bg-gray-300"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        channels.email ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </div>
                <div className="text-xs font-bold text-[#1B3227]">Email</div>
                <div className="text-[11px] text-[#6B7280] mt-0.5">Send to registered emails</div>
                {channelStatus && !channelStatus.email.configured && (
                  <div className="text-[10px] text-amber-700 font-semibold mt-1">SMTP not configured</div>
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              onClick={() => setPreviewOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-[#DCE0D8] bg-[#F7F8F6] text-xs sm:text-sm font-semibold text-[#1B3227] hover:bg-[#EDEFEB] cursor-pointer"
            >
              <Eye size={15} />
              Preview Message
            </button>

            <button
              type="button"
              onClick={() => {
                if (validateBeforeConfirm()) setConfirmOpen(true);
              }}
              disabled={sending}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#D95B2F] text-white text-xs sm:text-sm font-semibold hover:bg-[#D95B2F]/90 disabled:opacity-50 cursor-pointer shadow-sm"
            >
              {sending && <Loader2 size={15} className="animate-spin" />}
              Send Notification
            </button>
          </div>
        </div>
      </div>

      {/* Preview Modal */}
      {previewOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1B3227]">Message Preview</h3>
              <button type="button" onClick={() => setPreviewOpen(false)}>
                <X size={18} className="text-[#6B7280]" />
              </button>
            </div>
            <div className="rounded-xl border border-[#E5E7EB] bg-[#FAFAFA] p-4 space-y-1.5">
              <div className="text-[11px] font-semibold text-[#14533C]">Susruta Hospital</div>
              <div className="text-sm font-bold text-[#111827]">
                {title.trim() || "Hospital Update"}
              </div>
              <div className="text-xs text-[#374151] whitespace-pre-line">
                {message.trim() || "Your notification message will appear here."}
              </div>
            </div>
            <div className="text-xs text-[#6B7280]">
              Channels: <strong>{selectedChannels.join(", ").toUpperCase() || "None"}</strong>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1B3227]">Confirm Notification</h3>
              <button type="button" onClick={() => setConfirmOpen(false)}>
                <X size={18} className="text-[#6B7280]" />
              </button>
            </div>
            <div className="space-y-2 text-xs bg-[#F8FAF8] p-4 rounded-xl border border-[#E6E8E3]">
              <div>
                <strong>Recipients:</strong>{" "}
                {recipientType === "all_patients" ? "All Patients" : `By Location (${selectedLocations.join(", ")})`}
              </div>
              <div><strong>Total Patients:</strong> {estimate?.targetedPatientCount ?? 0}</div>
              <div><strong>Channels:</strong> {selectedChannels.join(", ").toUpperCase()}</div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 rounded-xl border border-[#DCE0D8] hover:bg-[#DCE0D8]/20 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={handleConfirmSend}
                className="px-4 py-2 rounded-xl bg-[#D95B2F] hover:bg-[#D95B2F]/90 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {sending && <Loader2 size={13} className="animate-spin" />}
                Confirm &amp; Send
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
