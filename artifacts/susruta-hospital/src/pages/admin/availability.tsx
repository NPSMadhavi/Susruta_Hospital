import React, { useState, useMemo, useEffect } from "react";
import { Link } from "wouter";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { 
  useListOpenMonths, useOpenMonth,
  useListBlockedDates, useBlockDate, useUnblockDate,
  useListCustomTimings, useDeleteCustomTiming,
  CustomDayTiming
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import {
  Calendar, Plus, X, Clock, Ticket, Check, AlertTriangle, Users,
  Phone, ArrowRight, CheckCircle, Loader2, Save, ShieldAlert, Sparkles, Hash
} from "lucide-react";
import { format, parseISO } from "date-fns";
import { formatToken } from "@/lib/token-utils";

interface OfflineConfig {
  schedulingType: "TIME_BASED" | "TOKEN_BASED";
  tokenMorningEnabled: boolean;
  tokenMorningStart: string;
  tokenMorningEnd: string;
  tokenMorningMaxTokens: number;
  tokenEveningEnabled: boolean;
  tokenEveningStart: string;
  tokenEveningEnd: string;
  tokenEveningMaxTokens: number;
  timeMorningEnabled?: boolean;
  timeMorningStart?: string;
  timeMorningEnd?: string;
  timeEveningEnabled?: boolean;
  timeEveningStart?: string;
  timeEveningEnd?: string;
  timeSlotIntervalMinutes?: number;
}

export default function AdminAvailability() {
  const queryClient = useQueryClient();
  const todayStr = format(new Date(), "yyyy-MM-dd");

  // ── OFFLINE SCHEDULING CONFIG (TIME_BASED vs TOKEN_BASED) ──
  const [config, setConfig] = useState<OfflineConfig>({
    schedulingType: "TIME_BASED",
    tokenMorningEnabled: true,
    tokenMorningStart: "10:00 AM",
    tokenMorningEnd: "01:30 PM",
    tokenMorningMaxTokens: 30,
    tokenEveningEnabled: true,
    tokenEveningStart: "06:00 PM",
    tokenEveningEnd: "10:00 PM",
    tokenEveningMaxTokens: 40,
    timeMorningEnabled: true,
    timeMorningStart: "10:00 AM",
    timeMorningEnd: "01:30 PM",
    timeEveningEnabled: true,
    timeEveningStart: "06:00 PM",
    timeEveningEnd: "10:00 PM",
    timeSlotIntervalMinutes: 15,
  });
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configSavedToast, setConfigSavedToast] = useState(false);

  // Switch Mode Confirmation Dialog State
  const [pendingModeSwitch, setPendingModeSwitch] = useState<"TIME_BASED" | "TOKEN_BASED" | null>(null);
  const [isSwitchModalOpen, setIsSwitchModalOpen] = useState(false);
  const [futureApptInfo, setFutureApptInfo] = useState<{ count: number; timeBased: number; tokenBased: number } | null>(null);
  const [checkingAppts, setCheckingAppts] = useState(false);

  const fetchConfig = async () => {
    try {
      setLoadingConfig(true);
      const res = await fetch("/api/availability/offline-config", { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setConfig(data);
      }
    } catch (err) {
      console.error("Failed to load offline configuration:", err);
    } finally {
      setLoadingConfig(false);
    }
  };

  useEffect(() => {
    fetchConfig();
  }, []);

  const handleSelectMode = async (targetMode: "TIME_BASED" | "TOKEN_BASED") => {
    if (targetMode === config.schedulingType) return;

    // Check future appointments before switching
    setPendingModeSwitch(targetMode);
    setCheckingAppts(true);
    setIsSwitchModalOpen(true);

    try {
      const res = await fetch("/api/availability/offline-config/active-appointments-check", { credentials: "include" });
      if (res.ok) {
        const data = await res.json();
        setFutureApptInfo({
          count: data.futureAppointmentsCount || 0,
          timeBased: data.timeBasedCount || 0,
          tokenBased: data.tokenBasedCount || 0,
        });
      }
    } catch (err) {
      console.error("Failed to check active appointments:", err);
    } finally {
      setCheckingAppts(false);
    }
  };

  const handleConfirmModeSwitch = async () => {
    if (!pendingModeSwitch) return;
    try {
      setSavingConfig(true);
      const res = await fetch("/api/availability/offline-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ schedulingType: pendingModeSwitch }),
      });
      if (res.ok) {
        const updated = await res.json();
        setConfig(updated);
        setIsSwitchModalOpen(false);
        setPendingModeSwitch(null);
        queryClient.invalidateQueries({ queryKey: ["/api/appointments/offline/slots-status"] });
        queryClient.invalidateQueries({ queryKey: ["/api/availability/slots"] });
      }
    } catch (err) {
      console.error("Failed to update scheduling type:", err);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveTokenConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSavingConfig(true);
      const res = await fetch("/api/availability/offline-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          tokenMorningEnabled: config.tokenMorningEnabled,
          tokenMorningStart: config.tokenMorningStart,
          tokenMorningEnd: config.tokenMorningEnd,
          tokenMorningMaxTokens: Number(config.tokenMorningMaxTokens),
          tokenEveningEnabled: config.tokenEveningEnabled,
          tokenEveningStart: config.tokenEveningStart,
          tokenEveningEnd: config.tokenEveningEnd,
          tokenEveningMaxTokens: Number(config.tokenEveningMaxTokens),
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        setConfig(updated);
        setConfigSavedToast(true);
        setTimeout(() => setConfigSavedToast(false), 3000);
        queryClient.invalidateQueries({ queryKey: ["/api/appointments/offline/slots-status"] });
      }
    } catch (err) {
      console.error("Failed to save token session config:", err);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveTimeConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSavingConfig(true);
      const res = await fetch("/api/availability/offline-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          timeMorningEnabled: config.timeMorningEnabled ?? true,
          timeMorningStart: config.timeMorningStart || "10:00 AM",
          timeMorningEnd: config.timeMorningEnd || "01:30 PM",
          timeEveningEnabled: config.timeEveningEnabled ?? true,
          timeEveningStart: config.timeEveningStart || "06:00 PM",
          timeEveningEnd: config.timeEveningEnd || "10:00 PM",
          timeSlotIntervalMinutes: Number(config.timeSlotIntervalMinutes) || 15,
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        setConfig(updated);
        setConfigSavedToast(true);
        setTimeout(() => setConfigSavedToast(false), 3000);
        queryClient.invalidateQueries({ queryKey: ["/api/appointments/offline/slots-status"] });
        queryClient.invalidateQueries({ queryKey: ["/api/availability/slots"] });
      }
    } catch (err) {
      console.error("Failed to save time session config:", err);
    } finally {
      setSavingConfig(false);
    }
  };

  // ── Months (Shared) ──
  const { data: openMonths = [] } = useListOpenMonths();
  const openMonthMut = useOpenMonth();

  // ── Blocked Dates (Shared) ──
  const { data: blockedDates = [] } = useListBlockedDates();
  const blockDateMut = useBlockDate();
  const unblockDateMut = useUnblockDate();

  // ── Custom Day Timings (Shared) ──
  const { data: customTimings = [] } = useListCustomTimings();
  const deleteCustomTimingMut = useDeleteCustomTiming();
  
  // Modal state for blocking a date
  const [isBlockModalOpen, setIsBlockModalOpen] = useState(false);
  const [newBlockedDate, setNewBlockedDate] = useState("");
  const [blockReason, setBlockReason] = useState("");
  const [toastMsg, setToastMsg] = useState<{ text: string; type: "success" | "error" } | null>(null);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 5000);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  // Modal state for custom day timing
  const [isCustomTimingModalOpen, setIsCustomTimingModalOpen] = useState(false);
  const [customDate, setCustomDate] = useState("");
  const [morningEnabled, setMorningEnabled] = useState(true);
  const [morningStart, setMorningStart] = useState("10:00 AM");
  const [morningEnd, setMorningEnd] = useState("01:30 PM");
  const [eveningEnabled, setEveningEnabled] = useState(true);
  const [eveningStart, setEveningStart] = useState("06:00 PM");
  const [eveningEnd, setEveningEnd] = useState("10:00 PM");
  const [slotIntervalMinutes, setSlotIntervalMinutes] = useState(30);
  const [morningMaxTokens, setMorningMaxTokens] = useState(30);
  const [eveningMaxTokens, setEveningMaxTokens] = useState(40);
  const [timingNote, setTimingNote] = useState("");
  const [customTimingError, setCustomTimingError] = useState("");
  const [savingCustomTiming, setSavingCustomTiming] = useState(false);

  const resetCustomTimingForm = () => {
    setCustomDate("");
    setMorningEnabled(true);
    setMorningStart("10:00 AM");
    setMorningEnd("01:30 PM");
    setEveningEnabled(true);
    setEveningStart("06:00 PM");
    setEveningEnd("10:00 PM");
    setSlotIntervalMinutes(30);
    setMorningMaxTokens(config.tokenMorningMaxTokens || 30);
    setEveningMaxTokens(config.tokenEveningMaxTokens || 40);
    setTimingNote("");
    setCustomTimingError("");
  };

  const handleEditCustomTiming = (timing: CustomDayTiming) => {
    setCustomDate(timing.date);
    setMorningEnabled(timing.morningEnabled);
    setMorningStart(timing.morningStart);
    setMorningEnd(timing.morningEnd);
    setEveningEnabled(timing.eveningEnabled);
    setEveningStart(timing.eveningStart);
    setEveningEnd(timing.eveningEnd);
    setSlotIntervalMinutes(timing.slotIntervalMinutes || 30);
    setMorningMaxTokens(timing.morningMaxTokens || 30);
    setEveningMaxTokens(timing.eveningMaxTokens || 40);
    setTimingNote(timing.note || "");
    setCustomTimingError("");
    setIsCustomTimingModalOpen(true);
  };

  const handleSaveCustomTiming = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customDate) return;
    setCustomTimingError("");
    setSavingCustomTiming(true);

    try {
      const res = await fetch("/api/availability/custom-timings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          date: customDate,
          morningEnabled,
          morningStart,
          morningEnd,
          eveningEnabled,
          eveningStart,
          eveningEnd,
          slotIntervalMinutes: Number(slotIntervalMinutes) || 30,
          morningMaxTokens: Number(morningMaxTokens) || 30,
          eveningMaxTokens: Number(eveningMaxTokens) || 40,
          note: timingNote || null,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setCustomTimingError(data?.message || "Failed to save custom timing.");
        return;
      }

      resetCustomTimingForm();
      setIsCustomTimingModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/availability/custom-timings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/availability/slots"] });
      queryClient.invalidateQueries({ queryKey: ["/api/appointments/offline/slots-status"] });
    } catch (err: any) {
      setCustomTimingError(err.message || "Network error saving custom timing.");
    } finally {
      setSavingCustomTiming(false);
    }
  };

  const handleDeleteCustomTiming = (id: number) => {
    deleteCustomTimingMut.mutate(
      { id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/availability/custom-timings"] });
          queryClient.invalidateQueries({ queryKey: ["/api/availability/slots"] });
          queryClient.invalidateQueries({ queryKey: ["/api/appointments/offline/slots-status"] });
        },
      }
    );
  };

  // Determine year to display (e.g. 2026 or current year)
  const currentYear = useMemo(() => {
    if (openMonths.length > 0) {
      const y = parseInt(openMonths[0].month.split("-")[0], 10);
      if (!isNaN(y)) return y;
    }
    return new Date().getFullYear();
  }, [openMonths]);

  // All 12 months for the year
  const allMonths = useMemo(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const monthNum = String(i + 1).padStart(2, "0");
      return `${currentYear}-${monthNum}`;
    });
  }, [currentYear]);

  // Map of month -> isOpen status
  const monthStatusMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const m of openMonths) {
      map.set(m.month, m.isOpen !== false);
    }
    return map;
  }, [openMonths]);

  const handleToggleMonth = (monthKey: string, currentIsOpen: boolean) => {
    const targetStatus = !currentIsOpen;
    openMonthMut.mutate(
      { data: { month: monthKey, isOpen: targetStatus } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/availability/months"] });
        },
      }
    );
  };

  const handleBlockDate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBlockedDate || newBlockedDate < todayStr) return;
    blockDateMut.mutate(
      { data: { date: newBlockedDate, reason: blockReason || "Hospital Holiday" } },
      {
        onSuccess: (res: any) => {
          const sentCount = res?.emailsSent ?? 0;
          setNewBlockedDate("");
          setBlockReason("");
          setIsBlockModalOpen(false);
          queryClient.invalidateQueries({ queryKey: ["/api/availability/blocked-dates"] });
          if (sentCount > 0) {
            setToastMsg({
              text: `Date blocked successfully! Notice email sent to ${sentCount} patient(s).`,
              type: "success",
            });
          } else {
            setToastMsg({
              text: "Date blocked successfully.",
              type: "success",
            });
          }
        },
        onError: () => {
          setToastMsg({ text: "Failed to block date. Please try again.", type: "error" });
        },
      }
    );
  };

  const handleUnblockDate = (id: number) => {
    unblockDateMut.mutate(
      { id },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: ["/api/availability/blocked-dates"] });
          setToastMsg({ text: "Date unblocked successfully.", type: "success" });
        },
        onError: () => {
          setToastMsg({ text: "Failed to unblock date. Please try again.", type: "error" });
        },
      }
    );
  };

  const isTimeBased = config.schedulingType === "TIME_BASED";
  const isTokenBased = config.schedulingType === "TOKEN_BASED";

  return (
    <AdminLayout>
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold text-[#1E293B]">Offline Consultation Slots</h1>
          <p className="text-sm text-[#64748B] mt-1">
            Configure offline appointment scheduling, session capacities, open months, custom timings, and blocked dates.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/admin/offline-register"
            className="bg-[#D95B2F] hover:bg-[#C84F27] text-white px-5 py-2.5 rounded-xl font-bold text-sm shadow-md transition-all flex items-center gap-2 active:scale-95"
          >
            <Plus size={15} />
            New Offline Register
          </Link>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          1. OFFLINE CONSULTATION TYPE SELECTION (Option A vs Option B)
      ══════════════════════════════════════════════════════════════ */}
      <div className="mb-8">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-base font-bold text-[#1E293B] tracking-wide">
              Offline Consultation Scheduling System
            </h2>
            <p className="text-xs text-[#64748B]">
              Select the active consultation scheduling method for Susruta Hospital offline appointments.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Option A: Time-Based Offline Consultation */}
          <div
            onClick={() => handleSelectMode("TIME_BASED")}
            className={`relative rounded-2xl p-5 border-2 transition-all cursor-pointer select-none ${
              isTimeBased
                ? "border-[#1a3d2b] bg-white shadow-lg ring-2 ring-[#1a3d2b]/15"
                : "border-[#EDEFEB] bg-white hover:border-gray-300 hover:shadow-sm"
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                    isTimeBased
                      ? "bg-[#1a3d2b] text-white shadow-sm"
                      : "bg-gray-100 text-gray-500"
                  }`}
                >
                  <Clock size={22} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-base text-[#1E293B]">Time-Based Consultation</h3>
                    <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                      Existing
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    Manage appointments using fixed time slots and consultation durations.
                  </p>
                </div>
              </div>

              {isTimeBased && (
                <div className="w-6 h-6 rounded-full bg-[#1a3d2b] text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Check size={14} strokeWidth={3} />
                </div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs">
              <span className="font-medium text-[#64748B]">Fixed Slot Intervals (15 / 30 mins)</span>
              {isTimeBased ? (
                <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-100">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Active Mode
                </span>
              ) : (
                <span className="text-gray-400 font-semibold group-hover:text-gray-600">Click to Select</span>
              )}
            </div>
          </div>

          {/* Option B: Token-Based Offline Consultation */}
          <div
            onClick={() => handleSelectMode("TOKEN_BASED")}
            className={`relative rounded-2xl p-5 border-2 transition-all cursor-pointer select-none ${
              isTokenBased
                ? "border-[#D95B2F] bg-white shadow-lg ring-2 ring-[#D95B2F]/15"
                : "border-[#EDEFEB] bg-white hover:border-gray-300 hover:shadow-sm"
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                    isTokenBased
                      ? "bg-[#D95B2F] text-white shadow-sm"
                      : "bg-gray-100 text-gray-500"
                  }`}
                >
                  <Ticket size={22} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-base text-[#1E293B]">Token-Based Consultation</h3>
                    <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 border border-orange-200">
                      New
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    Manage appointments using a maximum number of patient tokens per session.
                  </p>
                </div>
              </div>

              {isTokenBased && (
                <div className="w-6 h-6 rounded-full bg-[#D95B2F] text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Check size={14} strokeWidth={3} />
                </div>
              )}
            </div>

            <div className="mt-4 pt-3 border-t border-[#F1F5F9] flex items-center justify-between text-xs">
              <span className="font-medium text-[#64748B]">Session Max Tokens (e.g. 30 / 40 per session)</span>
              {isTokenBased ? (
                <span className="inline-flex items-center gap-1.5 font-bold text-[#D95B2F] bg-orange-50 px-2 py-0.5 rounded-md border border-orange-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D95B2F]" />
                  Active Mode
                </span>
              ) : (
                <span className="text-gray-400 font-semibold group-hover:text-gray-600">Click to Select</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          2. SELECTED MODE CONFIGURATION PANEL
      ══════════════════════════════════════════════════════════════ */}
      {isTimeBased ? (
        /* OPTION A: TIME-BASED SESSION CONFIGURATION */
        <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm mb-8 animate-in fade-in duration-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <div className="flex items-center gap-2">
                <Clock size={18} className="text-[#1a3d2b]" />
                <h2 className="text-base font-bold text-[#1E293B]">Time-Based Session Configuration</h2>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Configure session timings and slot duration. Fixed duration time slots are generated in time mode.
              </p>
            </div>
            {configSavedToast && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full animate-in fade-in">
                <CheckCircle size={14} /> Session Configuration Saved!
              </span>
            )}
          </div>

          <form onSubmit={handleSaveTimeConfig} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Morning Session Configuration */}
              <div className="p-5 rounded-2xl bg-gray-50/70 border border-gray-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#D95B2F]" />
                    <span className="font-bold text-sm text-[#1E293B]">Morning Session</span>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.timeMorningEnabled !== false}
                      onChange={(e) => setConfig({ ...config, timeMorningEnabled: e.target.checked })}
                      className="rounded text-[#D95B2F] focus:ring-[#D95B2F]"
                    />
                    Enable Session
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">Start Time</label>
                    <input
                      type="text"
                      disabled={config.timeMorningEnabled === false}
                      value={config.timeMorningStart || "10:00 AM"}
                      onChange={(e) => setConfig({ ...config, timeMorningStart: e.target.value })}
                      placeholder="e.g. 10:00 AM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">End Time</label>
                    <input
                      type="text"
                      disabled={config.timeMorningEnabled === false}
                      value={config.timeMorningEnd || "01:30 PM"}
                      onChange={(e) => setConfig({ ...config, timeMorningEnd: e.target.value })}
                      placeholder="e.g. 01:30 PM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#64748B] mb-1">Slot Interval (Minutes)</label>
                  <select
                    disabled={config.timeMorningEnabled === false}
                    value={config.timeSlotIntervalMinutes || 15}
                    onChange={(e) => setConfig({ ...config, timeSlotIntervalMinutes: parseInt(e.target.value, 10) || 15 })}
                    className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs font-bold text-[#1E293B] bg-white disabled:bg-gray-100"
                  >
                    <option value={15}>15 Minutes per Slot</option>
                    <option value={30}>30 Minutes per Slot</option>
                  </select>
                  <span className="text-[10px] text-gray-500 mt-0.5 block">
                    Fixed consultation slot interval (e.g. 15 or 30 minutes).
                  </span>
                </div>
              </div>

              {/* Evening Session Configuration */}
              <div className="p-5 rounded-2xl bg-gray-50/70 border border-gray-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#1a3d2b]" />
                    <span className="font-bold text-sm text-[#1E293B]">Evening Session</span>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.timeEveningEnabled !== false}
                      onChange={(e) => setConfig({ ...config, timeEveningEnabled: e.target.checked })}
                      className="rounded text-[#D95B2F] focus:ring-[#D95B2F]"
                    />
                    Enable Session
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">Start Time</label>
                    <input
                      type="text"
                      disabled={config.timeEveningEnabled === false}
                      value={config.timeEveningStart || "06:00 PM"}
                      onChange={(e) => setConfig({ ...config, timeEveningStart: e.target.value })}
                      placeholder="e.g. 06:00 PM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">End Time</label>
                    <input
                      type="text"
                      disabled={config.timeEveningEnabled === false}
                      value={config.timeEveningEnd || "10:00 PM"}
                      onChange={(e) => setConfig({ ...config, timeEveningEnd: e.target.value })}
                      placeholder="e.g. 10:00 PM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#64748B] mb-1">Slot Interval (Minutes)</label>
                  <select
                    disabled={config.timeEveningEnabled === false}
                    value={config.timeSlotIntervalMinutes || 15}
                    onChange={(e) => setConfig({ ...config, timeSlotIntervalMinutes: parseInt(e.target.value, 10) || 15 })}
                    className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs font-bold text-[#1E293B] bg-white disabled:bg-gray-100"
                  >
                    <option value={15}>15 Minutes per Slot</option>
                    <option value={30}>30 Minutes per Slot</option>
                  </select>
                  <span className="text-[10px] text-gray-500 mt-0.5 block">
                    Fixed consultation slot interval (e.g. 15 or 30 minutes).
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                type="submit"
                disabled={savingConfig}
                className="bg-[#D95B2F] hover:bg-[#c04e26] text-white px-6 py-2.5 rounded-xl text-xs font-bold shadow-md flex items-center gap-2 cursor-pointer"
              >
                {savingConfig ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save Session Configuration
              </Button>
            </div>
          </form>
        </div>
      ) : (
        /* OPTION B: TOKEN-BASED SESSION CONFIGURATION (NEW) */
        <div className="bg-white rounded-2xl border border-orange-200 p-6 shadow-sm mb-8 animate-in fade-in duration-200">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <div className="flex items-center gap-2">
                <Ticket size={18} className="text-[#D95B2F]" />
                <h2 className="text-base font-bold text-[#1E293B]">Token-Based Session Configuration</h2>
              </div>
              <p className="text-xs text-[#64748B] mt-0.5">
                Configure session timings and maximum token capacity. No slot durations are generated in token mode.
              </p>
            </div>
            {configSavedToast && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full animate-in fade-in">
                <CheckCircle size={14} /> Session Configuration Saved!
              </span>
            )}
          </div>

          <form onSubmit={handleSaveTokenConfig} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Morning Session Configuration */}
              <div className="p-5 rounded-2xl bg-orange-50/40 border border-orange-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#D95B2F]" />
                    <span className="font-bold text-sm text-[#1E293B]">Morning Session</span>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.tokenMorningEnabled}
                      onChange={(e) => setConfig({ ...config, tokenMorningEnabled: e.target.checked })}
                      className="rounded text-[#D95B2F] focus:ring-[#D95B2F]"
                    />
                    Enable Session
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">Start Time</label>
                    <input
                      type="text"
                      disabled={!config.tokenMorningEnabled}
                      value={config.tokenMorningStart}
                      onChange={(e) => setConfig({ ...config, tokenMorningStart: e.target.value })}
                      placeholder="e.g. 10:00 AM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">End Time</label>
                    <input
                      type="text"
                      disabled={!config.tokenMorningEnabled}
                      value={config.tokenMorningEnd}
                      onChange={(e) => setConfig({ ...config, tokenMorningEnd: e.target.value })}
                      placeholder="e.g. 01:30 PM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#64748B] mb-1">Maximum Tokens</label>
                  <input
                    type="number"
                    min="1"
                    disabled={!config.tokenMorningEnabled}
                    value={config.tokenMorningMaxTokens}
                    onChange={(e) => setConfig({ ...config, tokenMorningMaxTokens: parseInt(e.target.value, 10) || 1 })}
                    className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs font-bold text-[#1E293B] bg-white disabled:bg-gray-100"
                  />
                  <span className="text-[10px] text-gray-500 mt-0.5 block">
                    Total patient tokens permitted for morning consultations (e.g. 30).
                  </span>
                </div>
              </div>

              {/* Evening Session Configuration */}
              <div className="p-5 rounded-2xl bg-orange-50/40 border border-orange-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#1a3d2b]" />
                    <span className="font-bold text-sm text-[#1E293B]">Evening Session</span>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={config.tokenEveningEnabled}
                      onChange={(e) => setConfig({ ...config, tokenEveningEnabled: e.target.checked })}
                      className="rounded text-[#D95B2F] focus:ring-[#D95B2F]"
                    />
                    Enable Session
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">Start Time</label>
                    <input
                      type="text"
                      disabled={!config.tokenEveningEnabled}
                      value={config.tokenEveningStart}
                      onChange={(e) => setConfig({ ...config, tokenEveningStart: e.target.value })}
                      placeholder="e.g. 06:00 PM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[#64748B] mb-1">End Time</label>
                    <input
                      type="text"
                      disabled={!config.tokenEveningEnabled}
                      value={config.tokenEveningEnd}
                      onChange={(e) => setConfig({ ...config, tokenEveningEnd: e.target.value })}
                      placeholder="e.g. 10:00 PM"
                      className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs text-[#1E293B] bg-white disabled:bg-gray-100"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#64748B] mb-1">Maximum Tokens</label>
                  <input
                    type="number"
                    min="1"
                    disabled={!config.tokenEveningEnabled}
                    value={config.tokenEveningMaxTokens}
                    onChange={(e) => setConfig({ ...config, tokenEveningMaxTokens: parseInt(e.target.value, 10) || 1 })}
                    className="w-full px-3 py-2 rounded-xl border border-gray-300 text-xs font-bold text-[#1E293B] bg-white disabled:bg-gray-100"
                  />
                  <span className="text-[10px] text-gray-500 mt-0.5 block">
                    Default: 6:00 PM – 10:00 PM with 40 maximum tokens.
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                type="submit"
                disabled={savingConfig}
                className="bg-[#D95B2F] hover:bg-[#c04e26] text-white px-6 py-2.5 rounded-xl text-xs font-bold shadow-md flex items-center gap-2 cursor-pointer"
              >
                {savingConfig ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Save Session Configuration
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════
          3. OPEN MONTHS SECTION (Shared by both modes)
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#EDEFEB] p-6 shadow-sm mb-8">
        <div className="mb-5">
          <h2 className="text-base font-bold text-[#1E293B] tracking-wider">
            Open Months
          </h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Control which months are available for patient appointment booking. Shared across both Time-Based and Token-Based scheduling.
          </p>
        </div>

        {/* Grid of All Months */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {allMonths.map((monthKey) => {
            const currentMonthStr = format(new Date(), "yyyy-MM");
            const isPast = monthKey < currentMonthStr;
            const isOpen = !isPast && (monthStatusMap.has(monthKey) ? monthStatusMap.get(monthKey)! : true);
            const monthDate = parseISO(`${monthKey}-01`);
            const monthLabel = format(monthDate, "MMMM yyyy");

            return (
              <div
                key={monthKey}
                className={`border rounded-xl p-4 flex flex-col justify-between transition-all ${
                  isPast
                    ? "border-gray-200 bg-gray-50/60 opacity-60"
                    : "border-[#EDEFEB] bg-white hover:border-[#CBD5E1]"
                }`}
              >
                <div>
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        isPast
                          ? "bg-gray-100 text-gray-400 border border-gray-200"
                          : isOpen
                          ? "bg-emerald-50 text-emerald-600 border border-emerald-100"
                          : "bg-red-50 text-red-500 border border-red-100"
                      }`}
                    >
                      <Calendar size={18} />
                    </div>

                    <div className="min-w-0 flex-1">
                      <h3 className="font-bold text-sm text-[#1E293B] leading-tight truncate">
                        {monthLabel}
                      </h3>
                      <div className="mt-1">
                        {isPast ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-gray-400">
                            <span className="w-1.5 h-1.5 rounded-full bg-gray-400 inline-block" />
                            Past
                          </span>
                        ) : isOpen ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-600">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
                            Open
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-red-500">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block" />
                            CLOSE
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-[#64748B] mt-3">
                    {isPast
                      ? "Past month. Bookings disabled."
                      : isOpen
                      ? "Patients can book appointments."
                      : "Bookings closed."}
                  </p>
                </div>

                <div className="mt-4 pt-2 border-t border-[#F1F5F9]">
                  {isPast ? (
                    <span className="text-xs font-semibold text-gray-400">
                      Disabled (Past Month)
                    </span>
                  ) : isOpen ? (
                    <button
                      type="button"
                      onClick={() => handleToggleMonth(monthKey, true)}
                      className="text-xs font-semibold text-red-500 hover:text-red-700 transition-colors cursor-pointer"
                    >
                      Close Month
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleToggleMonth(monthKey, false)}
                      className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 transition-colors cursor-pointer"
                    >
                      Open Month
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          4. CUSTOM DAY TIMINGS SECTION (Shared by both modes)
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#EDEFEB] p-6 shadow-sm mb-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-base font-bold text-[#1E293B] tracking-wider flex items-center gap-2">
              <Clock size={18} className="text-[#D95B2F]" />
              Custom Day Timings
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Set special consultation hours {isTokenBased ? "and maximum token capacities" : "or custom slot intervals"} for a particular date. Overrides default session configurations.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              resetCustomTimingForm();
              setIsCustomTimingModalOpen(true);
            }}
            className="bg-[#D95B2F] hover:bg-[#C84F27] text-white px-5 py-2.5 rounded-xl font-bold text-sm shadow-md transition-all flex items-center gap-2 active:scale-95 cursor-pointer"
          >
            <Plus size={14} />
            Set Custom Timing
          </button>
        </div>

        {/* Custom Timings Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-[#EDEFEB] text-[12px] font-bold text-[#94A3B8] tracking-wider">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Day</th>
                <th className="py-3 px-4">Morning Session</th>
                <th className="py-3 px-4">Evening Session</th>
                <th className="py-3 px-4">{isTokenBased ? "Max Tokens" : "Interval"}</th>
                <th className="py-3 px-4">Note / Reason</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDEFEB] text-xs">
              {customTimings.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-[#94A3B8]">
                    No custom day timings configured. Default timings apply.
                  </td>
                </tr>
              ) : (
                customTimings.map((c) => {
                  const parsed = parseISO(c.date);
                  const formattedDate = format(parsed, "dd MMM yyyy").toUpperCase();
                  const dayName = format(parsed, "EEEE");

                  return (
                    <tr key={c.id} className="hover:bg-[#F8F9FA] transition-colors">
                      <td className="py-3.5 px-4 font-bold text-[#334155]">
                        {formattedDate}
                      </td>
                      <td className="py-3.5 px-4 text-[#64748B]">
                        {dayName}
                      </td>
                      <td className="py-3.5 px-4">
                        {c.morningEnabled ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100 font-semibold">
                            {c.morningStart} - {c.morningEnd}
                          </span>
                        ) : (
                          <span className="text-red-500 font-semibold bg-red-50 px-2 py-0.5 rounded border border-red-100">Closed</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {c.eveningEnabled ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-100 font-semibold">
                            {c.eveningStart} - {c.eveningEnd}
                          </span>
                        ) : (
                          <span className="text-red-500 font-semibold bg-red-50 px-2 py-0.5 rounded border border-red-100">Closed</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-[#64748B] font-semibold">
                        {isTokenBased ? (
                          <span className="inline-flex items-center gap-1 text-[#D95B2F] bg-orange-50 px-2 py-0.5 rounded border border-orange-100">
                            M: {c.morningMaxTokens || 30} | E: {c.eveningMaxTokens || 40}
                          </span>
                        ) : (
                          `${c.slotIntervalMinutes || 30} mins`
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-[#64748B]">
                        {c.note || "—"}
                      </td>
                      <td className="py-3.5 px-4 text-right space-x-3">
                        <button
                          type="button"
                          onClick={() => handleEditCustomTiming(c)}
                          className="px-3 py-1 rounded-lg border border-[#EDEFEB] text-xs font-bold text-blue-600 bg-white hover:bg-blue-50 transition-colors cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteCustomTiming(c.id)}
                          className="px-3 py-1 rounded-lg border border-[#EDEFEB] text-xs font-bold text-[#D95B2F] bg-white hover:bg-[#D95B2F]/10 transition-colors cursor-pointer"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          5. BLOCKED DATES SECTION (Shared by both modes)
      ══════════════════════════════════════════════════════════════ */}
      <div className="bg-white rounded-2xl border border-[#EDEFEB] p-6 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-base font-bold text-[#1E293B] tracking-wider">
              Blocked Dates
            </h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Prevent bookings on hospital holidays, doctor leaves, and unavailable days. Existing bookings are safely preserved.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setIsBlockModalOpen(true)}
            className="bg-[#D95B2F] hover:bg-[#C84F27] text-white px-5 py-2.5 rounded-xl font-bold text-sm shadow-md transition-all flex items-center gap-2 active:scale-95 cursor-pointer"
          >
            <Plus size={14} />
            Block Date
          </button>
        </div>

        {/* Blocked Dates Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-[#EDEFEB] text-[12px] font-bold text-[#94A3B8] tracking-wider">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Day</th>
                <th className="py-3 px-4">Reason</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EDEFEB] text-xs">
              {blockedDates.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[#94A3B8]">
                    No blocked dates recorded.
                  </td>
                </tr>
              ) : (
                blockedDates.map((b) => {
                  const parsed = parseISO(b.date);
                  const formattedDate = format(parsed, "dd MMM yyyy").toUpperCase();
                  const dayName = format(parsed, "EEEE");

                  return (
                    <tr key={b.id} className="hover:bg-[#F8F9FA] transition-colors">
                      <td className="py-3.5 px-4 font-bold text-[#334155]">
                        {formattedDate}
                      </td>
                      <td className="py-3.5 px-4 text-[#64748B]">
                        {dayName}
                      </td>
                      <td className="py-3.5 px-4 text-[#64748B]">
                        {b.reason || "Hospital Holiday"}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold bg-red-50 text-red-500 border border-red-100">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                          BLOCKED
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleUnblockDate(b.id)}
                          className="px-4 py-1.5 rounded-xl border border-[#EDEFEB] text-xs font-bold text-[#D95B2F] bg-white hover:bg-[#D95B2F]/10 transition-colors cursor-pointer"
                        >
                          Unblock
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ══════════════════════════════════════════════════════════════
          MODAL: MODE SWITCH CONFIRMATION DIALOG
      ══════════════════════════════════════════════════════════════ */}
      {isSwitchModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl border border-[#EDEFEB] shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#EDEFEB]">
              <h3 className="font-bold text-base text-[#1E293B] flex items-center gap-2">
                <ShieldAlert size={20} className="text-[#D95B2F]" />
                Switch Consultation Scheduling Mode
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsSwitchModalOpen(false);
                  setPendingModeSwitch(null);
                }}
                className="text-[#94A3B8] hover:text-[#334155] p-1 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-sm text-[#475569]">
                You are switching the active offline scheduling mode to:
              </p>

              <div className="p-3.5 rounded-xl bg-orange-50 border border-orange-200 flex items-center gap-3">
                {pendingModeSwitch === "TOKEN_BASED" ? (
                  <Ticket size={24} className="text-[#D95B2F] shrink-0" />
                ) : (
                  <Clock size={24} className="text-[#1a3d2b] shrink-0" />
                )}
                <div>
                  <h4 className="font-bold text-sm text-[#1E293B]">
                    {pendingModeSwitch === "TOKEN_BASED" ? "Option B: Token-Based Consultation" : "Option A: Time-Based Consultation"}
                  </h4>
                  <p className="text-xs text-[#64748B]">
                    {pendingModeSwitch === "TOKEN_BASED"
                      ? "Appointments will be scheduled using maximum tokens per session without fixed duration slots."
                      : "Appointments will use fixed time slots and consultation durations (15/30 mins)."}
                  </p>
                </div>
              </div>

              {checkingAppts ? (
                <div className="flex items-center gap-2 text-xs text-gray-500 py-2">
                  <Loader2 size={14} className="animate-spin text-[#D95B2F]" />
                  Checking existing future appointments…
                </div>
              ) : futureApptInfo && futureApptInfo.count > 0 ? (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold">
                    <AlertTriangle size={15} className="shrink-0 text-amber-600" />
                    <span>{futureApptInfo.count} Active Future Appointment(s) Found</span>
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    Existing appointments will remain intact and will NOT be modified or deleted. New patient bookings from both Admin Offline Register and Patient Portal will use the new mode.
                  </p>
                </div>
              ) : (
                <p className="text-xs text-emerald-700 bg-emerald-50 p-2.5 rounded-lg border border-emerald-100">
                  ✓ No scheduling conflicts detected. Switching applies to future registrations.
                </p>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setIsSwitchModalOpen(false);
                    setPendingModeSwitch(null);
                  }}
                  className="rounded-xl text-xs cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={savingConfig}
                  onClick={handleConfirmModeSwitch}
                  className="bg-[#D95B2F] hover:bg-[#c04e26] text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  {savingConfig ? <Loader2 size={14} className="animate-spin mr-1" /> : null}
                  Confirm & Switch Mode
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════
          MODAL: SET CUSTOM DAY TIMINGS (Supports Both Modes)
      ══════════════════════════════════════════════════════════════ */}
      {isCustomTimingModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-[#EDEFEB] shadow-xl w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#EDEFEB]">
              <h3 className="font-bold text-base text-[#1E293B] flex items-center gap-2">
                <Clock size={18} className="text-[#D95B2F]" />
                Set Custom Timing for a Particular Day
              </h3>
              <button
                type="button"
                onClick={() => setIsCustomTimingModalOpen(false)}
                className="text-[#94A3B8] hover:text-[#334155] p-1 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveCustomTiming} className="p-6 space-y-4 max-h-[85vh] overflow-y-auto">
              {customTimingError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-600 flex items-center gap-2">
                  <AlertTriangle size={15} className="shrink-0 text-red-500" />
                  <span>{customTimingError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#475569] tracking-wider mb-1.5">
                  Select Date *
                </label>
                <input
                  type="date"
                  required
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B]"
                />
              </div>

              {/* Morning Session */}
              <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#1E293B]">Morning Session</span>
                  <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={morningEnabled}
                      onChange={(e) => setMorningEnabled(e.target.checked)}
                      className="rounded text-[#D95B2F]"
                    />
                    Enable Session
                  </label>
                </div>
                {morningEnabled && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Start Time</label>
                        <input
                          type="text"
                          placeholder="e.g. 10:00 AM"
                          value={morningStart}
                          onChange={(e) => setMorningStart(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs text-[#1E293B]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#64748B] mb-1">End Time</label>
                        <input
                          type="text"
                          placeholder="e.g. 01:30 PM"
                          value={morningEnd}
                          onChange={(e) => setMorningEnd(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs text-[#1E293B]"
                        />
                      </div>
                    </div>

                    {isTokenBased && (
                      <div>
                        <label className="block text-[11px] font-bold text-[#64748B] mb-1">
                          Morning Maximum Tokens (Special)
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={morningMaxTokens}
                          onChange={(e) => setMorningMaxTokens(parseInt(e.target.value, 10) || 1)}
                          className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs font-bold text-[#1E293B]"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Evening Session */}
              <div className="p-4 bg-gray-50 border border-gray-200 rounded-xl space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#1E293B]">Evening Session</span>
                  <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={eveningEnabled}
                      onChange={(e) => setEveningEnabled(e.target.checked)}
                      className="rounded text-[#D95B2F]"
                    />
                    Enable Session
                  </label>
                </div>
                {eveningEnabled && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-[#64748B] mb-1">Start Time</label>
                        <input
                          type="text"
                          placeholder="e.g. 06:00 PM"
                          value={eveningStart}
                          onChange={(e) => setEveningStart(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs text-[#1E293B]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-[#64748B] mb-1">End Time</label>
                        <input
                          type="text"
                          placeholder="e.g. 10:00 PM"
                          value={eveningEnd}
                          onChange={(e) => setEveningEnd(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs text-[#1E293B]"
                        />
                      </div>
                    </div>

                    {isTokenBased && (
                      <div>
                        <label className="block text-[11px] font-bold text-[#64748B] mb-1">
                          Evening Maximum Tokens (Special)
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={eveningMaxTokens}
                          onChange={(e) => setEveningMaxTokens(parseInt(e.target.value, 10) || 1)}
                          className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] text-xs font-bold text-[#1E293B]"
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Slot Interval: Only visible in Time-Based mode */}
              {isTimeBased && (
                <div>
                  <label className="block text-xs font-bold text-[#475569] tracking-wider mb-1.5">
                    Slot Interval (Minutes)
                  </label>
                  <select
                    value={slotIntervalMinutes}
                    onChange={(e) => setSlotIntervalMinutes(Number(e.target.value))}
                    className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B]"
                  >
                    <option value={15}>15 Minutes</option>
                    <option value={30}>30 Minutes (Default)</option>
                    <option value={45}>45 Minutes</option>
                    <option value={60}>60 Minutes (1 Hour)</option>
                  </select>
                </div>
              )}

              {/* Note / Reason */}
              <div>
                <label className="block text-xs font-bold text-[#475569] tracking-wider mb-1.5">
                  Note / Reason (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Sunday Special Morning Hours, Festival Special"
                  value={timingNote}
                  onChange={(e) => setTimingNote(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B]"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsCustomTimingModalOpen(false)}
                  className="rounded-xl text-xs cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={savingCustomTiming}
                  className="bg-[#D95B2F] hover:bg-[#c04e26] text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  {savingCustomTiming ? <Loader2 size={14} className="animate-spin mr-1" /> : null}
                  Save Custom Timing
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════
          MODAL: BLOCK DATE (Shared)
      ══════════════════════════════════════════════════════════════ */}
      {isBlockModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-[#EDEFEB] shadow-xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#EDEFEB]">
              <h3 className="font-bold text-base text-[#1E293B]">Block a Date</h3>
              <button
                type="button"
                onClick={() => setIsBlockModalOpen(false)}
                className="text-[#94A3B8] hover:text-[#334155] p-1 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleBlockDate} className="p-6 space-y-4">
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 flex items-start gap-2 leading-relaxed">
                <AlertTriangle size={15} className="shrink-0 text-amber-600 mt-0.5" />
                <span>
                  Blocking this date will automatically send an email announcement to all registered patients informing them that the clinic will be closed and no consultations will be held on this date.
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#475569] tracking-wider mb-1.5">
                  Date to Block *
                </label>
                <input
                  type="date"
                  required
                  min={todayStr}
                  value={newBlockedDate}
                  onChange={(e) => setNewBlockedDate(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#475569] tracking-wider mb-1.5">
                  Reason (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Hospital Holiday, Doctor Leave"
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B]"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsBlockModalOpen(false)}
                  className="rounded-xl text-xs cursor-pointer"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={blockDateMut.isPending}
                  className="bg-[#D95B2F] hover:bg-[#c04e26] text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  {blockDateMut.isPending ? "Blocking..." : "Block Date"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Toast Notification */}
      {toastMsg && (
        <div className={`fixed top-5 right-5 z-50 px-5 py-3 rounded-2xl shadow-xl text-sm font-semibold text-white transition-all flex items-center gap-3 animate-in fade-in slide-in-from-top-2 duration-200 ${
          toastMsg.type === "success" ? "bg-emerald-600" : "bg-red-500"
        }`}>
          <span>{toastMsg.text}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            className="text-white/80 hover:text-white p-0.5 rounded-lg cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </AdminLayout>
  );
}
