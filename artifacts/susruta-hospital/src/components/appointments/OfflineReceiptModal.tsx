import React, { useEffect, useState } from "react";
import { format, parseISO } from "date-fns";
import { Printer, X } from "lucide-react";
import QRCode from "qrcode";
import logoImg from "@assets/logo_1773840200056.png";
import { formatToken } from "@/lib/token-utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface ReceiptAppointment {
  id: number;
  patientName: string;
  patientPhone: string;
  patientEmail?: string | null;
  patientCode?: string | null;
  date: string;
  timeSlot: string;
  paymentStatus: string;
  paymentMode?: string | null;
  paymentThrough?: string | null;
  amount?: number | null;
  notes?: string | null;
  tokenNumber?: number | null;
  token?: string | null;
  age?: number | null;
  gender?: string | null;
  address?: string | null;
  uploadToken?: string | null;
}

export function OfflineReceiptModal({
  appt,
  onClose,
  fetchAppointmentUrl,
}: {
  appt: ReceiptAppointment;
  onClose: () => void;
  fetchAppointmentUrl?: (id: number) => string;
}) {
  const [qrCodeUrl, setQrCodeUrl] = useState<string>("");
  const [resolvedToken, setResolvedToken] = useState<string>(appt.uploadToken || "");

  let notesObj: Record<string, any> = {};
  if (appt.notes) {
    try {
      notesObj = JSON.parse(appt.notes);
    } catch {
      notesObj = {};
    }
  }

  const rawToken =
    appt.tokenNumber ??
    appt.token ??
    notesObj.tokenNumber ??
    notesObj.token ??
    null;
  const token = rawToken !== null && rawToken !== undefined && rawToken !== "" ? formatToken(rawToken) : "001";
  const patientCode = appt.patientCode || notesObj.patientCode || "—";
  const amount = appt.amount || notesObj.amount || 200;
  const paymentThrough = (appt.paymentThrough || notesObj.paymentThrough || appt.paymentMode || "UPI").toUpperCase();
  const isPaid = appt.paymentStatus === "paid";
  const age = appt.age !== undefined ? appt.age : notesObj.age;
  const gender = appt.gender || notesObj.gender;
  const address = appt.address || notesObj.address;

  useEffect(() => {
    const activeToken = appt.uploadToken || notesObj.uploadToken || resolvedToken;

    const renderQr = (tok: string) => {
      const baseUrl = window.location.origin;
      const uploadFullUrl = `${baseUrl}${BASE}/portal/document-upload?token=${encodeURIComponent(tok)}`;

      QRCode.toDataURL(uploadFullUrl, {
        width: 140,
        margin: 1,
        color: {
          dark: "#1E293B",
          light: "#FFFFFF",
        },
      })
        .then((url) => setQrCodeUrl(url))
        .catch((err) => console.error("QR Code error:", err));
    };

    if (activeToken) {
      renderQr(activeToken);
      return;
    }

    const detailUrl = fetchAppointmentUrl
      ? fetchAppointmentUrl(appt.id)
      : `${BASE}/api/appointments/${appt.id}`;

    fetch(detailUrl, { credentials: "include" })
      .then(async (res) => {
        if (!res.ok) return null;
        return res.json();
      })
      .then((data) => {
        if (data?.uploadToken) {
          setResolvedToken(data.uploadToken);
          renderQr(data.uploadToken);
        }
      })
      .catch((err) => console.error("Failed to fetch appointment upload token:", err));
  }, [appt.id, appt.uploadToken, notesObj.uploadToken, resolvedToken]);

  function maskPhone(p?: string) {
    if (!p) return "N/A";
    const clean = p.replace(/\D/g, "");
    if (clean.length >= 10) {
      const start = clean.slice(-10, -5);
      return `${start} XXXXX`;
    }
    return p;
  }

  function maskEmail(email?: string | null) {
    if (!email || typeof email !== "string") return "";
    const trimmed = email.trim();
    const parts = trimmed.split("@");
    if (parts.length !== 2) return trimmed;
    const [local, domain] = parts;
    if (local.length <= 2) {
      return `${local.charAt(0)}***@${domain}`;
    }
    const visibleCount = local.length > 4 ? 4 : Math.max(1, local.length - 2);
    return `${local.slice(0, visibleCount)}***@${domain}`;
  }

  function formatShortDate(d?: string) {
    if (!d) return "";
    try {
      return format(parseISO(d), "dd MMM yyyy").toUpperCase();
    } catch {
      return d;
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-4">
      <div className="bg-white rounded-2xl border border-[#EDEFEB] shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between px-6 py-3.5 border-b border-[#EDEFEB] shrink-0 bg-white">
          <h3 className="font-bold text-sm text-[#1E293B] tracking-wide">Print Receipt</h3>
          <button
            type="button"
            onClick={onClose}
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

            <p className="text-[11px] font-bold text-[#475569] uppercase tracking-wider text-center">
              APPOINTMENT RECEIPT
            </p>
            <p className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-widest mt-1 text-center">
              TOKEN NUMBER
            </p>
            <h1 className="text-4xl font-extrabold text-[#D95B2F] tracking-tight mt-1 mb-1 text-center">
              {token}
            </h1>

            <div className="border-t border-dashed border-[#CBD5E1] my-4" />

            <div className="receipt-info-table space-y-2.5 my-4 text-xs">
              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PATIENT ID
                </span>
                <span className="receipt-value font-bold text-[#1E293B] font-mono text-right text-xs break-all pl-2">
                  {patientCode}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PATIENT NAME
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                  {appt.patientName}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PHONE NUMBER
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2 font-mono">
                  {maskPhone(appt.patientPhone)}
                </span>
              </div>

              {age !== undefined && age !== null && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    AGE / GENDER
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                    {age} yrs {gender ? `/ ${gender}` : ""}
                  </span>
                </div>
              )}

              {address && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    ADDRESS
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                    {address}
                  </span>
                </div>
              )}

              {appt.patientEmail && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    EMAIL
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs break-words pl-2">
                    {maskEmail(appt.patientEmail)}
                  </span>
                </div>
              )}

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  DATE
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                  {formatShortDate(appt.date)}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  SLOT
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                  {appt.timeSlot}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  AMOUNT
                </span>
                <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2">
                  ₹{amount}
                </span>
              </div>

              <div className="receipt-row flex items-center justify-between">
                <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                  PAYMENT
                </span>
                <span
                  className={`receipt-value font-bold text-right text-xs pl-2 ${
                    isPaid ? "text-emerald-700" : "text-red-600"
                  }`}
                >
                  {isPaid ? "PAID" : "UNPAID"}
                </span>
              </div>

              {isPaid && (
                <div className="receipt-row flex items-center justify-between">
                  <span className="receipt-label font-bold text-[#64748B] uppercase tracking-wider text-[11px] text-left shrink-0">
                    PAYMENT THROUGH
                  </span>
                  <span className="receipt-value font-bold text-[#1E293B] text-right text-xs pl-2 uppercase">
                    {paymentThrough}
                  </span>
                </div>
              )}
            </div>

            <div className="border-t border-dashed border-[#CBD5E1] my-4" />

            <div className="py-1 text-center">
              {qrCodeUrl ? (
                <img
                  src={qrCodeUrl}
                  alt={`Token ${token} QR Code`}
                  className="w-32 h-32 mx-auto rounded-lg"
                />
              ) : (
                <div className="w-32 h-32 mx-auto bg-slate-100 rounded-lg flex items-center justify-center text-xs text-slate-400">
                  Generating QR...
                </div>
              )}

              <p className="font-bold text-xs text-[#1E293B] tracking-wider uppercase mt-2 text-center">
                TOKEN: {token}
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
            onClick={() => window.print()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#c04e26] text-white text-xs font-bold tracking-wide shadow-sm transition-all cursor-pointer"
          >
            <Printer size={15} />
            Print Receipt
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl border border-[#CBD5E1] hover:bg-slate-100 text-[#475569] text-xs font-bold tracking-wide transition-all cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>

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
  );
}
