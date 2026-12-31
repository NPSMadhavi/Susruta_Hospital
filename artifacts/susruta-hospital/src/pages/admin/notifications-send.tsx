import React, { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { SearchableCombobox } from "@/components/SearchableCombobox";
import { useToast } from "@/hooks/use-toast";
import { Country, State, City } from "country-state-city";
import {
  Users,
  UserCheck,
  MapPin,
  Bell,
  MessageCircle,
  Mail,
  Eye,
  Check,
  Loader2,
  AlertCircle,
  Search,
  X,
} from "lucide-react";

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

type RecipientType = "all_patients" | "selected_patients" | "by_location";
type Channel = "push" | "whatsapp" | "email";

interface ChannelStatus {
  push: { configured: boolean; activeDeviceCount: number };
  whatsapp: { configured: boolean };
  email: { configured: boolean };
}

interface StructuredLocations {
  countries: string[];
  statesByCountry: Record<string, string[]>;
  citiesByCountryState: Record<string, string[]>;
}

interface BroadcastPatient {
  id: number;
  patientCode: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  country: string | null;
  state: string | null;
  city: string | null;
  activeDeviceCount: number;
  hasPushToken: boolean;
}

export default function AdminNotificationsSend() {
  const [recipientType, setRecipientType] = useState<RecipientType>("all_patients");

  // Option 2: Selected Patients
  const [patientsList, setPatientsList] = useState<BroadcastPatient[]>([]);
  const [patientsLoading, setPatientsLoading] = useState(false);
  const [patientSearch, setPatientSearch] = useState("");
  const [selectedPatientIds, setSelectedPatientIds] = useState<number[]>([]);

  // Option 3: By Location
  const [dbLocations, setDbLocations] = useState<StructuredLocations>({
    countries: [],
    statesByCountry: {},
    citiesByCountryState: {},
  });
  const [filterCountry, setFilterCountry] = useState("");
  const [filterState, setFilterState] = useState("");
  const [filterCity, setFilterCity] = useState("");

  // Compose Message
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [actionUrl] = useState("/portal/dashboard");

  const [channels, setChannels] = useState<Record<Channel, boolean>>({
    push: true,
    whatsapp: true,
    email: true,
  });
  const [channelStatus, setChannelStatus] = useState<ChannelStatus | null>(null);

  const [estimate, setEstimate] = useState<{
    targetedPatientCount: number;
    subscribedDeviceCount: number;
    pushEligiblePatientCount?: number;
    withEmail: number;
    withPhone: number;
  } | null>(null);
  const [estimating, setEstimating] = useState(false);

  const { toast } = useToast();
  const lastToastRef = useRef<{ key: string; at: number }>({ key: "", at: 0 });
  const [error, setError] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const showStatusToast = useCallback(
    (kind: "success" | "warning" | "error", text: string) => {
      const now = Date.now();
      const key = `${kind}:${text}`;
      if (lastToastRef.current.key === key && now - lastToastRef.current.at < 1500) {
        return;
      }
      lastToastRef.current = { key, at: now };

      const styleMap = {
        success: "border-green-300 bg-green-50 text-green-900",
        warning: "border-amber-300 bg-amber-50 text-amber-900",
        error: "border-red-300 bg-red-50 text-red-900",
      };

      toast({
        title: text,
        duration: 4000,
        className: styleMap[kind],
      });
    },
    [toast],
  );

  useEffect(() => {
    fetch(`${API_BASE}/admin/push-notifications/locations`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.locations && !Array.isArray(data.locations)) {
          setDbLocations(data.locations);
        }
        if (data?.channels) setChannelStatus(data.channels);
      })
      .catch(() => {});

    setPatientsLoading(true);
    fetch(`${API_BASE}/admin/push-notifications/patients`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.patients)) setPatientsList(data.patients);
      })
      .catch(() => {})
      .finally(() => setPatientsLoading(false));
  }, []);

  const allCscCountries = useMemo(() => Country.getAllCountries(), []);
  const countryOptions = useMemo(() => {
    const map = new Map<string, { value: string; label: string }>();
    for (const c of allCscCountries) {
      map.set(c.name.toLowerCase(), { value: c.name, label: c.name });
    }
    for (const dbC of dbLocations.countries) {
      if (!map.has(dbC.toLowerCase())) {
        map.set(dbC.toLowerCase(), { value: dbC, label: dbC });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.value.localeCompare(b.value));
  }, [allCscCountries, dbLocations.countries]);

  const selectedCountryObj = useMemo(
    () => allCscCountries.find((c) => c.name.toLowerCase() === filterCountry.trim().toLowerCase()) || null,
    [allCscCountries, filterCountry],
  );

  const stateOptions = useMemo(() => {
    if (!filterCountry.trim()) return [];
    const map = new Map<string, { value: string; label: string }>();
    if (selectedCountryObj) {
      for (const s of State.getStatesOfCountry(selectedCountryObj.isoCode)) {
        map.set(s.name.toLowerCase(), { value: s.name, label: s.name });
      }
    }
    const dbStates = dbLocations.statesByCountry[filterCountry.trim().toLowerCase()] || [];
    for (const s of dbStates) {
      if (!map.has(s.toLowerCase())) {
        map.set(s.toLowerCase(), { value: s, label: s });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.value.localeCompare(b.value));
  }, [filterCountry, selectedCountryObj, dbLocations.statesByCountry]);

  const selectedStateObj = useMemo(() => {
    if (!selectedCountryObj || !filterState.trim()) return null;
    return (
      State.getStatesOfCountry(selectedCountryObj.isoCode).find(
        (s) => s.name.toLowerCase() === filterState.trim().toLowerCase(),
      ) || null
    );
  }, [selectedCountryObj, filterState]);

  const cityOptions = useMemo(() => {
    if (!filterCountry.trim() || !filterState.trim()) return [];
    const map = new Map<string, { value: string; label: string }>();
    if (selectedCountryObj && selectedStateObj) {
      for (const ci of City.getCitiesOfState(selectedCountryObj.isoCode, selectedStateObj.isoCode)) {
        map.set(ci.name.toLowerCase(), { value: ci.name, label: ci.name });
      }
    }
    const dbCities =
      dbLocations.citiesByCountryState[
        `${filterCountry.trim().toLowerCase()}|${filterState.trim().toLowerCase()}`
      ] || [];
    for (const ci of dbCities) {
      if (!map.has(ci.toLowerCase())) {
        map.set(ci.toLowerCase(), { value: ci, label: ci });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.value.localeCompare(b.value));
  }, [filterCountry, filterState, selectedCountryObj, selectedStateObj, dbLocations.citiesByCountryState]);

  const filteredPatients = useMemo(() => {
    const q = patientSearch.trim().toLowerCase();
    if (!q) return patientsList;
    return patientsList.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.patientCode || "").toLowerCase().includes(q) ||
        (p.email || "").toLowerCase().includes(q) ||
        (p.phone || "").toLowerCase().includes(q) ||
        (p.city || "").toLowerCase().includes(q) ||
        (p.state || "").toLowerCase().includes(q) ||
        (p.country || "").toLowerCase().includes(q),
    );
  }, [patientsList, patientSearch]);

  const selectedPatientRecords = useMemo(() => {
    const idSet = new Set(selectedPatientIds);
    return patientsList.filter((p) => idSet.has(p.id));
  }, [patientsList, selectedPatientIds]);

  const refreshEstimate = useCallback(async () => {
    setEstimating(true);
    try {
      const res = await fetch(`${API_BASE}/admin/push-notifications/estimate`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipientType,
          selectedPatientIds: recipientType === "selected_patients" ? selectedPatientIds : undefined,
          locationFilter:
            recipientType === "by_location" && filterCountry.trim()
              ? {
                  country: filterCountry.trim(),
                  state: filterState.trim() || undefined,
                  city: filterCity.trim() || undefined,
                }
              : undefined,
        }),
      });
      if (res.ok) {
        setEstimate(await res.json());
      }
    } finally {
      setEstimating(false);
    }
  }, [recipientType, selectedPatientIds, filterCountry, filterState, filterCity]);

  useEffect(() => {
    const t = setTimeout(() => {
      refreshEstimate();
    }, 200);
    return () => clearTimeout(t);
  }, [refreshEstimate]);

  const selectedChannels = (Object.entries(channels) as [Channel, boolean][])
    .filter(([, on]) => on)
    .map(([ch]) => ch);

  const recipientSummaryLabel = useMemo(() => {
    if (recipientType === "all_patients") return "All Patients";
    if (recipientType === "selected_patients") {
      return `Selected Patients (${selectedPatientIds.length})`;
    }
    const parts = [filterCity, filterState, filterCountry].filter(Boolean);
    return parts.length > 0 ? `By Location (${parts.join(", ")})` : "By Location";
  }, [recipientType, selectedPatientIds.length, filterCountry, filterState, filterCity]);

  function togglePatientSelection(id: number) {
    setSelectedPatientIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : Array.from(new Set([...prev, id])),
    );
  }

  function selectAllFilteredPatients() {
    setSelectedPatientIds((prev) => Array.from(new Set([...prev, ...filteredPatients.map((p) => p.id)])));
  }

  function clearFilteredPatients() {
    const filteredSet = new Set(filteredPatients.map((p) => p.id));
    setSelectedPatientIds((prev) => prev.filter((id) => !filteredSet.has(id)));
  }

  function validateBeforeConfirm(): boolean {
    setError("");
    const failValidation = (msg: string) => {
      setError(msg);
      showStatusToast("error", msg);
      return false;
    };

    if (recipientType === "selected_patients" && selectedPatientIds.length === 0) {
      return failValidation("Please select at least one patient.");
    }
    if (recipientType === "by_location" && !filterCountry.trim()) {
      return failValidation("Please select at least a Country to filter by location.");
    }
    if (!title.trim()) {
      return failValidation("Title is required.");
    }
    if (!message.trim()) {
      return failValidation("Message is required.");
    }
    if (selectedChannels.length === 0) {
      return failValidation("Please select at least one delivery channel.");
    }
    if ((estimate?.targetedPatientCount ?? 0) === 0) {
      return failValidation("No eligible patients found for the selected criteria.");
    }
    if (selectedChannels.length === 1 && selectedChannels[0] === "push" && (estimate?.subscribedDeviceCount ?? 0) === 0) {
      return failValidation("Selected patients have no active Push Notification tokens.");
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
          selectedPatientIds: recipientType === "selected_patients" ? selectedPatientIds : undefined,
          locationFilter:
            recipientType === "by_location" && filterCountry.trim()
              ? {
                  country: filterCountry.trim(),
                  state: filterState.trim() || undefined,
                  city: filterCity.trim() || undefined,
                }
              : undefined,
          channels: selectedChannels,
          title: title.trim(),
          message: message.trim(),
          actionUrl: actionUrl.trim() || "/portal/dashboard",
          idempotencyKey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.message || "Failed to send notification. Please try again.";
        setError(msg);
        setConfirmOpen(false);
        showStatusToast("error", "Failed to send notification. Please try again.");
        return;
      }

      setConfirmOpen(false);
      let finalCampaign = data.campaign;

      const cid = data.campaign?.id;
      if (cid) {
        for (let i = 0; i < 10; i++) {
          await new Promise((r) => setTimeout(r, 1000));
          const poll = await fetch(`${API_BASE}/admin/push-notifications/campaigns/${cid}`, {
            credentials: "include",
          });
          if (poll.ok) {
            const pollData = await poll.json();
            if (pollData?.campaign) {
              finalCampaign = pollData.campaign;
              if (["COMPLETED", "PARTIAL_FAILURE", "FAILED"].includes(pollData.campaign.status)) {
                break;
              }
            }
          }
        }
      }

      const sentCount =
        (finalCampaign?.pushSent ?? 0) +
        (finalCampaign?.whatsappSent ?? 0) +
        (finalCampaign?.emailSent ?? 0);
      const failedCount =
        (finalCampaign?.pushFailed ?? 0) +
        (finalCampaign?.whatsappFailed ?? 0) +
        (finalCampaign?.emailFailed ?? 0);

      if (finalCampaign?.status === "FAILED" || (sentCount === 0 && failedCount > 0)) {
        showStatusToast("error", "Failed to send notification. Please try again.");
      } else if (finalCampaign?.status === "PARTIAL_FAILURE" || (sentCount > 0 && failedCount > 0)) {
        showStatusToast("warning", "Notification sent, but some deliveries failed.");
      } else if (finalCampaign?.status === "COMPLETED" || sentCount > 0) {
        showStatusToast("success", "Notification sent successfully!");
      } else {
        showStatusToast("warning", "Notification sent, but some deliveries failed.");
      }
    } catch {
      setConfirmOpen(false);
      showStatusToast("error", "Failed to send notification. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <AdminLayout title="Push Notification">
      <div className="w-full space-y-6">
        {/* Page Header */}
        <div>
          <h1 className="text-3xl font-bold text-slate-900">Push Notification</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Send messages to patients via Push Notifications, WhatsApp and Email
          </p>
        </div>

        {/* Main Card */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-7 space-y-6">
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-medium px-4 py-3 flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* 1. Select Notification Recipients */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">Select Notification Recipients</h2>
              
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center font-semibold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] px-3 py-1 rounded-full">
                  Eligible Patients:
                  <span
                    key={estimate?.targetedPatientCount ?? 0}
                    className="ml-1 inline-block tabular-nums animate-in fade-in duration-300"
                  >
                    {estimate?.targetedPatientCount ?? 0}
                  </span>
                </span>
              </div>

            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => setRecipientType("all_patients")}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
                  recipientType === "all_patients"
                    ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm hover:bg-[#D95B2F]/90"
                    : "bg-white text-slate-700 border-slate-200 hover:border-[#D95B2F]/40 hover:bg-[#D95B2F]/5"
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Users size={16} />
                  <span>All Patients</span>
                </span>
                {recipientType === "all_patients" && <Check size={15} />}
              </button>

              <button
                type="button"
                onClick={() => setRecipientType("selected_patients")}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
                  recipientType === "selected_patients"
                    ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm hover:bg-[#D95B2F]/90"
                    : "bg-white text-slate-700 border-slate-200 hover:border-[#D95B2F]/40 hover:bg-[#D95B2F]/5"
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <UserCheck size={16} />
                  <span>Selected Patients ({selectedPatientIds.length})</span>
                </span>
                {recipientType === "selected_patients" && <Check size={15} />}
              </button>

              <button
                type="button"
                onClick={() => setRecipientType("by_location")}
                className={`flex items-center justify-between gap-2 px-4 py-3 rounded-xl text-xs sm:text-sm font-semibold border transition-all cursor-pointer ${
                  recipientType === "by_location"
                    ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm hover:bg-[#D95B2F]/90"
                    : "bg-white text-slate-700 border-slate-200 hover:border-[#D95B2F]/40 hover:bg-[#D95B2F]/5"
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <MapPin size={16} />
                  <span>By Location</span>
                </span>
                {recipientType === "by_location" && <Check size={15} />}
              </button>
            </div>

            {/* Option 2: Selected Patients */}
            {recipientType === "selected_patients" && (
              <div className="rounded-xl border border-[#FCD9C8] bg-[#FFF8F5] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={patientSearch}
                      onChange={(e) => setPatientSearch(e.target.value)}
                      placeholder="Search by name, patient ID, phone, email, or city..."
                      className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F]"
                    />
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <button
                      type="button"
                      onClick={selectAllFilteredPatients}
                      className="font-semibold text-[#D95B2F] hover:underline cursor-pointer"
                    >
                      Select All ({filteredPatients.length})
                    </button>
                    <button
                      type="button"
                      onClick={clearFilteredPatients}
                      className="font-semibold text-slate-500 hover:underline cursor-pointer"
                    >
                      Clear Selection
                    </button>
                  </div>
                </div>

                {selectedPatientRecords.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedPatientRecords.slice(0, 10).map((p) => (
                      <span
                        key={p.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FFF2EC] border border-[#FCD9C8] text-[#D95B2F] text-[11px] font-medium"
                      >
                        {p.name}
                        <button
                          type="button"
                          onClick={() => togglePatientSelection(p.id)}
                          className="hover:text-[#B84720] cursor-pointer"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                    {selectedPatientRecords.length > 10 && (
                      <span className="text-[11px] text-slate-500 font-medium">
                        +{selectedPatientRecords.length - 10} more selected
                      </span>
                    )}
                  </div>
                )}

                <div className="max-h-56 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {patientsLoading ? (
                    <div className="col-span-2 py-6 text-center text-xs text-slate-500 inline-flex items-center justify-center gap-2">
                      <Loader2 size={14} className="animate-spin" /> Loading patients...
                    </div>
                  ) : filteredPatients.length === 0 ? (
                    <div className="col-span-2 py-6 text-center text-xs text-slate-500">
                      No matching patients found.
                    </div>
                  ) : (
                    filteredPatients.map((p) => {
                      const checked = selectedPatientIds.includes(p.id);
                      const loc = [p.city, p.state, p.country].filter(Boolean).join(", ");
                      return (
                        <label
                          key={p.id}
                          className={`flex items-start justify-between gap-2 px-3 py-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            checked
                              ? "bg-[#FFF2EC] border-[#D95B2F] text-slate-900"
                              : "bg-white border-slate-200 hover:border-[#FCD9C8]"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold truncate">
                              {p.name}{" "}
                              {p.patientCode && (
                                <span className="text-[10px] font-normal text-slate-700">({p.patientCode})</span>
                              )}
                            </div>
                            
                          </div>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePatientSelection(p.id)}
                            className="accent-[#D95B2F] mt-0.5 shrink-0"
                          />
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {/* Option 3: By Location */}
            {recipientType === "by_location" && (
              <div className="rounded-xl border border-blue-100 bg-slate-50/60 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-slate-600">
                    Filter patients by Country, Country + State, or Country + State + City.
                  </p>
                  {(filterCountry || filterState || filterCity) && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterCountry("");
                        setFilterState("");
                        setFilterCity("");
                      }}
                      className="text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                    >
                      Clear Filters
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Country</label>
                    <SearchableCombobox
                      value={filterCountry}
                      onChange={(nextCountry) => {
                        setFilterCountry(nextCountry);
                        setFilterState("");
                        setFilterCity("");
                      }}
                      options={countryOptions}
                      placeholder="Select country"
                      searchPlaceholder="Search country..."
                      allowClear
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">State / Province</label>
                    <SearchableCombobox
                      value={filterState}
                      onChange={(nextState) => {
                        setFilterState(nextState);
                        setFilterCity("");
                      }}
                      options={stateOptions}
                      placeholder="All states"
                      searchPlaceholder="Search or type state..."
                      creatable
                      allowClear
                      disabled={!filterCountry}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
                    <SearchableCombobox
                      value={filterCity}
                      onChange={setFilterCity}
                      options={cityOptions}
                      placeholder="All cities"
                      searchPlaceholder="Search or type city..."
                      creatable
                      allowClear
                      disabled={!filterCountry || !filterState}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 2. Compose Message */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Compose Message</h2>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Title <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Hospital Update – Hyderabad"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Message <span className="text-red-500">*</span>
              </label>
              <textarea
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={"Dear Patient,\nOur clinic at Hyderabad will remain open on 26 Dec 2026.\nThank you for your understanding."}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
              <div className="text-right mt-1 text-[11px] text-slate-500 tabular-nums">
                {message.length} / 160
              </div>
            </div>
          </div>

          {/* 3. Delivery Channels */}
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Delivery Channels</h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Push Notification */}
              <div
                onClick={() => setChannels((c) => ({ ...c, push: !c.push }))}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${
                  channels.push
                    ? "border-blue-500 bg-blue-50/50"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="w-8 h-8 rounded-lg bg-blue-100 text-blue-600 flex items-center justify-center">
                    <Bell size={16} />
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      channels.push ? "bg-[#16A34A]" : "bg-[#D1D5DB]"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        channels.push ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </div>
                <div className="text-xs font-bold text-slate-900">Push Notification</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Send to registered devices</div>
                {channelStatus && !channelStatus.push.configured && (
                  <div className="text-[10px] text-amber-700 font-semibold mt-1">VAPID not configured</div>
                )}
              </div>

              {/* WhatsApp */}
              <div
                onClick={() => setChannels((c) => ({ ...c, whatsapp: !c.whatsapp }))}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${
                  channels.whatsapp
                    ? "border-blue-500 bg-blue-50/50"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                    <MessageCircle size={16} />
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      channels.whatsapp ? "bg-[#16A34A]" : "bg-[#D1D5DB]"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        channels.whatsapp ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </div>
                <div className="text-xs font-bold text-slate-900">WhatsApp</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Send to mobile numbers</div>
                {channelStatus && !channelStatus.whatsapp.configured && (
                  <div className="text-[10px] text-amber-700 font-semibold mt-1">OpenWA not configured</div>
                )}
              </div>

              {/* Email */}
              <div
                onClick={() => setChannels((c) => ({ ...c, email: !c.email }))}
                className={`rounded-xl border p-4 cursor-pointer transition-all ${
                  channels.email
                    ? "border-blue-500 bg-blue-50/50"
                    : "border-slate-200 bg-white"
                }`}
              >
                <div className="flex items-center justify-between mb-2.5">
                  <div className="w-8 h-8 rounded-lg bg-sky-50 text-sky-600 flex items-center justify-center">
                    <Mail size={16} />
                  </div>
                  <div
                    className={`w-10 h-5 rounded-full p-0.5 transition-colors ${
                      channels.email ? "bg-[#16A34A]" : "bg-[#D1D5DB]"
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white shadow transition-transform ${
                        channels.email ? "translate-x-5" : "translate-x-0"
                      }`}
                    />
                  </div>
                </div>
                <div className="text-xs font-bold text-slate-900">Email</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Send to registered emails</div>
                {channelStatus && !channelStatus.email.configured && (
                  <div className="text-[10px] text-amber-700 font-semibold mt-1">SMTP not configured</div>
                )}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                if (validateBeforeConfirm()) setConfirmOpen(true);
              }}
              disabled={sending}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#D95B2F] text-white text-xs sm:text-sm font-semibold hover:bg-[#D95B2F]/90 disabled:opacity-50 cursor-pointer shadow-sm"
            >
              {sending && <Loader2 size={15} className="animate-spin" />}
              Send
            </button>
          </div>
        </div>
      </div>

      {/* Preview Modal */}
      {previewOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Message Preview</h3>
              <button type="button" onClick={() => setPreviewOpen(false)}>
                <X size={18} className="text-slate-500 cursor-pointer" />
              </button>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-1.5">
              
              <div className="text-sm font-bold text-slate-900">
                {title.trim() || "Hospital Update"}
              </div>
              <div className="text-xs text-slate-700 whitespace-pre-line">
                {message.trim() || "Your notification message will appear here."}
              </div>
            </div>
            <div className="text-xs text-slate-600 space-y-1">
              <div>Recipients: <strong>{recipientSummaryLabel}</strong></div>
              <div>Channels: <strong>{selectedChannels.join(", ").toUpperCase() || "None"}</strong></div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Confirm Notification</h3>
              <button type="button" onClick={() => setConfirmOpen(false)}>
                <X size={18} className="text-slate-500" />
              </button>
            </div>
            <div className="space-y-2 text-xs bg-blue-50/60 p-4 rounded-xl border border-blue-100">
              <div>
                <strong>Recipients:</strong> {recipientSummaryLabel}
              </div>
              <div><strong>Eligible Patients:</strong> {estimate?.targetedPatientCount ?? 0}</div>
              <div><strong>Channels:</strong> {selectedChannels.join(", ").toUpperCase()}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
              <div className="text-xs font-bold text-slate-900">{title.trim()}</div>
              <div className="text-xs text-slate-600 whitespace-pre-line">{message.trim()}</div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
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
