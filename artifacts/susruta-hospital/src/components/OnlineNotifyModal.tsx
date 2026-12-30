import React, { useEffect, useState } from "react";
import { Bell, Loader2, X } from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface OnlineNotifyModalProps {
  appt: {
    id: number;
    patientName: string;
    dateLabel: string;
  } | null;
  onClose: () => void;
  onSuccess: (apptId: number, nextNotifiedAt: string) => void;
}

export function OnlineNotifyModal({ appt, onClose, onSuccess }: OnlineNotifyModalProps) {
  const [messageType, setMessageType] = useState<"default" | "custom">("default");
  const [customMessage, setCustomMessage] = useState("");
  const [formError, setFormError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (appt) {
      setMessageType("default");
      setCustomMessage("");
      setFormError("");
    }
  }, [appt?.id]);

  if (!appt) return null;

  async function handleSubmit() {
    if (!appt || submitting) return;
    const trimmedCustom = customMessage.trim();
    if (messageType === "custom" && !trimmedCustom) {
      setFormError("Please enter a custom message.");
      return;
    }

    setSubmitting(true);
    setFormError("");
    try {
      const res = await fetch(`${BASE}/api/online-appointments/admin/${appt.id}/next-notify`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messageType,
          ...(messageType === "custom" ? { customMessage: trimmedCustom } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || "Failed to send notification.");
      }
      onSuccess(appt.id, data?.nextNotifiedAt || new Date().toISOString());
    } catch (err: any) {
      setFormError(err?.message || "Failed to send notification. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl border border-[#EDEFEB] shadow-2xl w-full max-w-md overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#EDEFEB] flex items-center justify-between bg-[#FAFBF9]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-[#FDF2EE] text-[#D65A2F] flex items-center justify-center">
              <Bell size={16} />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#1B3227]">Notify Patient</h3>
              <p className="text-xs text-[#6B7280]">
                {appt.patientName} • {appt.dateLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close notify popup"
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 cursor-pointer disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <label
            className={`block rounded-xl border p-3.5 cursor-pointer transition-colors ${
              messageType === "default"
                ? "border-[#D95B2F] bg-[#FDF2EE]/50"
                : "border-[#E6E8E3] hover:bg-[#FAFBF9]"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <input
                type="radio"
                name="onlineNotifyMessageType"
                checked={messageType === "default"}
                onChange={() => {
                  setMessageType("default");
                  setFormError("");
                }}
                className="accent-[#D95B2F]"
              />
              <span className="text-sm font-bold text-[#1B3227]">Default Message</span>
            </div>
            <p className="text-xs text-[#5C6B63] mt-1.5 pl-6 leading-relaxed">
              You&apos;re Next! — Alerts the patient that their online consultation is coming up next and to stay available in the portal.
            </p>
          </label>

          <label
            className={`block rounded-xl border p-3.5 cursor-pointer transition-colors ${
              messageType === "custom"
                ? "border-[#D95B2F] bg-[#FDF2EE]/50"
                : "border-[#E6E8E3] hover:bg-[#FAFBF9]"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <input
                type="radio"
                name="onlineNotifyMessageType"
                checked={messageType === "custom"}
                onChange={() => {
                  setMessageType("custom");
                  setFormError("");
                }}
                className="accent-[#D95B2F]"
              />
              <span className="text-sm font-bold text-[#1B3227]">Custom Message</span>
            </div>
            {messageType === "custom" && (
              <div className="mt-3 pl-6">
                <textarea
                  rows={4}
                  value={customMessage}
                  onChange={(e) => {
                    setCustomMessage(e.target.value);
                    if (formError) setFormError("");
                  }}
                  placeholder="Enter a personalized message for the patient..."
                  className="w-full rounded-xl border border-[#D7DDD7] bg-white px-3 py-2 text-xs text-[#1B3227] focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/30 focus:border-[#D95B2F] resize-y"
                />
              </div>
            )}
          </label>

          {formError && <p className="text-xs font-medium text-red-600">{formError}</p>}
        </div>

        <div className="px-5 py-3.5 border-t border-[#EDEFEB] bg-[#FAFBF9] flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-[#42493E] bg-white border border-[#E2E6E0] hover:bg-gray-50 cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#D95B2F] hover:bg-[#c04e26] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {submitting && <Loader2 size={13} className="animate-spin" />}
            Send Notification
          </button>
        </div>
      </div>
    </div>
  );
}
