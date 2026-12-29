import { useEffect, useState } from "react";
import { CheckCircle2, AlertCircle, Send, Loader2, MessageCircle } from "lucide-react";

interface OpenWaStatus {
  configured: boolean;
  apiKeyConfigured: boolean;
  baseUrlConfigured: boolean;
  sessionIdConfigured: boolean;
}

interface TestResult {
  ok: boolean;
  httpStatus: number | null;
  messageId: string | null;
  chatId?: string;
  error?: string;
}

const API_BASE = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

export function OpenWaTestCard() {
  const [status, setStatus] = useState<OpenWaStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("Susruta Hospital WhatsApp integration test");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);

  useEffect(() => {
    setStatusLoading(true);
    fetch(`${API_BASE}/openwa/status`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setStatus(data))
      .catch(() => setStatus(null))
      .finally(() => setStatusLoading(false));
  }, []);

  async function handleTest() {
    if (sending) return;
    setResult(null);
    setSending(true);
    try {
      const res = await fetch(`${API_BASE}/openwa/test`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: phone.trim(), message: message.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      setResult({
        ok: Boolean(res.ok && data.ok),
        httpStatus: data.httpStatus ?? res.status,
        messageId: data.messageId ?? null,
        chatId: data.chatId,
        error: data.error || data.message,
      });
    } catch (err: any) {
      setResult({
        ok: false,
        httpStatus: null,
        messageId: null,
        error: err?.message || "Network error",
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-border shadow-sm overflow-hidden">
      <div className="px-6 py-4 border-b border-border bg-muted/20">
        <div className="flex items-center gap-2.5 mb-0.5">
          <MessageCircle size={16} className="text-[#1a3d2b]" />
          <h3 className="font-bold text-base text-foreground">
            WhatsApp (OpenWA Gateway v0.39.2) — Test Connection
          </h3>
        </div>
        <p className="text-xs text-muted-foreground">
          Verify backend OpenWA Gateway connectivity. Credentials are read strictly from server environment variables.
        </p>
      </div>

      <div className="p-6 space-y-4">
        <div className="flex flex-wrap gap-2">
          {statusLoading ? (
            <span className="text-xs text-muted-foreground">Checking gateway configuration...</span>
          ) : (
            [
              ["OPENWA_BASE_URL", status?.baseUrlConfigured],
              ["OPENWA_SESSION_ID", status?.sessionIdConfigured],
              ["OPENWA_API_KEY", status?.apiKeyConfigured],
            ].map(([label, ok]) => (
              <span
                key={String(label)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono border ${
                  ok
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-red-50 text-red-700 border-red-200"
                }`}
              >
                {ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                {label}
              </span>
            ))
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-foreground/75 uppercase tracking-wide mb-1.5">
              Test Recipient Number
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+919876543210"
              className="w-full px-3.5 py-2.5 border border-border rounded-xl text-sm font-mono bg-white focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              Include country code (e.g. +919876543210). Normalized to @c.us on the backend.
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-foreground/75 uppercase tracking-wide mb-1.5">
              Test Message
            </label>
            <input
              type="text"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full px-3.5 py-2.5 border border-border rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleTest}
            disabled={sending || !status?.configured || !phone.trim()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1a3d2b] text-white text-sm font-semibold hover:bg-[#1a3d2b]/90 disabled:opacity-50 transition-all cursor-pointer"
          >
            {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            {sending ? "Sending Test..." : "Send Test Message"}
          </button>
          {!statusLoading && !status?.configured && (
            <span className="text-xs text-amber-700 font-medium">
              Configure OPENWA_BASE_URL, OPENWA_SESSION_ID, and OPENWA_API_KEY in backend environment variables to enable testing.
            </span>
          )}
        </div>

        {result && (
          <div
            className={`rounded-xl px-4 py-3 border text-sm ${
              result.ok
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            <div className="font-semibold">
              {result.ok
                ? `Gateway accepted submission for ${result.chatId}`
                : result.error || "Test failed"}
            </div>
            <div className="text-xs font-mono mt-1 opacity-90">
              HTTP Status: {result.httpStatus ?? "N/A"} · Message ID: {result.messageId ?? "—"}
            </div>
            {result.ok && (
              <p className="text-xs mt-1.5 text-emerald-700">
                Note: HTTP success confirms gateway submission only. Please confirm actual receipt on the recipient&apos;s WhatsApp.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
