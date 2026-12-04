import React, { useState, useEffect } from "react";
import { Link } from "wouter";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { ChevronLeft, ChevronRight, CheckCircle2, Printer, X, Search, Loader2, UserPlus, Globe, ChevronDown, Ticket, ArrowRight, Sun, Moon, Check, Calendar } from "lucide-react";
import { format, parseISO, startOfMonth, getDaysInMonth, getDay, addMonths, subMonths } from "date-fns";
import QRCode from "qrcode";
import { isOfflineSessionExceeded, getDefaultOfflineSession } from "@/lib/ist";
import { COUNTRIES, validatePatientPhone, detectCountryFromPhone } from "@workspace/patient-contact";
import logoImg from "@assets/logo_1773840200056.png";
import { formatToken } from "@/lib/token-utils";

const API = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

interface PatientResult {
  id: number;
  patientCode: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  age?: number | null;
  gender?: string | null;
  address?: string | null;
}

interface BookingResult {
  id: number;
  token: string;
  patientId?: number;
  patientCode?: string;
  patientName: string;
  patientPhone: string;
  patientEmail?: string;
  age?: number | null;
  gender?: string | null;
  address?: string | null;
  date: string;
  timeSlot: string;
  amount: number;
  paymentStatus: string;
  paymentThrough?: string;
  notes?: string;
  uploadToken?: string;
  uploadUrl?: string;
  createdAt: string;
}

export function OfflineRegisterContent({
  portal = "admin",
  backHref = "/admin/availability",
  backLabel = "Back to Slot Settings",
}: {
  portal?: "admin" | "inhouse";
  backHref?: string;
  backLabel?: string;
}) {
  const todayStr = format(new Date(), "yyyy-MM-dd");

  // Multi-step wizard state: 1 = Select date, 2 = Patient details, 3 = Token
  const [currentStep, setCurrentStep] = useState<1 | 2>(1);
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => startOfMonth(new Date()));
  const [isLoadingMonth, setIsLoadingMonth] = useState(false);
  const [monthStatus, setMonthStatus] = useState<{
    month: string;
    today: string;
    isMonthOpen: boolean;
    schedulingType: "TIME_BASED" | "TOKEN_BASED";
    morningLabel: string;
    eveningLabel: string;
    earliestAvailableDate: string | null;
    days: Record<
      string,
      {
        status: "available" | "unavailable" | "blocked" | "passed";
        remainingMorning: number;
        remainingEvening: number;
      }
    >;
  } | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [searchState, setSearchState] = useState<"idle" | "found" | "multiple" | "not_found" | "error">("idle");
  const [searchResults, setSearchResults] = useState<PatientResult[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<PatientResult | null>(null);

  // Form patient details
  const [patientName, setPatientName] = useState("");
  const [patientCountryCode, setPatientCountryCode] = useState<string>("IN");
  const [patientPhone, setPatientPhone] = useState("");
  const [patientEmail, setPatientEmail] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [address, setAddress] = useState("");

  const selectedCountry = COUNTRIES.find((c) => c.code === patientCountryCode) || COUNTRIES[0];

  // Appointment details
  const [appointmentDate, setAppointmentDate] = useState(todayStr);

  const [selectedSessionId, setSelectedSessionId] = useState<"morning" | "evening">("morning");
  const [schedulingType, setSchedulingType] = useState<"TIME_BASED" | "TOKEN_BASED">("TIME_BASED");

  const [slotStatus, setSlotStatus] = useState<{
    morning: { label: string; total: number; booked: number; remaining: number; isAvailable: boolean; isExceeded?: boolean; nextAvailableToken?: number; startTime?: string; endTime?: string; maxTokens?: number };
    evening: { label: string; total: number; booked: number; remaining: number; isAvailable: boolean; isExceeded?: boolean; nextAvailableToken?: number; startTime?: string; endTime?: string; maxTokens?: number };
  }>(() => ({
    morning: getDefaultOfflineSession(todayStr, "morning"),
    evening: getDefaultOfflineSession(todayStr, "evening"),
  }));

  const defaultMorning = getDefaultOfflineSession(appointmentDate, "morning");
  const defaultEvening = getDefaultOfflineSession(appointmentDate, "evening");

  const SESSIONS = [
    { id: "morning", label: slotStatus.morning.label || defaultMorning.label, slotCount: slotStatus.morning.total || defaultMorning.total },
    { id: "evening", label: slotStatus.evening.label || defaultEvening.label, slotCount: slotStatus.evening.total || defaultEvening.total },
  ];

  const [amount, setAmount] = useState("200");
  const [paymentStatus, setPaymentStatus] = useState<"paid" | "unpaid" | "">("");
  const [paymentThrough, setPaymentThrough] = useState<"UPI" | "Cash" | "">("");
  const [notes, setNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Booking result & print modal state
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);
  const [isPrintModalOpen, setIsPrintModalOpen] = useState(false);
  const [qrCodeUrl, setQrCodeUrl] = useState<string>("");

  const currentSessionLabel =
    selectedSessionId === "morning"
      ? (slotStatus.morning.label || defaultMorning.label)
      : (slotStatus.evening.label || defaultEvening.label);

  const isMorningExceeded = isOfflineSessionExceeded(appointmentDate, "morning");
  const isEveningExceeded = isOfflineSessionExceeded(appointmentDate, "evening");
  const isCurrentSessionAvailable =
    selectedSessionId === "morning"
      ? (slotStatus.morning.isAvailable && !isMorningExceeded && slotStatus.morning.remaining > 0 && slotStatus.morning.label !== "Closed" && slotStatus.morning.label !== "Closed on Sunday")
      : (slotStatus.evening.isAvailable && !isEveningExceeded && slotStatus.evening.remaining > 0 && slotStatus.evening.label !== "Closed" && slotStatus.evening.label !== "Closed on Sunday");

  // Fetch slot status for chosen date
  const fetchSlotStatus = async (date: string) => {
    try {
      let res = await fetch(`${API}/appointments/offline/slots-status?date=${date}`, {
        credentials: "include",
      });

      if (res.ok) {
        const data = await res.json();
        if (data.schedulingType) {
          setSchedulingType(data.schedulingType);
        }
        const defaultM = getDefaultOfflineSession(date, "morning");
        const defaultE = getDefaultOfflineSession(date, "evening");
        const morningData = data.morning ?? defaultM;
        const eveningData = data.evening ?? defaultE;

        setSlotStatus({
          morning: morningData,
          evening: eveningData,
        });

        const mAvail = morningData.isAvailable && !morningData.isExceeded && morningData.remaining > 0 && morningData.label !== "Closed" && morningData.label !== "Closed on Sunday";
        const eAvail = eveningData.isAvailable && !eveningData.isExceeded && eveningData.remaining > 0 && eveningData.label !== "Closed" && eveningData.label !== "Closed on Sunday";

        setSelectedSessionId((prev) => {
          if (prev === "morning" && !mAvail && eAvail) return "evening";
          if (prev === "evening" && !eAvail && mAvail) return "morning";
          return prev;
        });
        return;
      }

      res = await fetch(
        portal === "inhouse"
          ? `${API}/inhouse-admin/appointments/today`
          : `${API}/appointments?date=${date}`,
        { credentials: "include" }
      );
      if (res.ok) {
        const raw = await res.json();
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.appointments) ? raw.appointments : [];
        const active = list.filter((a: any) => a.status !== "cancelled");
        const mBooked = active.filter((a: any) =>
          a.timeSlot?.includes("10 AM") ||
          a.timeSlot?.includes("Morning") ||
          a.timeSlot?.startsWith("10:") ||
          a.timeSlot?.startsWith("11:") ||
          a.timeSlot?.startsWith("12:")
        ).length;

        const eBooked = active.filter((a: any) =>
          a.timeSlot?.includes("6 PM") ||
          a.timeSlot?.includes("Evening") ||
          a.timeSlot?.startsWith("06:") ||
          a.timeSlot?.startsWith("07:") ||
          a.timeSlot?.startsWith("08:") ||
          a.timeSlot?.startsWith("09:") ||
          a.timeSlot?.startsWith("18:") ||
          a.timeSlot?.startsWith("19:") ||
          a.timeSlot?.startsWith("20:") ||
          a.timeSlot?.startsWith("21:")
        ).length;

        const defaultM = getDefaultOfflineSession(date, "morning");
        const defaultE = getDefaultOfflineSession(date, "evening");
        setSlotStatus({
          morning: {
            label: defaultM.label,
            total: defaultM.total,
            booked: mBooked,
            remaining: Math.max(0, defaultM.total - mBooked),
            isAvailable: mBooked < defaultM.total,
          },
          evening: {
            label: defaultE.label,
            total: defaultE.total,
            booked: eBooked,
            remaining: Math.max(0, defaultE.total - eBooked),
            isAvailable: eBooked < defaultE.total,
          },
        });
      }
    } catch (err) {
      console.error("Error fetching slot status:", err);
    }
  };

  const fetchMonthStatus = async (monthStr: string) => {
    setIsLoadingMonth(true);
    try {
      const res = await fetch(`${API}/appointments/offline/month-status?month=${monthStr}`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        setMonthStatus(data);
        if (data.schedulingType) {
          setSchedulingType(data.schedulingType);
        }
      }
    } catch (err) {
      console.error("Error fetching month status:", err);
    } finally {
      setIsLoadingMonth(false);
    }
  };

  useEffect(() => {
    const mStr = format(calendarMonth, "yyyy-MM");
    fetchMonthStatus(mStr);
  }, [calendarMonth]);

  useEffect(() => {
    if (appointmentDate) {
      fetchSlotStatus(appointmentDate);
    }
  }, [appointmentDate]);

  const slotDisplayLabel = currentSessionLabel;

  // Generate QR Code for booking result — Temporary Medical Document Upload ONLY
  useEffect(() => {
    if (!bookingResult) return;
    const tokenStr = bookingResult.uploadToken || "";
    if (!tokenStr) return;

    const baseUrl = window.location.origin;
    const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
    const uploadFullUrl = `${baseUrl}${basePath}/portal/document-upload?token=${encodeURIComponent(tokenStr)}`;

    QRCode.toDataURL(uploadFullUrl, {
      width: 160,
      margin: 1,
      color: {
        dark: "#1E293B",
        light: "#FFFFFF",
      },
    })
      .then((url) => setQrCodeUrl(url))
      .catch((err) => console.error("QR Code error:", err));
  }, [bookingResult]);

  // Search patient handler (server-side)
  const handleSearchPatient = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const query = searchQuery.trim();
    if (!query) return;

    setIsSearching(true);
    setErrorMsg("");

    try {
      const searchPath = portal === "inhouse" ? "/inhouse-admin/patients/search" : "/admin/patients/search";
      const res = await fetch(`${API}${searchPath}?query=${encodeURIComponent(query)}`, {
        credentials: "include",
      });

      if (!res.ok) {
        throw new Error(`Failed to search patients (${res.status})`);
      }

      const data: PatientResult[] = await res.json();
      setSearchResults(data);

      if (data.length === 0) {
        setSearchState("not_found");
        setSelectedPatient(null);
      } else if (data.length === 1) {
        handleSelectPatient(data[0]);
      } else {
        setSearchState("multiple");
        setSelectedPatient(null);
      }
    } catch (err: any) {
      console.error("Patient search error:", err);
      setSearchState("error");
      setSearchResults([]);
      setSelectedPatient(null);
    } finally {
      setIsSearching(false);
    }
  };

  // Select patient handler
  const handleSelectPatient = (patient: PatientResult) => {
    setSelectedPatient(patient);
    setSearchState("found");
    setPatientName(patient.name || "");
    const detected = detectCountryFromPhone(patient.phone);
    if (detected) {
      setPatientCountryCode(detected.code);
      let rawDigits = (patient.phone || "").replace(/\D/g, "");
      const dialDigits = detected.dial.replace(/\D/g, "");
      if (rawDigits.startsWith(dialDigits)) {
        rawDigits = rawDigits.slice(dialDigits.length);
      }
      setPatientPhone(rawDigits);
    } else {
      setPatientCountryCode("IN");
      const cleanP = patient.phone ? patient.phone.replace(/\D/g, "").slice(-10) : "";
      setPatientPhone(cleanP);
    }
    setPatientEmail(patient.email || "");
    setAge(patient.age !== undefined && patient.age !== null ? String(patient.age) : "");
    setGender(patient.gender || "");
    setAddress(patient.address || "");
    setErrorMsg("");
  };

  // Register new patient action from search panel
  const handlePrepareNewPatient = () => {
    setSelectedPatient(null);
    setSearchState("idle");
    setSearchQuery("");
    setSearchResults([]);
    setPatientName("");
    setPatientCountryCode("IN");
    setPatientPhone("");
    setPatientEmail("");
    setAge("");
    setGender("");
    setAddress("");
    setErrorMsg("");
  };

  // Form clear handler (resets frontend state ONLY)
  const handleClear = () => {
    setSearchQuery("");
    setSearchResults([]);
    setSearchState("idle");
    setSelectedPatient(null);

    setPatientName("");
    setPatientCountryCode("IN");
    setPatientPhone("");
    setPatientEmail("");
    setAge("");
    setGender("");
    setAddress("");

    setSelectedSessionId("morning");
    setAmount("200");
    setPaymentStatus("");
    setPaymentThrough("");
    setNotes("");
    setErrorMsg("");

    fetchSlotStatus(appointmentDate || todayStr);
  };

  const handleSelectCalendarDate = (dateStr: string) => {
    setAppointmentDate(dateStr);
    setErrorMsg("");
    setCurrentStep(2);
  };

  const handleNewRegistration = () => {
    setBookingResult(null);
    handleClear();
    setAppointmentDate(todayStr);
    setCurrentStep(1);
    fetchMonthStatus(format(calendarMonth, "yyyy-MM"));
  };

  // Generate Token Form submit
  const handleGenerateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    if (!isCurrentSessionAvailable) {
      setErrorMsg(`No slots are available for ${currentSessionLabel} on this date.`);
      return;
    }
    if (!patientName.trim()) {
      setErrorMsg("Please enter patient name.");
      return;
    }
    const phoneValidation = validatePatientPhone(patientPhone, patientCountryCode);
    if (!phoneValidation.valid) {
      setErrorMsg(phoneValidation.message);
      return;
    }
    const parsedAge = age.trim() === "" ? null : Number(age.trim());
    if (parsedAge === null || isNaN(parsedAge) || parsedAge < 0 || parsedAge > 150) {
      setErrorMsg("Please enter a valid patient age between 0 and 150.");
      return;
    }
    if (!gender.trim()) {
      setErrorMsg("Please select gender.");
      return;
    }
    if (!address || !address.trim()) {
      setErrorMsg("Please enter patient address.");
      return;
    }
    const trimmedEmail = patientEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMsg("Please enter a valid email address, or leave it blank.");
      return;
    }

    setIsSubmitting(true);
    const currentBooked = selectedSessionId === "morning" ? slotStatus.morning.booked : slotStatus.evening.booked;
    const tokenComputed = String(currentBooked + 1).padStart(3, "0");

    try {
      const phoneWithCountry = phoneValidation.e164;
      const emailPayload = trimmedEmail || undefined;
      const offlinePath = portal === "inhouse" ? "/inhouse-admin/appointments/offline" : "/appointments/offline";
      const res = await fetch(`${API}${offlinePath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          selectedPatientId: selectedPatient ? selectedPatient.id : undefined,
          patientName: patientName.trim(),
          patientPhone: phoneWithCountry,
          countryCode: patientCountryCode,
          patientEmail: emailPayload,
          age: parsedAge,
          gender: gender.trim(),
          address: address.trim() || undefined,
          date: appointmentDate,
          timeSlot: slotDisplayLabel,
          sessionName: selectedSessionId,
          amount: Number(amount) || 200,
          notes: notes.trim(),
          paymentStatus: paymentStatus || "unpaid",
          paymentThrough: paymentThrough || undefined,
        }),
      });

      const text = await res.text();
      let data: any = {};
      try {
        data = JSON.parse(text);
      } catch {
        if (!res.ok) {
          throw new Error(`Server responded with ${res.status}. Please try again.`);
        }
      }

      if (!res.ok) {
        throw new Error(data?.message || `Failed to generate token (${res.status})`);
      }

      setBookingResult({
        id: data.id || Date.now(),
        token: data.paymentStatus === "paid" && data.token ? formatToken(data.token) : "",
        patientId: data.patientId || selectedPatient?.id,
        patientCode: data.patientCode || selectedPatient?.patientCode || "",
        patientName: patientName.trim(),
        patientPhone: data.patientPhone || phoneWithCountry,
        patientEmail: data.patientEmail || emailPayload || "",
        age: data.age !== undefined ? data.age : parsedAge,
        gender: data.gender || gender,
        address: data.address || address.trim(),
        date: appointmentDate,
        timeSlot: slotDisplayLabel,
        amount: Number(amount) || 200,
        paymentStatus: data.paymentStatus || paymentStatus || "unpaid",
        paymentThrough: data.paymentThrough || paymentThrough || "",
        notes: notes.trim(),
        uploadToken: data.uploadToken,
        uploadUrl: data.uploadUrl,
        createdAt: data.createdAt || new Date().toISOString(),
      });

      fetchSlotStatus(appointmentDate);
    } catch (err: any) {
      setErrorMsg(err.message || "Something went wrong while generating token.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const formatReceiptDate = (dStr: string) => {
    try {
      return format(parseISO(dStr), "dd MMMM yyyy");
    } catch {
      return dStr;
    }
  };

  const formatShortDate = (dStr: string) => {
    try {
      return format(parseISO(dStr), "dd MMM yyyy").toUpperCase();
    } catch {
      return dStr;
    }
  };

  const maskPhone = (phone: string) => {
    const clean = phone.replace(/\D/g, "");
    if (clean.length >= 10) {
      const start = clean.slice(-10, -5);
      return `${start} XXXXX`;
    }
    return phone;
  };

  const maskEmail = (email?: string | null) => {
    if (!email || typeof email !== "string") return "";
    const trimmed = email.trim();
    const parts = trimmed.split("@");
    if (parts.length !== 2) return trimmed;
    const [local, domain] = parts;
    if (local.length <= 2) {
      return `${local.charAt(0)}***@${domain}`;
    }
    const visibleCount = local.length > 4 ? 4 : Math.max(1, local.length - 2);
    const visible = local.slice(0, visibleCount);
    return `${visible}***@${domain}`;
  };

  const activeStep: 1 | 2 | 3 = bookingResult ? 3 : currentStep;

  const calendarDaysInMonth = getDaysInMonth(calendarMonth);
  const calendarFirstDaySunday0 = getDay(startOfMonth(calendarMonth));
  const calendarLeadingEmpty = (calendarFirstDaySunday0 + 6) % 7;
  const calendarMonthStr = format(calendarMonth, "yyyy-MM");
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  return (
    <div className="w-full py-2">
        <div className="w-full">
          {/* Top Back Link */}
          <div className="mb-4">
            {activeStep === 2 ? (
              <button
                type="button"
                onClick={() => {
                  setCurrentStep(1);
                  setErrorMsg("");
                }}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#64748B] hover:text-[#D95B2F] transition-colors cursor-pointer"
              >
                <ChevronLeft size={15} />
                Change date
              </button>
            ) : (
              <Link
                href={backHref}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#64748B] hover:text-[#D95B2F] transition-colors"
              >
                <ChevronLeft size={15} />
                {backLabel}
              </Link>
            )}
          </div>

          {/* 3-Step Progress Stepper */}
          <div className="flex items-center gap-2 sm:gap-3 mb-6 flex-wrap">
            {/* Step 1 */}
            <button
              type="button"
              onClick={() => {
                if (!bookingResult) {
                  setCurrentStep(1);
                  setErrorMsg("");
                }
              }}
              disabled={Boolean(bookingResult)}
              className={`inline-flex items-center gap-2 text-xs transition-colors ${
                bookingResult ? "cursor-default" : "cursor-pointer"
              }`}
            >
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold transition-colors ${
                  activeStep > 1
                    ? "bg-[#16A34A] text-white"
                    : activeStep === 1
                    ? "bg-[#D95B2F] text-white"
                    : "bg-[#F1F5F9] text-[#94A3B8] border border-[#E2E8F0]"
                }`}
              >
                {activeStep > 1 ? <Check size={12} strokeWidth={3} /> : "1"}
              </span>
              <span
                className={
                  activeStep > 1
                    ? "text-[#15803D] font-semibold"
                    : activeStep === 1
                    ? "text-[#1E293B] font-bold"
                    : "text-[#94A3B8] font-medium"
                }
              >
                Select date
              </span>
            </button>

            <div className={`h-[1px] w-8 sm:w-12 ${activeStep > 1 ? "bg-[#16A34A]/40" : "bg-[#E2E8F0]"}`} />

            {/* Step 2 */}
            <div className="inline-flex items-center gap-2 text-xs">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold transition-colors ${
                  activeStep > 2
                    ? "bg-[#16A34A] text-white"
                    : activeStep === 2
                    ? "bg-[#D95B2F] text-white"
                    : "bg-[#F1F5F9] text-[#94A3B8] border border-[#E2E8F0]"
                }`}
              >
                {activeStep > 2 ? <Check size={12} strokeWidth={3} /> : "2"}
              </span>
              <span
                className={
                  activeStep > 2
                    ? "text-[#15803D] font-semibold"
                    : activeStep === 2
                    ? "text-[#1E293B] font-bold"
                    : "text-[#94A3B8] font-medium"
                }
              >
                Patient details
              </span>
            </div>

            <div className={`h-[1px] w-8 sm:w-12 ${activeStep > 2 ? "bg-[#16A34A]/40" : "bg-[#E2E8F0]"}`} />

            {/* Step 3 */}
            <div className="inline-flex items-center gap-2 text-xs">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold transition-colors ${
                  activeStep === 3
                    ? "bg-[#D95B2F] text-white"
                    : "bg-[#F1F5F9] text-[#94A3B8] border border-[#E2E8F0]"
                }`}
              >
                3
              </span>
              <span className={activeStep === 3 ? "text-[#1E293B] font-bold" : "text-[#94A3B8] font-medium"}>
                Token
              </span>
            </div>
          </div>

          {!bookingResult && currentStep === 1 ? (
            /* =================== STEP 1: SELECT DATE CALENDAR =================== */
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 items-start">
              {/* Calendar Card */}
              <div className="bg-white rounded-2xl border border-[#EDEFEB] p-5 sm:p-7 shadow-sm">
                {/* Month Navigation */}
                <div className="flex items-center justify-between mb-6">
                  <button
                    type="button"
                    onClick={() => setCalendarMonth((prev) => subMonths(prev, 1))}
                    className="w-9 h-9 rounded-full border border-[#EDEFEB] bg-white hover:bg-slate-50 flex items-center justify-center text-[#64748B] hover:text-[#1E293B] transition-colors cursor-pointer"
                    aria-label="Previous month"
                  >
                    <ChevronLeft size={16} />
                  </button>

                  <h2 className="text-base sm:text-lg font-bold text-[#1E293B]">
                    {format(calendarMonth, "MMMM yyyy")}
                  </h2>

                  <button
                    type="button"
                    onClick={() => setCalendarMonth((prev) => addMonths(prev, 1))}
                    className="w-9 h-9 rounded-full border border-[#EDEFEB] bg-white hover:bg-slate-50 flex items-center justify-center text-[#64748B] hover:text-[#1E293B] transition-colors cursor-pointer"
                    aria-label="Next month"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>

                {/* Weekday Headers */}
                <div className="grid grid-cols-7 gap-2 mb-2">
                  {WEEKDAYS.map((day) => (
                    <div key={day} className="text-center text-[11px] font-semibold text-[#64748B] py-1">
                      {day}
                    </div>
                  ))}
                </div>

                {/* Calendar Grid */}
                {isLoadingMonth && !monthStatus ? (
                  <div className="h-72 flex items-center justify-center text-xs text-[#64748B] gap-2">
                    <Loader2 size={16} className="animate-spin text-[#D95B2F]" />
                    Loading calendar availability...
                  </div>
                ) : (
                  <div className="grid grid-cols-7 gap-2">
                    {Array.from({ length: calendarLeadingEmpty }).map((_, idx) => (
                      <div key={`empty-${idx}`} className="h-12 sm:h-14" />
                    ))}

                    {Array.from({ length: calendarDaysInMonth }, (_, i) => i + 1).map((dayNum) => {
                      const dateStr = `${calendarMonthStr}-${String(dayNum).padStart(2, "0")}`;
                      const dayInfo = monthStatus?.days?.[dateStr];
                      const fallbackPassed = dateStr < todayStr;
                      const status = dayInfo?.status || (fallbackPassed ? "passed" : "available");
                      const isToday = dateStr === todayStr;
                      const isAvailable = status === "available";
                      const isUnavailableOrBlocked = status === "unavailable" || status === "blocked";

                      return (
                        <button
                          key={dateStr}
                          type="button"
                          disabled={!isAvailable}
                          onClick={() => {
                            if (isAvailable) handleSelectCalendarDate(dateStr);
                          }}
                          title={
                            isAvailable
                              ? `${dateStr} — Available (M: ${dayInfo?.remainingMorning ?? "—"}, E: ${dayInfo?.remainingEvening ?? "—"})`
                              : status === "blocked"
                              ? `${dateStr} — Blocked`
                              : status === "unavailable"
                              ? `${dateStr} — Unavailable / Full`
                              : `${dateStr} — Passed`
                          }
                          className={`h-14 sm:h-16 rounded-xl flex flex-col items-center justify-center gap-1 transition-all relative ${
                            isAvailable
                              ? "bg-[#D8F3E2] hover:bg-[#C6EBD4] text-[#15803D] font-bold cursor-pointer shadow-2xs"
                              : isUnavailableOrBlocked
                              ? "bg-[#FEE2E2] text-[#DC2626] font-semibold cursor-not-allowed"
                              : "bg-[#F8FAFC] text-[#CBD5E1] font-medium cursor-not-allowed"
                          } ${
                            isToday
                              ? isAvailable
                                ? "ring-2 ring-[#16A34A] ring-offset-1"
                                : isUnavailableOrBlocked
                                ? "ring-2 ring-[#EF4444]/60 ring-offset-1"
                                : "ring-2 ring-[#94A3B8]/50 ring-offset-1"
                              : ""
                          }`}
                        >
                          <span className="text-xs sm:text-sm leading-none">{dayNum}</span>
                          {isAvailable && <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />}
                          {isUnavailableOrBlocked && <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444]" />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Legend */}
                <div className="border-t border-[#EDEFEB] mt-6 pt-4 flex flex-wrap items-center gap-4 sm:gap-6 text-[11px] text-[#64748B] font-medium">
                  <div className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-[#D8F3E2] border border-[#16A34A]" />
                    <span>Available</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-[#FEE2E2] border border-[#EF4444]" />
                    <span>Unavailable / Blocked</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-[#F8FAFC] border border-[#CBD5E1]" />
                    <span>Passed</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-full bg-white border-2 border-[#16A34A]" />
                    <span>Today</span>
                  </div>
                </div>
              </div>

              {/* Right Sidebar: Next Available Date */}
              <div className="bg-white rounded-2xl border border-[#EDEFEB] p-5 shadow-sm">
                <h3 className="text-sm font-bold text-[#1E293B]">Next available date</h3>
                <p className="text-xs text-[#64748B] mt-0.5 mb-4">
                  Jump straight to the earliest open day.
                </p>

                {isLoadingMonth && !monthStatus ? (
                  <div className="w-full rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs text-[#64748B] flex items-center gap-2 mb-5">
                    <Loader2 size={14} className="animate-spin text-[#D95B2F]" />
                    Checking earliest open date...
                  </div>
                ) : monthStatus?.earliestAvailableDate ? (
                  <button
                    type="button"
                    onClick={() => handleSelectCalendarDate(monthStatus.earliestAvailableDate!)}
                    className="w-full rounded-xl bg-[#D8F3E2] hover:bg-[#C6EBD4] p-3.5 flex items-center justify-between text-left transition-colors cursor-pointer mb-5"
                  >
                    <div>
                      <div className="text-[10px] font-extrabold tracking-wider text-[#15803D] uppercase">
                        Earliest
                      </div>
                      <div className="text-sm font-bold text-[#14532D] mt-0.5">
                        {format(parseISO(monthStatus.earliestAvailableDate), "EEE d MMM yyyy")}
                      </div>
                    </div>
                    <ArrowRight size={16} className="text-[#15803D] shrink-0" />
                  </button>
                ) : (
                  <div className="w-full rounded-xl bg-[#FEE2E2]/70 border border-red-200 p-3.5 text-xs font-medium text-[#DC2626] mb-5">
                    No open dates remaining in {format(calendarMonth, "MMMM yyyy")}.
                  </div>
                )}

                <div className="space-y-3 pt-1 border-t border-[#EDEFEB]">
                  <div className="flex items-start gap-2.5 pt-2">
                    <Sun size={15} className="text-[#D95B2F] mt-0.5 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-[#1E293B]">Morning session</div>
                      <div className="text-[11px] text-[#64748B]">
                        {monthStatus?.morningLabel || defaultMorning.label}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <Moon size={15} className="text-[#D95B2F] mt-0.5 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-[#1E293B]">Evening session</div>
                      <div className="text-[11px] text-[#64748B]">
                        {monthStatus?.eveningLabel || defaultEvening.label}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : !bookingResult && currentStep === 2 ? (
            /* =================== STEP 2: PATIENT DETAILS & APPOINTMENT =================== */
            <div className="bg-white rounded-2xl border border-[#EDEFEB] p-6 sm:p-8 w-full shadow-sm">
              <form onSubmit={handleGenerateToken}>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                  {/* LEFT COLUMN: FIND EXISTING PATIENT + PATIENT INFORMATION */}
                  <div>
                    {/* FIND EXISTING PATIENT SECTION */}
                    <div
                      className="bg-[#FAF7F2] border border-[#EDEFEB] rounded-2xl p-4 sm:p-5 mb-6"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleSearchPatient();
                        }
                      }}
                    >
                      <h2 className="text-sm font-extrabold text-[#1E293B] tracking-wide mb-0.5">
                        Find Existing Patient
                      </h2>
                      <p className="text-[11px] text-[#64748B] mb-3">
                        Search Patient ID, Full Name or Phone Number
                      </p>

                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="relative flex-1">
                          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8]" size={15} />
                          <input
                            type="text"
                            placeholder="Search Patient ID (e.g. P0234), Full Name, or Phone Number"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#CBD5E1] text-xs sm:text-sm text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] bg-white transition-all"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSearchPatient()}
                          disabled={isSearching || !searchQuery.trim()}
                          className="px-5 py-2 rounded-xl bg-[#64748B] hover:bg-[#475569] text-white text-xs font-bold tracking-wide transition-all disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2 shrink-0"
                        >
                          {isSearching ? (
                            <>
                              <Loader2 size={14} className="animate-spin" />
                              Searching...
                            </>
                          ) : (
                            "Search"
                          )}
                        </button>
                      </div>

                      {/* Search Results & Statuses */}
                      {searchState === "found" && selectedPatient && (
                        <div className="mt-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                            <span>Existing Patient Found ✓ ({selectedPatient.patientCode || `ID #${selectedPatient.id}`}) — {selectedPatient.name}</span>
                          </div>
                          <button
                            type="button"
                            onClick={handlePrepareNewPatient}
                            className="text-emerald-700 hover:text-emerald-900 underline text-[11px] font-semibold cursor-pointer"
                          >
                            Change Patient / Register New
                          </button>
                        </div>
                      )}

                      {searchState === "multiple" && searchResults.length > 1 && (
                        <div className="mt-3 space-y-2">
                          <p className="text-xs font-bold text-[#D95B2F]">
                            Multiple patients found. Please select the correct patient:
                          </p>
                          <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto pr-1">
                            {searchResults.map((p) => (
                              <div
                                key={p.id}
                                onClick={() => handleSelectPatient(p)}
                                className="p-2.5 bg-white rounded-xl border border-[#CBD5E1] hover:border-[#D95B2F] flex items-center justify-between text-xs transition-all cursor-pointer shadow-2xs"
                              >
                                <div>
                                  <div className="font-bold text-[#1E293B] flex items-center gap-2">
                                    <span>{p.name}</span>
                                    <span className="font-mono text-[11px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md">
                                      {p.patientCode || `ID #${p.id}`}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-[#64748B] mt-0.5 flex flex-wrap items-center gap-3">
                                    <span>Phone: {p.phone || "—"}</span>
                                    <span>Age: {p.age !== null && p.age !== undefined ? `${p.age} yrs` : "—"}</span>
                                    <span>Gender: {p.gender || "—"}</span>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleSelectPatient(p);
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-[#D95B2F] hover:bg-[#c04e26] text-white font-bold text-[11px] cursor-pointer"
                                >
                                  Select
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {searchState === "not_found" && (
                        <div className="mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                          <div>
                            <span className="font-bold">Patient not found.</span> Please verify or register a new patient.
                          </div>
                          <button
                            type="button"
                            onClick={handlePrepareNewPatient}
                            className="px-3 py-1.5 rounded-lg bg-[#D95B2F] hover:bg-[#c04e26] text-white font-bold text-xs shrink-0 cursor-pointer flex items-center gap-1.5"
                          >
                            <UserPlus size={14} />
                            Register New Patient
                          </button>
                        </div>
                      )}

                      {searchState === "error" && (
                        <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-600 font-medium">
                          Unable to search patients. Please try again.
                        </div>
                      )}
                    </div>

                    {/* PATIENT INFORMATION SECTION */}
                    <div>
                      <div className="flex items-center justify-between mb-4">
                        <h2 className="text-base font-bold text-[#1E293B]">
                          Patient Information
                        </h2>
                        {selectedPatient ? (
                          <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full">
                            Existing Patient ({selectedPatient.patientCode || `ID #${selectedPatient.id}`})
                          </span>
                        ) : (
                          <span className="text-[11px] font-bold text-[#475569] bg-[#E2E8F0]/60 border border-[#CBD5E1]/70 px-2.5 py-0.5 rounded-full">
                            New Patient
                          </span>
                        )}
                      </div>

                      {errorMsg && (!errorMsg.toLowerCase().includes("phone") || errorMsg.includes("query") || errorMsg.includes("insert")) && (!errorMsg.toLowerCase().includes("email") || errorMsg.includes("query") || errorMsg.includes("insert")) && (
                        <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-600">
                          {errorMsg}
                        </div>
                      )}

                      <div className="space-y-4">
                        {/* Row 1: Patient ID & Patient Name */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Patient ID
                            </label>
                            <input
                              type="text"
                              readOnly
                              disabled
                              value={selectedPatient?.patientCode || (selectedPatient ? `ID #${selectedPatient.id}` : "Auto-generated on registration")}
                              className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-xs font-bold text-[#475569] bg-[#E2E8F0]/50 cursor-not-allowed select-none"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Patient Name <span className="text-red-500">*</span>
                            </label>
                            <input
                              type="text"
                              required
                              readOnly={Boolean(selectedPatient)}
                              disabled={Boolean(selectedPatient)}
                              placeholder="Enter full name"
                              value={patientName}
                              onChange={(e) => setPatientName(e.target.value)}
                              className={`w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all ${
                                selectedPatient ? "bg-slate-100 font-semibold cursor-not-allowed text-[#475569]" : ""
                              }`}
                            />
                          </div>
                        </div>

                        {/* Row 2: Country & Phone Number */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Country <span className="text-red-500">*</span>
                            </label>
                            <div className="relative">
                              <Globe className="absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8] pointer-events-none z-10" size={15} />
                              <select
                                value={patientCountryCode}
                                disabled={Boolean(selectedPatient)}
                                onChange={(e) => {
                                  setPatientCountryCode(e.target.value);
                                  setPatientPhone("");
                                  if (errorMsg) setErrorMsg("");
                                }}
                                className={`w-full pl-9 pr-8 py-2 rounded-xl border border-[#CBD5E1] text-sm font-semibold text-[#1E293B] bg-white appearance-none focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all cursor-pointer ${
                                  selectedPatient ? "bg-slate-100 cursor-not-allowed text-[#475569]" : ""
                                }`}
                              >
                                {COUNTRIES.map((c) => (
                                  <option key={c.code} value={c.code}>
                                    {c.flag} {c.name} ({c.dial})
                                  </option>
                                ))}
                              </select>
                              <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 text-[#94A3B8] pointer-events-none z-10" size={15} />
                            </div>
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label className="block text-xs font-bold text-[#475569]">
                                Phone Number <span className="text-red-500">*</span>
                              </label>
                              {patientPhone.length > 0 && (
                                <span
                                  className={`text-[10px] font-semibold ${
                                    validatePatientPhone(patientPhone, patientCountryCode).valid
                                      ? "text-emerald-600"
                                      : "text-[#94A3B8]"
                                  }`}
                                >
                                  {validatePatientPhone(patientPhone, patientCountryCode).valid
                                    ? "✓ Valid"
                                    : `${patientPhone.length}/${selectedCountry.maxLength}`}
                                </span>
                              )}
                            </div>
                            <div className="flex rounded-xl border border-[#CBD5E1] overflow-hidden focus-within:ring-2 focus-within:ring-[#D95B2F]/20 focus-within:border-[#D95B2F] transition-all bg-white">
                              <div className="flex items-center gap-1 px-2.5 bg-slate-100 border-r border-[#CBD5E1] shrink-0 text-xs font-bold text-[#475569] select-none">
                                <span>{selectedCountry.code}</span>
                                <span>{selectedCountry.dial}</span>
                              </div>
                              <input
                                type="tel"
                                inputMode="numeric"
                                maxLength={selectedCountry.maxLength}
                                required
                                readOnly={Boolean(selectedPatient)}
                                disabled={Boolean(selectedPatient)}
                                placeholder={selectedCountry.placeholder}
                                value={patientPhone}
                                onChange={(e) => {
                                  const val = e.target.value.replace(/\D/g, "").slice(0, selectedCountry.maxLength);
                                  setPatientPhone(val);
                                  if (errorMsg) setErrorMsg("");
                                }}
                                className={`flex-1 px-3 py-2 text-sm text-[#1E293B] placeholder-[#94A3B8] focus:outline-none bg-transparent min-w-0 ${
                                  selectedPatient ? "bg-slate-100 font-semibold cursor-not-allowed text-[#475569]" : ""
                                }`}
                              />
                            </div>
                            {patientPhone.length > 0 && !validatePatientPhone(patientPhone, patientCountryCode).valid && !selectedPatient && (
                              <p className="text-[11px] text-red-500 font-medium mt-1">
                                {selectedCountry.code === "IN"
                                  ? "Must start with 6, 7, 8, or 9 (10 digits)"
                                  : `${selectedCountry.localFormat} after ${selectedCountry.dial}`}
                              </p>
                            )}
                            {errorMsg && errorMsg.toLowerCase().includes("phone") && !errorMsg.includes("query") && !errorMsg.includes("insert") && (
                              <p className="text-[11px] text-red-600 font-semibold mt-1">
                                {errorMsg}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Row 3: Email & Age */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Email <span className="text-[11px] font-normal text-[#94A3B8]">(Optional)</span>
                            </label>
                            <input
                              type="email"
                              readOnly={Boolean(selectedPatient)}
                              disabled={Boolean(selectedPatient)}
                              placeholder="Enter email address"
                              value={patientEmail}
                              onChange={(e) => {
                                setPatientEmail(e.target.value);
                                if (errorMsg) setErrorMsg("");
                              }}
                              className={`w-full px-3.5 py-2 rounded-xl border text-sm text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 transition-all ${
                                selectedPatient
                                  ? "bg-slate-100 font-semibold cursor-not-allowed border-[#CBD5E1] text-[#475569]"
                                  : errorMsg && errorMsg.toLowerCase().includes("email")
                                  ? "border-red-400 focus:ring-red-500/20 focus:border-red-500"
                                  : "border-[#CBD5E1] focus:ring-[#D95B2F]/20 focus:border-[#D95B2F]"
                              }`}
                            />
                            {errorMsg && errorMsg.toLowerCase().includes("email") && !errorMsg.includes("query") && !errorMsg.includes("insert") && (
                              <p className="text-[11px] text-red-600 font-semibold mt-1">
                                {errorMsg}
                              </p>
                            )}
                          </div>

                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Age <span className="text-red-500">*</span>
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={150}
                              required
                              readOnly={Boolean(selectedPatient)}
                              disabled={Boolean(selectedPatient)}
                              placeholder="Enter age"
                              value={age}
                              onChange={(e) => {
                                const val = e.target.value.replace(/\D/g, "").slice(0, 3);
                                setAge(val);
                              }}
                              onWheel={(e) => e.currentTarget.blur()}
                              className={`w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm font-semibold text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${
                                selectedPatient ? "bg-slate-100 cursor-not-allowed text-[#475569]" : ""
                              }`}
                            />
                          </div>
                        </div>

                        {/* Row 4: Gender & Address */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Gender <span className="text-red-500">*</span>
                            </label>
                            <select
                              required
                              disabled={Boolean(selectedPatient)}
                              value={gender}
                              onChange={(e) => setGender(e.target.value)}
                              className={`w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm font-semibold text-[#1E293B] bg-white focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all ${
                                selectedPatient ? "bg-slate-100 cursor-not-allowed text-[#475569]" : "cursor-pointer"
                              }`}
                            >
                              <option value="" disabled>Select gender</option>
                              <option value="Male">Male</option>
                              <option value="Female">Female</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>

                          <div>
                            <label className="block text-xs font-bold text-[#475569] mb-1.5">
                              Address <span className="text-red-500">*</span>
                            </label>
                            <input
                              type="text"
                              required
                              readOnly={Boolean(selectedPatient)}
                              disabled={Boolean(selectedPatient)}
                              placeholder="Enter address"
                              value={address}
                              onChange={(e) => setAddress(e.target.value)}
                              className={`w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all ${
                                selectedPatient ? "bg-slate-100 cursor-not-allowed text-[#475569]" : ""
                              }`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* RIGHT COLUMN: APPOINTMENT DETAILS */}
                  <div className="lg:border-l lg:border-[#EDEFEB] lg:pl-8 space-y-5">
                    <h2 className="text-base font-bold text-[#1E293B]">
                      Appointment Details
                    </h2>

                    {/* Appointment Date (Read-only, selected from Step 1) */}
                    <div>
                      <label className="block text-xs font-bold text-[#475569] mb-1.5">
                        Appointment Date
                      </label>
                      <div className="w-full sm:w-64 px-3.5 py-2 rounded-xl border border-[#CBD5E1] bg-slate-50 text-sm font-semibold text-[#1E293B] flex items-center gap-2 select-none">
                        <Calendar size={15} className="text-[#D95B2F] shrink-0" />
                        <span>{appointmentDate ? format(parseISO(appointmentDate), "EEE, dd MMM yyyy") : "—"}</span>
                      </div>
                    </div>

                    {/* Session / Time Slots */}
                    <div>
                      {schedulingType === "TOKEN_BASED" ? (
                        <>
                          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                            <label className="block text-xs font-bold text-[#475569] flex items-center gap-1.5">
                              <Ticket size={14} className="text-[#D95B2F]" />
                              Session & Token Availability <span className="text-red-500">*</span>
                            </label>
                            <span className="text-[11px] font-bold text-[#D95B2F] bg-orange-50 border border-orange-200 px-2.5 py-0.5 rounded-full">
                              Token-Based Consultation
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-2">
                            {SESSIONS.map((s) => {
                              const isSelected = selectedSessionId === s.id;
                              const status = s.id === "morning" ? slotStatus.morning : slotStatus.evening;
                              const dynamicLabel = status.label || s.label;
                              const isClosed = dynamicLabel === "Closed" || dynamicLabel === "Closed on Sunday" || dynamicLabel === "Blocked";
                              const isExceeded = isOfflineSessionExceeded(appointmentDate, s.id as "morning" | "evening");
                              const remaining = isClosed || isExceeded ? 0 : status.remaining;
                              const isAvailable = !isClosed && !isExceeded && (status.isAvailable ?? true) && remaining > 0;

                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  disabled={!isAvailable}
                                  onClick={() => {
                                    if (isAvailable) setSelectedSessionId(s.id as "morning" | "evening");
                                  }}
                                  className={`p-3.5 rounded-2xl text-left border transition-all cursor-pointer ${
                                    !isAvailable
                                      ? "bg-red-50/70 text-red-400 border-red-200 cursor-not-allowed opacity-75"
                                      : isSelected
                                      ? "bg-[#D95B2F] text-white shadow-md border-[#D95B2F] ring-2 ring-[#D95B2F]/20"
                                      : "bg-white text-[#475569] border-[#CBD5E1] hover:border-[#D95B2F]/50 hover:bg-orange-50/20"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 mb-1.5">
                                    <span className="font-bold text-sm">
                                      {s.id === "morning" ? "Morning Session" : "Evening Session"}
                                    </span>
                                    <span
                                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold whitespace-nowrap ${
                                        !isAvailable
                                          ? "bg-red-100 text-red-600"
                                          : isSelected
                                          ? "bg-white/20 text-white"
                                          : "bg-[#D8F3E2] text-[#15803D]"
                                      }`}
                                    >
                                      {isClosed
                                        ? dynamicLabel === "Blocked" ? "Blocked" : "Closed"
                                        : isAvailable
                                        ? `${remaining} Tokens Left`
                                        : "Capacity Full"}
                                    </span>
                                  </div>

                                  <div className={`text-xs ${isSelected ? "text-white/90" : "text-[#64748B]"}`}>
                                    Timing: <span className="font-semibold">{dynamicLabel}</span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="flex items-center justify-between mb-2">
                            <label className="block text-xs font-bold text-[#475569]">
                              Time Slots <span className="text-red-500">*</span>
                            </label>
                            <span className="text-[11px] text-[#64748B] font-medium">
                              15 mins duration / slot
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {SESSIONS.map((s) => {
                              const isSelected = selectedSessionId === s.id;
                              const status = s.id === "morning" ? slotStatus.morning : slotStatus.evening;
                              const dynamicLabel = status.label || s.label;
                              const isClosed = dynamicLabel === "Closed" || dynamicLabel === "Closed on Sunday" || dynamicLabel === "Blocked";
                              const isExceeded = isOfflineSessionExceeded(appointmentDate, s.id as "morning" | "evening");
                              const remaining = isClosed || isExceeded ? 0 : status.remaining;
                              const isAvailable = !isClosed && !isExceeded && (status.isAvailable ?? true) && remaining > 0;

                              return (
                                <button
                                  key={s.id}
                                  type="button"
                                  disabled={!isAvailable}
                                  onClick={() => {
                                    if (isAvailable) setSelectedSessionId(s.id as "morning" | "evening");
                                  }}
                                  className={`px-3.5 py-3 rounded-xl text-xs font-bold tracking-wide transition-all text-left flex items-center justify-between gap-2 ${
                                    !isAvailable
                                      ? "bg-red-50/70 text-red-400 border border-red-200 cursor-not-allowed opacity-75"
                                      : isSelected
                                      ? "bg-[#D95B2F] text-white shadow-xs border border-[#D95B2F] cursor-pointer"
                                      : "bg-slate-50 text-[#475569] border border-[#CBD5E1] hover:border-[#94A3B8] hover:bg-slate-100 cursor-pointer"
                                  }`}
                                >
                                  <span>{dynamicLabel}</span>
                                  <span
                                    className={`text-[10px] px-2 py-0.5 rounded-md font-extrabold whitespace-nowrap ${
                                      !isAvailable
                                        ? "bg-red-100 text-red-600"
                                        : isSelected
                                        ? "bg-white/20 text-white"
                                        : "bg-[#D8F3E2] text-[#15803D]"
                                    }`}
                                  >
                                    {isClosed
                                      ? dynamicLabel === "Blocked" ? "Blocked" : "Closed"
                                      : isAvailable
                                      ? `${remaining} Slots Left`
                                      : "No slots"}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}

                      {!isCurrentSessionAvailable && (
                        <div className="mt-2.5 p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-600 flex items-center gap-2">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
                          <span>
                            No {schedulingType === "TOKEN_BASED" ? "tokens" : "slots"} are available for {currentSessionLabel} on this date.
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Consultation Amount, Payment Through & Payment Status */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-[#475569] mb-1.5">
                          Consultation Amount <span className="text-red-500">*</span>
                        </label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B] font-semibold text-sm">
                            ₹
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            required
                            placeholder="200"
                            value={amount}
                            onChange={(e) => {
                              const val = e.target.value.replace(/\D/g, "");
                              setAmount(val);
                            }}
                            className="w-full pl-7 pr-3 py-2 rounded-xl border border-[#CBD5E1] text-sm font-semibold text-[#1E293B] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#475569] mb-1.5">
                          Payment through <span className="text-[11px] font-normal text-[#94A3B8]">(Optional)</span>
                        </label>
                        <div className="h-[38px] rounded-xl border border-[#CBD5E1] flex items-center bg-white overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setPaymentThrough((prev) => (prev === "UPI" ? "" : "UPI"))}
                            className={`flex-1 h-full flex items-center justify-center text-xs font-bold transition-colors cursor-pointer ${
                              paymentThrough === "UPI"
                                ? "bg-[#D95B2F] text-white font-extrabold"
                                : "text-[#94A3B8] hover:text-[#475569] hover:bg-slate-50"
                            }`}
                          >
                            UPI
                          </button>
                          <div className="w-[1px] h-5 bg-[#CBD5E1]" />
                          <button
                            type="button"
                            onClick={() => setPaymentThrough((prev) => (prev === "Cash" ? "" : "Cash"))}
                            className={`flex-1 h-full flex items-center justify-center text-xs font-bold transition-colors cursor-pointer ${
                              paymentThrough === "Cash"
                                ? "bg-[#D95B2F] text-white font-extrabold"
                                : "text-[#94A3B8] hover:text-[#475569] hover:bg-slate-50"
                            }`}
                          >
                            Cash
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-[#475569] mb-1.5">
                          Payment Status <span className="text-[11px] font-normal text-[#94A3B8]">(Optional)</span>
                        </label>
                        <div className="h-[38px] rounded-xl border border-[#CBD5E1] flex items-center bg-white overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setPaymentStatus((prev) => (prev === "unpaid" ? "" : "unpaid"))}
                            className={`flex-1 h-full flex items-center justify-center text-xs font-bold transition-colors cursor-pointer ${
                              paymentStatus === "unpaid"
                                ? "bg-slate-200 text-[#334155] font-extrabold"
                                : "text-[#94A3B8] hover:text-[#475569] hover:bg-slate-50"
                            }`}
                          >
                            Unpaid
                          </button>
                          <div className="w-[1px] h-5 bg-[#CBD5E1]" />
                          <button
                            type="button"
                            onClick={() => setPaymentStatus((prev) => (prev === "paid" ? "" : "paid"))}
                            className={`flex-1 h-full flex items-center justify-center text-xs font-bold transition-colors cursor-pointer ${
                              paymentStatus === "paid"
                                ? "bg-[#16A34A] text-white font-extrabold"
                                : "text-[#94A3B8] hover:text-[#475569] hover:bg-slate-50"
                            }`}
                          >
                            Paid
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Notes */}
                    <div>
                      <label className="block text-xs font-bold text-[#475569] mb-1.5">
                        Notes <span className="text-xs font-normal text-[#94A3B8]">(Optional)</span>
                      </label>
                      <textarea
                        rows={2}
                        placeholder="Add any additional information.."
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl border border-[#CBD5E1] text-sm text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
                      />
                    </div>
                  </div>
                </div>

                {/* Footer Buttons */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-5 mt-6 border-t border-[#EDEFEB]">
                  <div className="text-[11px] order-2 sm:order-1">
                    {!isCurrentSessionAvailable ? (
                      <span className="text-red-500 font-semibold">
                        * All slots booked for this session
                      </span>
                    ) : patientPhone.length > 0 && !validatePatientPhone(patientPhone, patientCountryCode).valid ? (
                      <span className="text-red-500 font-semibold">
                        * Enter valid phone number for {selectedCountry.name}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-col sm:flex-row items-center gap-3 w-full sm:w-auto justify-end order-1 sm:order-2">
                    <button
                      type="button"
                      onClick={handleClear}
                      className="w-full sm:w-auto px-6 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-slate-50 text-[#475569] text-xs font-bold tracking-wide transition-all cursor-pointer"
                    >
                      Clear
                    </button>
                    <button
                      type="submit"
                      disabled={
                        !isCurrentSessionAvailable ||
                        !patientName.trim() ||
                        !validatePatientPhone(patientPhone, patientCountryCode).valid ||
                        !age.trim() ||
                        !gender.trim() ||
                        isSubmitting ||
                        Boolean(errorMsg)
                      }
                      className="w-full sm:w-auto px-7 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-bold tracking-wide shadow-xs transition-all disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-[#D95B2F] cursor-pointer"
                    >
                      {isSubmitting ? "Generating..." : "Generate Token"}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          ) : bookingResult ? (
            /* ================= TOKEN CONFIRMATION ================= */
            <div className="bg-white rounded-2xl border border-[#EDEFEB] p-4 sm:p-5 w-full shadow-sm animate-in fade-in zoom-in-95 duration-200">
              <div className="flex items-center gap-2 text-emerald-700 font-bold text-xs tracking-wider mb-3">
                <CheckCircle2 size={17} className="text-emerald-600" />
                Offline Booking Created
              </div>

              <div className="border border-[#EDEFEB] rounded-2xl p-4 sm:p-5 bg-[#F8FAFC]/50 text-center mb-4">
                <p className="text-xs font-bold tracking-widest text-[#94A3B8] mb-0.5">
                  Token
                </p>
                <h2 className="text-4xl sm:text-5xl font-extrabold text-[#D95B2F] tracking-tight mb-4">
                  {bookingResult.paymentStatus === "paid" && bookingResult.token
                    ? formatToken(bookingResult.token)
                    : "—"}
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 text-left">
                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Patient ID
                    </p>
                    <p className="text-sm font-bold font-mono text-[#1E293B]">
                      {bookingResult.patientCode || "—"}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Patient Name
                    </p>
                    <p className="text-sm font-bold text-[#1E293B] truncate">
                      {bookingResult.patientName}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Phone Number
                    </p>
                    <p className="text-sm font-bold font-mono text-[#1E293B]">
                      {bookingResult.patientPhone}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Age / Gender
                    </p>
                    <p className="text-sm font-bold text-[#1E293B]">
                      {bookingResult.age !== undefined && bookingResult.age !== null ? `${bookingResult.age} yrs / ${bookingResult.gender || "—"}` : "—"}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Date
                    </p>
                    <p className="text-sm font-bold text-[#1E293B]">
                      {formatReceiptDate(bookingResult.date)}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Slot
                    </p>
                    <p className="text-sm font-bold text-[#1E293B]">
                      {bookingResult.timeSlot}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Amount
                    </p>
                    <p className="text-sm font-bold text-[#1E293B]">
                      ₹{bookingResult.amount}
                    </p>
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Payment
                    </p>
                    {bookingResult.paymentStatus === "paid" ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-bold bg-emerald-50 text-emerald-700">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />✓ Paid
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-bold bg-slate-100 text-slate-600">
                        <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />Unpaid
                      </span>
                    )}
                  </div>

                  <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5">
                    <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                      Payment Through
                    </p>
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold bg-orange-50 text-[#D95B2F]">
                      {bookingResult.paymentThrough || "—"}
                    </span>
                  </div>

                  {bookingResult.address && (
                    <div className="bg-white border border-[#EDEFEB] rounded-xl px-3.5 py-2.5 sm:col-span-2 md:col-span-3">
                      <p className="text-[10px] font-bold text-[#94A3B8] tracking-wider mb-0.5">
                        Address
                      </p>
                      <p className="text-xs font-semibold text-[#1E293B]">
                        {bookingResult.address}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-3">
                {bookingResult.paymentStatus === "paid" && bookingResult.token && (
                  <button
                    type="button"
                    onClick={() => setIsPrintModalOpen(true)}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-bold tracking-wide shadow-xs transition-all cursor-pointer"
                  >
                    <Printer size={15} />
                    Print Receipt
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleNewRegistration}
                  className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-slate-50 text-[#334155] text-xs font-bold tracking-wide transition-all cursor-pointer"
                >
                  New Registration
                </button>
              </div>
            </div>
          ) : null}

          {/* PRINT RECEIPT MODAL */}
          {isPrintModalOpen && bookingResult && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-4">
              <div className="bg-white rounded-2xl border border-[#EDEFEB] shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
                <div className="flex items-center justify-between px-6 py-3.5 border-b border-[#EDEFEB] shrink-0 bg-white">
                  <h3 className="font-bold text-sm text-[#1E293B] tracking-wide">
                    Print Receipt
                  </h3>
                  <button
                    type="button"
                    onClick={() => setIsPrintModalOpen(false)}
                    className="text-[#94A3B8] hover:text-[#334155] p-1 rounded-lg transition-colors cursor-pointer"
                  >
                    <X size={18} />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 sm:p-5">
                  <div id="printable-receipt" className="border border-[#EDEFEB] rounded-2xl p-5 sm:p-6 bg-white shadow-xs text-center">
                    <div className="flex justify-center mb-2.5">
                      <img
                        src={logoImg}
                        alt="Susruta Hospital"
                        className="h-10 w-auto max-w-[210px] object-contain mx-auto"
                      />
                    </div>
                    <p className="text-xs text-[#64748B] mt-1 leading-relaxed text-center">
                      119, Ramulavari North Mada Street, Tirupati – 517 507
                    </p>

                    <div className="border-t border-dashed border-[#CBD5E1] my-4" />

                    <p className="text-[11px] font-bold text-[#475569] tracking-wider text-center">
                      OFFLINE APPOINTMENT RECEIPT
                    </p>
                    <p className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-widest mt-1 text-center">
                      Token Number
                    </p>
                    <h1 className="text-4xl font-extrabold text-[#D95B2F] tracking-tight mt-1 mb-1 text-center">
                      {formatToken(bookingResult.token)}
                    </h1>

                    <div className="border-t border-dashed border-[#CBD5E1] my-4" />

                    <div className="receipt-info-table space-y-2.5 my-4 text-xs">
                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          PATIENT ID
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] font-mono text-right text-xs break-all pl-2">
                          {bookingResult.patientCode || "—"}
                        </span>
                      </div>

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          PATIENT NAME
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                          {bookingResult.patientName}
                        </span>
                      </div>

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          PHONE NUMBER
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2 font-mono">
                          {maskPhone(bookingResult.patientPhone)}
                        </span>
                      </div>

                      
                      {bookingResult.patientEmail && (
                        <div className="receipt-row flex items-center justify-between">
                          <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                            EMAIL
                          </span>
                          <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                            {maskEmail(bookingResult.patientEmail)}
                          </span>
                        </div>
                      )}

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          DATE
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                          {formatShortDate(bookingResult.date)}
                        </span>
                      </div>

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          SLOT
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                          {bookingResult.timeSlot}
                        </span>
                      </div>

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          AMOUNT
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                          ₹{bookingResult.amount}
                        </span>
                      </div>

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          PAYMENT
                        </span>
                        <span className="receipt-value font-bold text-emerald-700 text-right text-xs pl-2">
                          PAID
                        </span>
                      </div>

                      <div className="receipt-row flex items-center justify-between">
                        <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                          PAYMENT THROUGH
                        </span>
                        <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2 uppercase">
                          {bookingResult.paymentThrough || "UPI"}
                        </span>
                      </div>
                    </div>

                    <div className="border-t border-dashed border-[#CBD5E1] my-4" />

                    <div className="py-1 text-center">
                      {qrCodeUrl ? (
                        <img
                          src={qrCodeUrl}
                          alt={`Token ${formatToken(bookingResult.token)} QR Code`}
                          className="w-32 h-32 mx-auto rounded-lg"
                        />
                      ) : (
                        <div className="w-32 h-32 mx-auto bg-slate-100 rounded-lg flex items-center justify-center text-xs text-slate-400">
                          Generating QR...
                        </div>
                      )}

                      <p className="font-bold text-xs text-[#1E293B] tracking-wider uppercase mt-2 text-center">
                        TOKEN: {formatToken(bookingResult.token)}
                      </p>
                      <p className="text-[11px] font-semibold text-[#D95B2F] mt-1.5 max-w-[260px] mx-auto leading-tight text-center">
                        Scan this QR code to upload medical documents for your offline consultation.
                      </p>
                      <p className="text-[10px] text-[#64748B] mt-0.5 text-center">
                        QR access expires after 24 hours.
                      </p>
                    </div>

                    <div className="border-t border-dashed border-[#CBD5E1] my-4" />

                    <p className="text-xs text-[#94A3B8] italic text-center">
                      Thank you for choosing Susruta Hospital.
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 px-6 py-3.5 border-t border-[#EDEFEB] bg-slate-50/70 shrink-0">
                  <button
                    type="button"
                    onClick={handlePrint}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-bold tracking-wide shadow-xs transition-all cursor-pointer"
                  >
                    <Printer size={15} />
                    Print Receipt
                  </button>

                  <button
                    type="button"
                    onClick={() => setIsPrintModalOpen(false)}
                    className="px-5 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-slate-100 text-[#475569] text-xs font-bold tracking-wide transition-all cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Print CSS styling */}
          <style>{`
            @page {
              size: auto;
              margin: 8mm auto;
            }
            @media print {
              .grecaptcha-badge {
                visibility: hidden !important;
                opacity: 0 !important;
                display: none !important;
              }
              html, body {
                margin: 0 !important;
                padding: 0 !important;
                background: #ffffff !important;
                width: 100% !important;
                height: auto !important;
              }
              body * {
                visibility: hidden;
              }
              #printable-receipt, #printable-receipt * {
                visibility: visible;
              }
              #printable-receipt {
                position: absolute;
                left: 50%;
                top: 10px;
                transform: translateX(-50%);
                width: 320px;
                max-width: 80mm;
                padding: 20px !important;
                margin: 0 auto !important;
                border: 1px solid #CBD5E1 !important;
                border-radius: 16px !important;
                background: #ffffff !important;
                box-shadow: none !important;
                page-break-inside: avoid;
                break-inside: avoid;
              }
              #printable-receipt .receipt-info-table {
                width: 100% !important;
              }
              #printable-receipt .receipt-row {
                display: flex !important;
                justify-content: space-between !important;
                align-items: center !important;
                width: 100% !important;
                margin-bottom: 8px !important;
              }
              #printable-receipt .receipt-label {
                text-align: left !important;
                white-space: nowrap !important;
                font-weight: 700 !important;
              }
              #printable-receipt .receipt-value {
                text-align: right !important;
                font-weight: 700 !important;
              }
            }
          `}</style>
        </div>
      </div>
  );
}

export default function AdminOfflineRegister() {
  return (
    <AdminLayout>
      <OfflineRegisterContent />
    </AdminLayout>
  );
}
