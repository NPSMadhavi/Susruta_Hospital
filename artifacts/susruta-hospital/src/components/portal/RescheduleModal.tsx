import { patientError } from '@/lib/patient-feedback';
import { patientDate, pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";

import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Calendar as CalendarIcon, Clock, Loader2, AlertCircle, CheckCircle2, ChevronLeft, ChevronRight } from "lucide-react";
import { useListOpenMonths, useGetAvailability } from "@workspace/api-client-react";
import { getDaysInMonth, startOfMonth, getDay, format, parseISO } from "date-fns";
import { patientApi } from "@/lib/patient-api";
import { useToast } from "@/hooks/use-toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

export interface RescheduleTargetItem {
  id: number;
  type: "physical" | "online";
  date: string;
  timeLabel: string;
  schedulingType?: string;
}

interface RescheduleModalProps {
  item: RescheduleTargetItem | null;
  onClose: () => void;
  onSuccess: () => void;
}

function toYMD(d: Date) {
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function fmtTime(t: string) {
  if (!t) return "";
  if (/[ap]m/i.test(t)) return t;
  const [hStr, mStr] = t.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (isNaN(h) || isNaN(m)) return t;
  const ampm = h >= 12 ? "PM" : "AM";
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${ampm}`;
}

export function RescheduleModal({ item, onClose, onSuccess }: RescheduleModalProps) {
  usePatientLanguage();
  const { toast } = useToast();
  const currentMonthStr = useMemo(() => format(new Date(), "yyyy-MM"), []);
  const { data: openMonthsRaw = [] } = useListOpenMonths({ query: { enabled: Boolean(item) } });

  const openMonths = useMemo(() => {
    const rawMap = new Map<string, boolean>();
    for (const m of openMonthsRaw as any[]) {
      rawMap.set(m.month, m.isOpen);
    }
    const months: string[] = [];
    const [currYear, currMon] = currentMonthStr.split("-").map(Number);
    for (let i = 0; i < 12; i++) {
      const d = new Date(currYear, currMon - 1 + i, 1);
      const mStr = format(d, "yyyy-MM");
      const isOpen = rawMap.has(mStr) ? rawMap.get(mStr)! : true;
      if (isOpen) months.push(mStr);
    }
    return months;
  }, [openMonthsRaw, currentMonthStr]);

  const [monthIdx, setMonthIdx] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedTimeSlot, setSelectedTimeSlot] = useState<string | null>(null);
  const [selectedSession, setSelectedSession] = useState<"MORNING" | "EVENING" | null>(null);
  const [selectedOnlineSlotId, setSelectedOnlineSlotId] = useState<number | null>(null);

  const [offlineSlotStatus, setOfflineSlotStatus] = useState<any>(null);
  const [loadingOffline, setLoadingOffline] = useState(false);

  const [onlineSchedulingType, setOnlineSchedulingType] = useState<"TIME_BASED" | "TOKEN_BASED">("TIME_BASED");
  const [onlineSlots, setOnlineSlots] = useState<Array<{ id: number; date: string; startTime: string; endTime: string }>>([]);
  const [onlineTokenDates, setOnlineTokenDates] = useState<string[]>([]);
  const [onlineSessions, setOnlineSessions] = useState<any[]>([]);
  const [loadingOnline, setLoadingOnline] = useState(false);
  const [loadingOnlineSessions, setLoadingOnlineSessions] = useState(false);
  const [offlineMonthDays, setOfflineMonthDays] = useState<Record<string, { status: string }> | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  // Caches & request-sequence guards to prevent flickering and stale overwrites
  const dateCacheRef = useRef<Record<string, any>>({});
  const dateReqIdRef = useRef(0);
  const lastBlockedDatesRef = useRef<string[]>([]);

  useEffect(() => {
    if (!item) return;
    dateReqIdRef.current += 1;
    dateCacheRef.current = {};
    setMonthIdx(0);
    setSelectedDate(null);
    setSelectedTimeSlot(null);
    setSelectedSession(null);
    setSelectedOnlineSlotId(null);
    setError("");
    setOfflineSlotStatus(null);
    setOnlineSessions([]);
    setOnlineTokenDates([]);
    setOfflineMonthDays(null);

    if (item.type === "online") {
      setLoadingOnline(true);
      const pCfg = fetch(`${BASE}/api/availability/online-config`, { credentials: "include" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      const pAvail = fetch(`${BASE}/api/online-slots/available`, { credentials: "include" })
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);
      const pTokenDates = fetch(`${BASE}/api/online-slots/token-dates`, { credentials: "include" })
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []);

      Promise.all([pCfg, pAvail, pTokenDates])
        .then(([cfg, availData, tokenDatesData]) => {
          setOnlineSchedulingType(cfg?.onlineSchedulingType === "TOKEN_BASED" ? "TOKEN_BASED" : "TIME_BASED");
          setOnlineTokenDates(Array.isArray(tokenDatesData) ? tokenDatesData : []);
          const groups = Array.isArray(availData) ? availData : [];
          const flattened: Array<{ id: number; date: string; startTime: string; endTime: string }> = [];
          for (const g of groups) {
            if (Array.isArray(g?.slots)) {
              for (const s of g.slots) {
                flattened.push({
                  id: s.id,
                  date: s.date || g.date,
                  startTime: s.startTime,
                  endTime: s.endTime,
                });
              }
            } else if (g?.id && g?.date) {
              flattened.push(g);
            }
          }
          setOnlineSlots(flattened);
        })
        .finally(() => setLoadingOnline(false));
    }
  }, [item]);

  const currentMonth = openMonths[monthIdx] ?? openMonths[0] ?? "";
  const { data: availability } = useGetAvailability(
    { month: currentMonth },
    { query: { enabled: Boolean(item && currentMonth), staleTime: 15_000 } }
  );

  useEffect(() => {
    if (availability?.blockedDates) {
      lastBlockedDatesRef.current = availability.blockedDates;
    }
  }, [availability?.blockedDates]);

  useEffect(() => {
    if (!item || item.type !== "physical" || !currentMonth) return;
    let cancelled = false;
    fetch(`${BASE}/api/appointments/offline/month-status?month=${currentMonth}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.days) {
          setOfflineMonthDays(data.days);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item, currentMonth]);

  useEffect(() => {
    if (!item || !selectedDate) return;

    const reqId = ++dateReqIdRef.current;
    const controller = new AbortController();

    if (item.type === "physical") {
      setSelectedTimeSlot(null);
      setSelectedSession(null);
      const cacheKey = `physical:${selectedDate}`;
      if (dateCacheRef.current[cacheKey]) {
        setOfflineSlotStatus(dateCacheRef.current[cacheKey]);
        setLoadingOffline(false);
        return;
      }
      setLoadingOffline(true);
      fetch(`${BASE}/api/appointments/offline/slots-status?date=${selectedDate}`, {
        credentials: "include",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (dateReqIdRef.current !== reqId) return;
          dateCacheRef.current[cacheKey] = data;
          setOfflineSlotStatus(data);
        })
        .catch((err) => {
          if (err?.name === "AbortError" || dateReqIdRef.current !== reqId) return;
          setOfflineSlotStatus(null);
        })
        .finally(() => {
          if (dateReqIdRef.current === reqId) setLoadingOffline(false);
        });
    } else if (item.type === "online") {
      setSelectedOnlineSlotId(null);
      if (onlineSchedulingType === "TOKEN_BASED") {
        const cacheKey = `online:TOKEN_BASED:${selectedDate}`;
        if (dateCacheRef.current[cacheKey]) {
          setOnlineSessions(dateCacheRef.current[cacheKey]);
          setLoadingOnlineSessions(false);
          return;
        }
        setLoadingOnlineSessions(true);
        fetch(`${BASE}/api/online-slots/slots-status?date=${selectedDate}&schedulingType=TOKEN_BASED`, {
          credentials: "include",
          signal: controller.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (dateReqIdRef.current !== reqId) return;
            const list = Array.isArray(data?.sessions) ? data.sessions : [];
            dateCacheRef.current[cacheKey] = list;
            setOnlineSessions(list);
          })
          .catch((err) => {
            if (err?.name === "AbortError" || dateReqIdRef.current !== reqId) return;
            setOnlineSessions([]);
          })
          .finally(() => {
            if (dateReqIdRef.current === reqId) setLoadingOnlineSessions(false);
          });
      }
    }

    return () => {
      controller.abort();
    };
  }, [item, selectedDate, onlineSchedulingType]);

  const handleSelectDate = useCallback((dateStr: string) => {
    setSelectedDate(dateStr);
    setError("");
  }, []);

  if (!item) return null;

  const today = toYMD(new Date());
  const blockedDates: string[] = availability?.blockedDates ?? lastBlockedDatesRef.current;

  const [year, mon] = (currentMonth || currentMonthStr).split("-").map(Number);
  const firstDay = getDay(startOfMonth(new Date(year, mon - 1, 1)));
  const daysInMonth = getDaysInMonth(new Date(year, mon - 1));
  const cells = Array.from({ length: firstDay + daysInMonth }, (_, i) => (i < firstDay ? null : i - firstDay + 1));

  const onlineSlotsForDate = selectedDate
    ? onlineSlots.filter((s) => s.date === selectedDate)
    : [];

  const canConfirm =
    Boolean(selectedDate) &&
    (item.type === "online" ? Boolean(selectedOnlineSlotId) : Boolean(selectedTimeSlot));

  const handleConfirm = async () => {
    if (!canConfirm || !selectedDate) return;
    setSubmitting(true);
    setError("");
    try {
      if (item.type === "online") {
        await patientApi.selfReschedule(item.id, {
          type: "online",
          slotId: selectedOnlineSlotId!,
        });
      } else {
        await patientApi.selfReschedule(item.id, {
          type: "physical",
          date: selectedDate,
          timeSlot: selectedTimeSlot!,
          sessionName: selectedSession ?? undefined,
        });
      }
      toast({ title: pt("portal.appointment_rescheduled_successfully") });
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(patientError(err?.message || "Failed to reschedule appointment. Please try again.", err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={!!item} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg rounded-3xl bg-white p-0 font-sans border border-gray-100 shadow-2xl max-h-[90vh] overflow-hidden flex flex-col">
        <div className="p-6 overflow-y-auto [scrollbar-gutter:stable] flex-1 min-h-0 space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
              <CalendarIcon size={20} />
            </div>
            <div>
              <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans', sans-serif" }}>{pt("portal.reschedule")}{" "}{item.type === "online" ? pt("portal.online") : pt("portal.offline")}{" "}{pt("portal.appointment")}</DialogTitle>
              <DialogDescription className="text-xs text-gray-500">{pt("portal.current")}{" "}{patientDate(parseISO(item.date), 'dd MMM yyyy')} • {patientText(item.timeLabel)}
              </DialogDescription>
            </div>
          </div>

          {/* Calendar */}
          {openMonths.length === 0 ? (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-center text-xs text-amber-800">{pt("portal.no_open_months_are_currently_available_for_rescheduling")}</div>
          ) : (
            <div className="bg-[#FAF8F4] rounded-2xl border border-[#E5E0D5] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  disabled={monthIdx <= 0}
                  onClick={() => {
                    setMonthIdx((m) => Math.max(0, m - 1));
                    setSelectedDate(null);
                  }}
                  className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-30 cursor-pointer"
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="text-sm font-bold text-gray-900">
                  {currentMonth ? patientDate(parseISO(currentMonth + "-01"), "MMMM yyyy") : ""}
                </span>
                <button
                  type="button"
                  disabled={monthIdx >= openMonths.length - 1}
                  onClick={() => {
                    setMonthIdx((m) => m + 1);
                    setSelectedDate(null);
                  }}
                  className="w-8 h-8 rounded-lg bg-white border border-gray-200 flex items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-30 cursor-pointer"
                >
                  <ChevronRight size={16} />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center">
                {DAYS.map((d) => (
                  <div key={d} className="text-[11px] font-bold text-gray-400 py-1">
                    {patientText(d)}
                  </div>
                ))}
                {cells.map((day, idx) => {
                  if (!day) return <div key={`empty-${idx}`} />;
                  const dateStr = `${currentMonth}-${String(day).padStart(2, "0")}`;
                  const isPast = dateStr < today;
                  const isBlocked = blockedDates.includes(dateStr);
                  const disabled = isPast || isBlocked;
                  const isSelected = selectedDate === dateStr;

                  return (
                    <button
                      key={dateStr}
                      type="button"
                      disabled={disabled}
                      onClick={() => handleSelectDate(dateStr)}
                      className={`h-9 rounded-xl text-xs font-semibold transition-colors duration-150 relative cursor-pointer ${
                        isSelected
                          ? "bg-[#D95B2F] text-white shadow-sm"
                          : disabled
                          ? "text-gray-300 cursor-not-allowed"
                          : "bg-white text-gray-800 hover:bg-orange-50 border border-gray-100"
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Available Slots / Sessions for Selected Date (matching Book Appointment popup) */}
          {selectedDate && (
            <div className="space-y-2.5 min-h-[140px]">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-gray-700">
                <div className="flex items-center gap-2">
                  <Clock size={14} className="text-[#D95B2F]" />
                  <span>{pt("appt.legend_avail")}{" "}{item.type === "physical" ? pt("portal.sessions") : pt("booking.slots_2")}{" "}{pt("booking.for")}{" "}{patientDate(parseISO(selectedDate), "dd MMM yyyy")}</span>
                </div>
                {(loadingOnline || loadingOnlineSessions || loadingOffline) && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-gray-400">
                    <Loader2 size={12} className="animate-spin text-[#D95B2F]" />{" "}{pt("portal.updating")}</span>
                )}
              </div>

              {item.type === "online" ? (
                loadingOnline || (loadingOnlineSessions && onlineSessions.length === 0) ? (
                  <div className="py-4 flex items-center justify-center text-xs text-gray-500">
                    <Loader2 size={16} className="animate-spin mr-2" />{" "}{pt("portal.checking_available_online_slots")}</div>
                ) : onlineSchedulingType === "TOKEN_BASED" ? (
                  onlineSessions.length === 0 ? (
                    <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">{pt("portal.no_online_sessions_available_for_this_date_please_choose_another_date")}</div>
                  ) : (
                    <div className="space-y-2.5">
                      {onlineSessions.map((session: any) => {
                        const isAvail = (session.isAvailable ?? true) && (session.remaining ?? 1) > 0 && !session.isExceeded;
                        const active = selectedOnlineSlotId === session.slotId;
                        const rem = session.remaining ?? 0;
                        return (
                          <button
                            key={session.id}
                            type="button"
                            disabled={!isAvail || !session.slotId}
                            onClick={() => session.slotId && setSelectedOnlineSlotId(session.slotId)}
                            className={`patient-session-option w-full p-4 rounded-2xl border text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                              active
                                ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                                : isAvail
                                ? "bg-white text-gray-800 border-gray-200 hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                                : "bg-gray-50 text-gray-400 border-gray-100 cursor-not-allowed"
                            }`}
                          >
                            <div>
                              <div className="text-sm font-bold">
                                {fmtTime(session.startTime)} – {fmtTime(session.endTime)}
                              </div>
                              <div className={`text-xs mt-0.5 ${active ? "text-white/90" : "text-gray-500"}`}>{pt("portal.online_token_session")}</div>
                            </div>
                            <span
                              className={`text-xs font-bold px-3 py-1 rounded-full shrink-0 ${
                                active
                                  ? "bg-white text-[#D95B2F]"
                                  : isAvail
                                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  : "bg-red-50 text-red-600 border border-red-200"
                              }`}
                            >
                              {isAvail ? pt("booking.v0_v1_available_2", {v0: rem, v1: patientText(rem === 1 ? "Token" : "Tokens")}) : pt("portal.full")}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )
                ) : onlineSlotsForDate.length === 0 ? (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">{pt("portal.no_slots_available_for_this_date_please_choose_another_date")}</div>
                ) : (
                  (() => {
                    const sessionRange = `${fmtTime(onlineSlotsForDate[0].startTime)} – ${fmtTime(
                      onlineSlotsForDate[onlineSlotsForDate.length - 1].endTime
                    )}`;
                    const isSelected = Boolean(
                      selectedOnlineSlotId &&
                        onlineSlotsForDate.some((s) => s.id === selectedOnlineSlotId)
                    );
                    return (
                      <button
                        type="button"
                        onClick={() => setSelectedOnlineSlotId(onlineSlotsForDate[0].id)}
                        className={`w-full p-3.5 rounded-xl border text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                          isSelected
                            ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                            : "bg-white text-gray-800 border-gray-200 hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                        }`}
                      >
                        <div>
                          <div className="text-xs sm:text-sm font-bold">{patientText(sessionRange)}</div>
                          <div className={`text-[11px] mt-0.5 ${isSelected ? "text-white/90" : "text-gray-500"}`}>{pt("portal.online_consultation_session")}</div>
                        </div>
                        <span
                          className={`text-xs font-bold px-3 py-1 rounded-full shrink-0 ${
                            isSelected
                              ? "bg-white text-[#D95B2F]"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          }`}
                        >
                          {onlineSlotsForDate.length}{" "}
                          {onlineSlotsForDate.length === 1 ? pt("booking.slot") : pt("booking.slots_2")}{" "}{pt("appt.legend_avail")}</span>
                      </button>
                    );
                  })()
                )
              ) : loadingOffline && !offlineSlotStatus ? (
                <div className="py-4 flex items-center justify-center text-xs text-gray-500">
                  <Loader2 size={16} className="animate-spin mr-2" />{" "}{pt("portal.checking_available_sessions")}</div>
              ) : !offlineSlotStatus ? (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">{pt("portal.no_sessions_available_for_this_date_please_select_another_date")}</div>
              ) : (
                (() => {
                  const visibleSessions = (["morning", "evening"] as const)
                    .map((sessKey) => {
                      const sess = offlineSlotStatus[sessKey];
                      if (!sess) return null;
                      const label =
                        sess.label ||
                        (sessKey === "morning" ? "Morning (10 AM – 1:30 PM)" : "Evening (6 PM – 10 PM)");
                      if (
                        label === "Closed" ||
                        label === "Closed on Sunday" ||
                        label === "Blocked"
                      ) {
                        return null;
                      }
                      const isClosed = !sess.isAvailable || (sess.remaining ?? 0) <= 0;
                      return { sessKey, sess, label, isClosed };
                    })
                    .filter(Boolean) as Array<{
                      sessKey: "morning" | "evening";
                      sess: any;
                      label: string;
                      isClosed: boolean;
                    }>;

                  const hasAnyAvailable = visibleSessions.some((s) => !s.isClosed);
                  if (visibleSessions.length === 0 || !hasAnyAvailable) {
                    return (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">{pt("portal.no_consultation_sessions_available_for_this_date")}</div>
                    );
                  }

                  return (
                    <div className="space-y-2.5">
                      {visibleSessions.map(({ sessKey, sess, label, isClosed }) => {
                        const sessName = sessKey === "morning" ? "MORNING" : "EVENING";
                        const active = selectedSession === sessName && selectedTimeSlot === label;
                        const rem = sess.remaining ?? 0;
                        const isToken = (sess.schedulingType || offlineSlotStatus.schedulingType) === "TOKEN_BASED";
                        const unit = rem === 1 ? (isToken ? "Token" : "Slot") : (isToken ? "Tokens" : "Slots");

                        return (
                          <button
                            key={sessKey}
                            type="button"
                            disabled={isClosed}
                            onClick={() => {
                              setSelectedSession(sessName);
                              setSelectedTimeSlot(label);
                            }}
                            className={`patient-session-option w-full p-4 rounded-2xl border text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                              active
                                ? "bg-[#D95B2F] text-white border-[#D95B2F] shadow-sm"
                                : !isClosed
                                ? "bg-white text-gray-800 border-gray-200 hover:border-[#D95B2F]/50 hover:bg-orange-50/40"
                                : "bg-gray-50 text-gray-400 border-gray-100 cursor-not-allowed"
                            }`}
                          >
                            <div>
                              <div className="text-sm font-bold">{patientText(label)}</div>
                              <div className={`text-xs mt-0.5 capitalize ${active ? "text-white/90" : "text-gray-500"}`}>
                                {patientText(sessName)}{" "}{pt("portal.consultation")}</div>
                            </div>
                            <span
                              className={`text-xs font-bold px-3 py-1 rounded-full shrink-0 ${
                                active
                                  ? "bg-white text-[#D95B2F]"
                                  : !isClosed
                                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                  : "bg-red-50 text-red-600 border border-red-200"
                              }`}
                            >
                              {!isClosed ? pt("booking.v0_v1_available_2", {v0: rem, v1: patientText(unit)}) : pt("portal.unavailable_full")}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })()
              )}
            </div>
          )}

          {error && (
            <p className="text-xs font-medium text-red-600 flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              <AlertCircle size={14} /> {patientText(error)}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer"
            >{pt("btn.cancel")}</button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!canConfirm || submitting}
              className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? <Loader2 size={14} className="animate-spin" /> : ""}
              {submitting ? pt("portal.rescheduling") : pt("booking.confirm")}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
