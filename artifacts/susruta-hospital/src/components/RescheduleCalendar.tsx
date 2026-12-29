import { patientDate, pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";

import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getDaysInMonth, startOfMonth, getDay, format } from "date-fns";
import { useListOpenMonths, useGetAvailability } from "@workspace/api-client-react";
import { cn } from "@/lib/utils";
import { todayIST } from "@/lib/ist";

const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

interface RescheduleCalendarProps {
  value: string;
  onChange: (dateStr: string) => void;
  minDate?: string;
  blockedDates?: string[];
}

export function RescheduleCalendar({
  value,
  onChange,
  minDate,
  blockedDates = [],
}: RescheduleCalendarProps) {
  usePatientLanguage();
  const today = minDate || todayIST();
  const currentMonthStr = useMemo(() => today.slice(0, 7), [today]);
  const { data: openMonthsRaw = [] } = useListOpenMonths();

  const openMonths = useMemo(() => {
    const rawMap = new Map<string, boolean>();
    for (const m of openMonthsRaw as any[]) {
      if (m?.month) rawMap.set(m.month, Boolean(m.isOpen));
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

  useEffect(() => {
    if (openMonths.length === 0) return;
    const valMonth = value ? value.slice(0, 7) : "";
    const idx = valMonth ? openMonths.indexOf(valMonth) : -1;
    if (idx !== -1) {
      setMonthIdx(idx);
    } else if (monthIdx >= openMonths.length) {
      setMonthIdx(0);
    }
  }, [openMonths, value]);

  const currentMonth = openMonths[monthIdx] || openMonths[0] || currentMonthStr;
  const { data: availability } = useGetAvailability({ month: currentMonth }, { query: { enabled: Boolean(currentMonth) } });

  const [year, month] = useMemo(() => {
    const [y, m] = currentMonth.split("-").map(Number);
    return [y || new Date().getFullYear(), m || new Date().getMonth() + 1];
  }, [currentMonth]);

  const monthLabel = useMemo(
    () => patientDate(new Date(year, month - 1, 1), "MMMM yyyy"),
    [year, month]
  );

  const cells = useMemo(() => {
    const firstDay = getDay(startOfMonth(new Date(year, month - 1, 1)));
    const daysInMonth = getDaysInMonth(new Date(year, month - 1));
    const trailing = (7 - ((firstDay + daysInMonth) % 7)) % 7;
    return {
      firstDay,
      daysInMonth,
      trailing,
      prevMonthDays: getDaysInMonth(new Date(year, month - 2, 1)),
    };
  }, [year, month]);

  const blockedSet = useMemo(() => {
    const merged = new Set<string>(blockedDates);
    for (const d of availability?.blockedDates ?? []) {
      merged.add(d);
    }
    return merged;
  }, [blockedDates, availability?.blockedDates]);

  const canGoPrev = monthIdx > 0;
  const canGoNext = monthIdx < openMonths.length - 1;

  return (
    <div className="rounded-2xl border border-[#EAE6DF] bg-white p-4">
      <div className="flex items-center justify-between mb-3">
        <button
          type="button"
          onClick={() => canGoPrev && setMonthIdx((i) => Math.max(0, i - 1))}
          disabled={!canGoPrev}
          aria-label={pt("public.previous_open_month")}
          className="p-1.5 rounded-lg text-[#475569] hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
        >
          <ChevronLeft size={16} />
        </button>
        <span className="text-sm font-bold text-[#1E293B]">{patientText(monthLabel)}</span>
        <button
          type="button"
          onClick={() => canGoNext && setMonthIdx((i) => Math.min(openMonths.length - 1, i + 1))}
          disabled={!canGoNext}
          aria-label={pt("public.next_open_month")}
          className="p-1.5 rounded-lg text-[#475569] hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer transition-colors"
        >
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center mb-1.5">
        {DAYS.map((d) => (
          <div key={d} className="text-[11px] font-semibold text-[#64748B] py-1">
            {patientText(d)}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1 text-center">
        {Array.from({ length: cells.firstDay }, (_, i) => (
          <div
            key={`prev-${i}`}
            className="h-9 flex items-center justify-center text-xs text-gray-300 select-none"
          >
            {cells.prevMonthDays - cells.firstDay + 1 + i}
          </div>
        ))}

        {Array.from({ length: cells.daysInMonth }, (_, i) => {
          const day = i + 1;
          const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const isPast = dateStr < today;
          const isBlocked = blockedSet.has(dateStr);
          const isMonthClosed = openMonths.length > 0 && !openMonths.includes(currentMonth);
          const isDisabled = isPast || isBlocked || isMonthClosed;
          const isSelected = value === dateStr;

          return (
            <button
              key={dateStr}
              type="button"
              disabled={isDisabled}
              onClick={() => onChange(dateStr)}
              className={cn(
                "h-9 w-9 mx-auto rounded-full text-xs font-semibold flex items-center justify-center transition-all",
                isSelected
                  ? "bg-[#EA580C] text-white font-bold shadow-xs cursor-pointer"
                  : isDisabled
                  ? "text-gray-300 cursor-not-allowed"
                  : "bg-[#FDF2EE] text-[#1E293B] hover:bg-[#FADFD4] cursor-pointer"
              )}
            >
              {day}
            </button>
          );
        })}

        {Array.from({ length: cells.trailing }, (_, i) => (
          <div
            key={`next-${i}`}
            className="h-9 flex items-center justify-center text-xs text-gray-300 select-none"
          >
            {i + 1}
          </div>
        ))}
      </div>
    </div>
  );
}
