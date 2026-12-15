import React, { useState, useEffect, useRef, useCallback } from "react";
import { AdminLayout } from "@/components/admin/AdminLayout";
import { AdminToastContainer } from "@/components/admin/AdminToast";
import { ConfirmDeleteDialog } from "@/components/ConfirmDeleteDialog";
import { useAdminNotifications } from "@/hooks/useAdminNotifications";
import {
  Users, Upload, Download, Trash2, RefreshCw, AlertCircle,
  CheckCircle2, FileSpreadsheet, Send, X, Loader2, Mail, Bell,
  Bold, Italic, Underline, List, ListOrdered, Quote, Minus,
  Heading2, Heading3, Eye, Pencil, Link2, Eraser, Clock,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { HOSPITAL_LOGO_DATA_URL } from "@/lib/hospital-logo-b64";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = `${BASE}/api`;

type Sub = { id: number; name: string; phone: string; email: string; country?: string; subscribedAt: string; unsubscribed: boolean; unsubscribedAt?: string | null; unsubscribeReason?: string | null };
type BroadcastEvent =
  | { type: "start"; total: number; delayMs: number }
  | { type: "sent"; current: number; total: number; email: string; name: string }
  | { type: "error"; current: number; total: number; email: string; name: string; message: string }
  | { type: "tick" }
  | { type: "done"; sent: number; failed: number; total: number };

function apiFetch(path: string, opts: RequestInit = {}) {
  return fetch(`${API}${path}`, { credentials: "include", ...opts }).then((r) =>
    r.status === 204 ? null : r.json()
  );
}


// ── Rich Text Toolbar Button ──────────────────────────────────
function ToolBtn({ title, onClick, active, children }: {
  title: string; onClick: () => void; active?: boolean; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => { e.preventDefault(); onClick(); }}
      className={cn(
        "p-1.5 rounded-lg transition-colors text-sm leading-none",
        active ? "bg-[#1a3d2b] text-white" : "text-muted-foreground hover:bg-muted hover:text-foreground"
      )}
    >
      {children}
    </button>
  );
}

// ── Email Preview wrapper (mirrors the real email template) ──
function EmailPreview({ subject, bodyHtml }: { subject: string; bodyHtml: string }) {
  const styledBody = (bodyHtml || "")
    .replace(/<h1(?=[> ])/g, '<h1 style="color:#1a3d2b;font-size:22px;font-weight:bold;margin:0 0 14px;"')
    .replace(/<h2(?=[> ])/g, '<h2 style="color:#1a3d2b;font-size:18px;font-weight:bold;margin:0 0 12px;"')
    .replace(/<h3(?=[> ])/g, '<h3 style="color:#2d6a4f;font-size:15px;font-weight:bold;margin:0 0 10px;"')
    .replace(/<p(?=[> ])/g, '<p style="color:#555;font-size:14px;line-height:1.7;margin:0 0 12px;"')
    .replace(/<ul(?=[> ])/g, '<ul style="color:#555;font-size:14px;line-height:1.7;margin:0 0 12px;padding-left:24px;list-style-type:disc;"')
    .replace(/<ol(?=[> ])/g, '<ol style="color:#555;font-size:14px;line-height:1.7;margin:0 0 12px;padding-left:24px;list-style-type:decimal;"')
    .replace(/<li(?=[> ])/g, '<li style="display:list-item;list-style-type:inherit;margin-bottom:4px;"')
    .replace(/<blockquote(?=[> ])/g, '<blockquote style="border-left:4px solid #2d6a4f;margin:0 0 14px;padding:12px 16px;background:#f0f7f4;border-radius:0 6px 6px 0;font-style:italic;"')
    .replace(/<hr(?=[> /])/g, '<hr style="border:none;border-top:1px solid #e8e8e8;margin:18px 0;"')
    .replace(/<strong(?=[> ])/g, '<strong style="color:#333;"');

  return (
    <div className="bg-gray-100 rounded-xl p-4 overflow-auto max-h-[420px]">
      <style>{`
        .email-preview-body ol {
          list-style-type: decimal !important;
          padding-left: 1.75rem !important;
          margin: 0.5rem 0 !important;
        }
        .email-preview-body ol li {
          display: list-item !important;
          list-style-type: decimal !important;
        }
        .email-preview-body ul {
          list-style-type: disc !important;
          padding-left: 1.75rem !important;
          margin: 0.5rem 0 !important;
        }
        .email-preview-body ul li {
          display: list-item !important;
          list-style-type: disc !important;
        }
      `}</style>
      <div style={{ maxWidth: 480, margin: "0 auto", background: "#fff", borderRadius: 12, overflow: "hidden", boxShadow: "0 2px 10px rgba(0,0,0,0.08)", fontFamily: "Arial,sans-serif" }}>
        {/* Header */}
        <div style={{ background: "#1a3d2b", padding: "20px 14px", textAlign: "center" }}>
          <div style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "8px", whiteSpace: "nowrap" }}>
            <img
              src={HOSPITAL_LOGO_DATA_URL}
              alt="Susruta Hospital"
              style={{ width: "28px", height: "28px", objectFit: "contain", verticalAlign: "middle", flexShrink: 0 }}
            />
            <span style={{ color: "#fff", fontWeight: "bold", fontSize: 17, letterSpacing: 0.5, whiteSpace: "nowrap" }}>SUSRUTA HOSPITAL</span>
          </div>
          <div style={{ color: "rgba(255,255,255,0.85)", fontSize: 11, marginTop: 5, whiteSpace: "nowrap", letterSpacing: 0.3 }}>Authentic Ayurvedic Healthcare · Tirupati</div>
        </div>
        {/* Body */}
        <div style={{ padding: "28px 28px 20px" }}>
          <p style={{ color: "#444", fontSize: 14, margin: "0 0 18px" }}>Namaste, <strong>[Subscriber Name]</strong> 🙏</p>
          <div
            className="email-preview-body"
            dangerouslySetInnerHTML={{ __html: styledBody || '<p style="color:#aaa;font-size:14px;">Your message will appear here…</p>' }}
          />
          <hr style={{ border: "none", borderTop: "1px solid #f0f0f0", margin: "20px 0 14px" }} />
          <p style={{ color: "#bbb", fontSize: 10, margin: 0, lineHeight: 1.6 }}>
            You are receiving this because you subscribed for updates from Susruta Hospital.<br />
            To unsubscribe, reply with the subject <em>Unsubscribe</em>.
          </p>
        </div>
        {/* Footer */}
        <div style={{ padding: "10px 28px 20px", borderTop: "1px solid #f0f0f0" }}>
          <p style={{ color: "#ccc", fontSize: 10, margin: 0, textAlign: "center" }}>
            Susruta Hospital · 119, Ramulavari North Mada Street, Tirupati - 517 507<br />
            Phone: +91 9492068180 · susrutahospital.com
          </p>
        </div>
      </div>
    </div>
  );
}

// ── Compose Draft Persistence & Form Types ─────────────────────
const COMPOSE_DRAFT_KEY = "susruta_newsletter_draft_v1";

interface ComposeFormState {
  subject: string;
  body: string;
  delayMs: number;
}

const defaultComposeForm: ComposeFormState = {
  subject: "",
  body: "",
  delayMs: 2000,
};

function loadComposeDraft(): ComposeFormState {
  try {
    const raw = localStorage.getItem(COMPOSE_DRAFT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return {
          subject: typeof parsed.subject === "string" ? parsed.subject : "",
          body: typeof parsed.body === "string" ? parsed.body : "",
          delayMs: typeof parsed.delayMs === "number" ? parsed.delayMs : 2000,
        };
      }
    }
  } catch {}
  return defaultComposeForm;
}

// ── Compose Modal ─────────────────────────────────────────────
function ComposeModal({ count, onClose }: { count: number; onClose: () => void }) {
  const [tab, setTab] = useState<"compose" | "preview">("compose");
  const [form, setForm] = useState<ComposeFormState>(() => loadComposeDraft());
  const editorRef = useRef<HTMLDivElement>(null);

  // Streaming state
  const [phase, setPhase] = useState<"compose" | "sending" | "done">("compose");
  const [events, setEvents] = useState<BroadcastEvent[]>([]);
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(0);
  const [doneResult, setDoneResult] = useState<{ sent: number; failed: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  // Auto-scroll log
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [events]);

  // Persist draft to localStorage on any form update
  useEffect(() => {
    try {
      if (form.subject.trim() || (form.body.trim() && form.body !== "<br>")) {
        localStorage.setItem(COMPOSE_DRAFT_KEY, JSON.stringify(form));
      }
    } catch {}
  }, [form]);

  // Synchronize editor innerHTML on mount and whenever tab switches back to compose
  useEffect(() => {
    if (editorRef.current) {
      if (form.body && editorRef.current.innerHTML !== form.body) {
        editorRef.current.innerHTML = form.body;
      }
    }
  }, [tab]);

  // Direct editor input handler
  const handleEditorInput = () => {
    if (editorRef.current) {
      const html = editorRef.current.innerHTML;
      setForm((prev) => ({ ...prev, body: html }));
      if (error) setError("");
    }
  };

  // Toolbar commands
  function exec(cmd: string, value?: string) {
    document.execCommand(cmd, false, value);
    if (editorRef.current) {
      editorRef.current.focus();
      const html = editorRef.current.innerHTML;
      setForm((prev) => ({ ...prev, body: html }));
      if (error) setError("");
    }
  }

  function handleTabChange(t: "compose" | "preview") {
    if (t === "preview") {
      // Capture the current editor HTML before viewing preview
      if (editorRef.current) {
        const html = editorRef.current.innerHTML;
        setForm((prev) => ({ ...prev, body: html }));
      }
    }
    setTab(t);
  }

  async function send() {
    const html = (editorRef.current?.innerHTML || form.body || "").trim();
    const cleanText = html.replace(/<[^>]*>/g, "").trim();
    if (!form.subject.trim() || (!html || html === "<br>" || !cleanText)) {
      setError("Please add a subject and message body.");
      return;
    }
    setError("");
    setPhase("sending");
    setEvents([]);
    setCurrent(0);

    try {
      const response = await fetch(`${API}/subscribers/broadcast`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: form.subject, bodyHtml: html, delayMs: form.delayMs }),
      });

      if (!response.ok) {
        const err = await response.json();
        setError(err.message || "Broadcast failed.");
        setPhase("compose");
        return;
      }

      // Successfully initiated broadcast, clear saved draft
      try {
        localStorage.removeItem(COMPOSE_DRAFT_KEY);
      } catch {}

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as BroadcastEvent;
            if (ev.type === "tick") continue;
            if (ev.type === "start") {
              setTotal(ev.total);
            } else if (ev.type === "sent" || ev.type === "error") {
              setCurrent(ev.current);
              setEvents((prev) => [...prev, ev]);
            } else if (ev.type === "done") {
              setDoneResult({ sent: ev.sent, failed: ev.failed, total: ev.total });
              setPhase("done");
            }
          } catch {}
        }
      }
      setPhase("done");
      setDoneResult((prev) => prev || {
        sent: events.filter((e) => e.type === "sent").length,
        failed: events.filter((e) => e.type === "error").length,
        total: total || count,
      });
    } catch (err: any) {
      setError(err.message || "Connection error during broadcast.");
      setPhase("compose");
    }
  }

  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  const sentCount = events.filter((e) => e.type === "sent").length;
  const failedCount = events.filter((e) => e.type === "error").length;

  // Estimated time remaining
  function eta() {
    const remaining = total - current;
    const secs = Math.ceil((remaining * form.delayMs) / 1000);
    if (secs < 60) return `~${secs}s remaining`;
    return `~${Math.ceil(secs / 60)}m remaining`;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh]">

        {/* Header */}
        <div className="bg-[#D95B2F] px-6 py-4 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-3">
            <Mail size={17} className="text-white" />
            <div>
              <h2 className="text-white font-bold text-sm">Send newsletter to all subscribers</h2>
              <p className="text-white/80 text-xs mt-0.5">
                {count} recipient{count !== 1 ? "s" : ""} · from updates@susrutahospital.com · {form.delayMs / 1000}s between sends
              </p>
            </div>
          </div>
          {phase !== "sending" && (
            <button onClick={onClose} className="text-white/50 hover:text-white p-1 rounded-lg hover:bg-white/10 cursor-pointer">
              <X size={17} />
            </button>
          )}
        </div>

        {/* ── Sending / Done Phase ── */}
        {phase !== "compose" && (
          <div className="flex flex-col flex-1 overflow-hidden">
            {/* Progress bar */}
            <div className="px-6 pt-5 pb-3 flex-shrink-0">
              {phase === "done" && doneResult ? (
                <div className="text-center py-2">
                  <div className={cn("w-14 h-14 rounded-full flex items-center justify-center mx-auto mb-3", doneResult.failed === 0 ? "bg-green-100" : "bg-amber-100")}>
                    {doneResult.failed === 0 ? <CheckCircle2 size={28} className="text-green-600" /> : <AlertCircle size={28} className="text-amber-600" />}
                  </div>
                  <h3 className="font-bold text-lg text-foreground">{doneResult.failed === 0 ? "All emails delivered!" : "Broadcast complete"}</h3>
                  <p className="text-muted-foreground text-sm mt-1">
                    {doneResult.sent} sent{doneResult.failed > 0 ? `, ${doneResult.failed} failed` : ""} out of {doneResult.total}
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-semibold text-foreground">Sending {current} of {total}…</span>
                    <span className="text-xs text-muted-foreground flex items-center gap-1">
                      <Clock size={11} /> {eta()}
                    </span>
                  </div>
                  <div className="w-full bg-muted rounded-full h-2.5 overflow-hidden">
                    <div
                      className="h-full bg-[#1a3d2b] rounded-full transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex gap-4 mt-2 text-xs text-muted-foreground">
                    <span className="text-green-600 font-medium">✓ {sentCount} sent</span>
                    {failedCount > 0 && <span className="text-red-500 font-medium">✕ {failedCount} failed</span>}
                  </div>
                </>
              )}
            </div>

            {/* Live log */}
            <div ref={logRef} className="flex-1 overflow-y-auto mx-6 mb-5 border border-border rounded-xl bg-muted/30 text-xs font-mono">
              {events.length === 0 && phase === "sending" && (
                <div className="p-4 text-muted-foreground flex items-center gap-2">
                  <Loader2 size={12} className="animate-spin" /> Connecting…
                </div>
              )}
              {events.filter(e => e.type === "sent" || e.type === "error").map((ev, i) => (
                ev.type === "sent" ? (
                  <div key={i} className="px-4 py-1.5 border-b border-border/40 last:border-0 flex items-center gap-2 text-green-700">
                    <CheckCircle2 size={11} className="flex-shrink-0" />
                    <span className="font-medium truncate">{(ev as any).name}</span>
                    <span className="text-green-600/60 truncate">&lt;{(ev as any).email}&gt;</span>
                    <span className="ml-auto text-green-600/50 flex-shrink-0">{(ev as any).current}/{total}</span>
                  </div>
                ) : (
                  <div key={i} className="px-4 py-1.5 border-b border-border/40 last:border-0 flex items-center gap-2 text-red-600">
                    <X size={11} className="flex-shrink-0" />
                    <span className="font-medium truncate">{(ev as any).name}</span>
                    <span className="text-red-400 truncate text-[10px]">{(ev as any).message}</span>
                    <span className="ml-auto text-red-400/50 flex-shrink-0">{(ev as any).current}/{total}</span>
                  </div>
                )
              ))}
            </div>

            {phase === "done" && (
              <div className="px-6 pb-5 flex-shrink-0">
                <button onClick={onClose} className="w-full py-2.5 bg-[#D95B2F] text-white text-sm font-bold rounded-xl cursor-pointer">
                  Done
                </button>
              </div>
            )}
          </div>
        )}

        {/* ── Compose Phase ── */}
        {phase === "compose" && (
          <>
            {/* Tabs */}
            <div className="flex border-b border-border flex-shrink-0">
              {(["compose", "preview"] as const).map((t) => (
                <button key={t} onClick={() => handleTabChange(t)}
                  className={cn("flex items-center gap-1.5 px-5 py-3 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer",
                    tab === t ? "border-[#1a3d2b] text-[#1a3d2b]" : "border-transparent text-muted-foreground hover:text-foreground")}>
                  {t === "compose" ? <Pencil size={13} /> : <Eye size={13} />}
                  {t === "compose" ? "Compose" : "Preview"}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto">
              {/* Subject + delay */}
              <div className="px-6 pt-4 pb-3 space-y-3 flex-shrink-0">
                <div className="flex gap-3">
                  <div className="flex-1">
                    <label className="block text-xs font-semibold tracking-wider text-muted-foreground mb-1.5">Subject</label>
                    <input
                      type="text"
                      value={form.subject}
                      onChange={(e) => {
                        setForm((prev) => ({ ...prev, subject: e.target.value }));
                        if (error) setError("");
                      }}
                      placeholder="e.g., New appointment slots open for April!"
                      className="w-full px-3.5 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold tracking-wider text-muted-foreground mb-1.5">Delay</label>
                    <select
                      value={form.delayMs}
                      onChange={(e) => setForm((prev) => ({ ...prev, delayMs: Number(e.target.value) }))}
                      className="px-3 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 bg-white cursor-pointer"
                    >
                      <option value={1000}>1s — fast</option>
                      <option value={2000}>2s — safe</option>
                      <option value={3000}>3s — careful</option>
                      <option value={5000}>5s — very safe</option>
                    </select>
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                  <Clock size={10} /> Sending {count} emails with {form.delayMs / 1000}s gaps will take ~{Math.ceil((count * form.delayMs) / 1000 / 60)} min.
                  &nbsp;·&nbsp;Sequential sending avoids spam filters.
                </p>
              </div>

              {/* Compose Panel (kept alive in DOM across tab switches) */}
              <div className={cn("px-6 pb-4", tab !== "compose" && "hidden")}>
                {/* Toolbar */}
                <div className="flex items-center gap-0.5 flex-wrap border border-border rounded-t-xl px-2 py-1.5 bg-muted/30">
                  <ToolBtn title="Bold (Ctrl+B)" onClick={() => exec("bold")}><Bold size={13} /></ToolBtn>
                  <ToolBtn title="Italic (Ctrl+I)" onClick={() => exec("italic")}><Italic size={13} /></ToolBtn>
                  <ToolBtn title="Underline (Ctrl+U)" onClick={() => exec("underline")}><Underline size={13} /></ToolBtn>
                  <div className="w-px h-4 bg-border mx-1" />
                  <ToolBtn title="Heading 2" onClick={() => exec("formatBlock", "h2")}><Heading2 size={13} /></ToolBtn>
                  <ToolBtn title="Heading 3" onClick={() => exec("formatBlock", "h3")}><Heading3 size={13} /></ToolBtn>
                  <ToolBtn title="Normal paragraph" onClick={() => exec("formatBlock", "p")} >
                    <span className="text-[11px] font-medium leading-none px-0.5">¶</span>
                  </ToolBtn>
                  <div className="w-px h-4 bg-border mx-1" />
                  <ToolBtn title="Bullet list" onClick={() => exec("insertUnorderedList")}><List size={13} /></ToolBtn>
                  <ToolBtn title="Numbered list" onClick={() => exec("insertOrderedList")}><ListOrdered size={13} /></ToolBtn>
                  <div className="w-px h-4 bg-border mx-1" />
                  <ToolBtn title="Blockquote" onClick={() => exec("formatBlock", "blockquote")}><Quote size={13} /></ToolBtn>
                  <ToolBtn title="Horizontal divider" onClick={() => exec("insertHorizontalRule")}><Minus size={13} /></ToolBtn>
                  <div className="w-px h-4 bg-border mx-1" />
                  <ToolBtn title="Insert link" onClick={() => {
                    const url = prompt("Enter URL:");
                    if (url) exec("createLink", url);
                  }}><Link2 size={13} /></ToolBtn>
                  <ToolBtn title="Clear formatting" onClick={() => exec("removeFormat")}><Eraser size={13} /></ToolBtn>
                </div>

                {/* Editor */}
                <div
                  ref={editorRef}
                  contentEditable
                  suppressContentEditableWarning
                  onInput={handleEditorInput}
                  className="min-h-[220px] border border-border border-t-0 rounded-b-xl px-4 py-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-[#1a3d2b]/20 focus:border-[#1a3d2b] leading-relaxed"
                  style={{ wordBreak: "break-word" }}
                  data-placeholder="Write your message here…"
                  onFocus={(e) => {
                    const el = e.currentTarget;
                    if (!el.innerHTML || el.innerHTML === "<br>") {
                      el.innerHTML = "";
                    }
                  }}
                />
                <style>{`
                  [contenteditable]:empty:before {
                    content: attr(data-placeholder);
                    color: #9ca3af;
                    pointer-events: none;
                  }
                  [contenteditable] h2 { color: #1a3d2b; font-size: 1.15rem; font-weight: 700; margin: 0.6rem 0 0.4rem; }
                  [contenteditable] h3 { color: #2d6a4f; font-size: 1rem; font-weight: 600; margin: 0.5rem 0 0.3rem; }
                  [contenteditable] blockquote { border-left: 4px solid #2d6a4f; padding: 8px 14px; background: #f0f7f4; border-radius: 0 6px 6px 0; margin: 0.5rem 0; font-style: italic; }
                  [contenteditable] ul {
                    list-style-type: disc !important;
                    padding-left: 1.75rem !important;
                    margin: 0.5rem 0 !important;
                  }
                  [contenteditable] ul li {
                    display: list-item !important;
                    list-style-type: disc !important;
                  }
                  [contenteditable] ol {
                    list-style-type: decimal !important;
                    padding-left: 1.75rem !important;
                    margin: 0.5rem 0 !important;
                  }
                  [contenteditable] ol li {
                    display: list-item !important;
                    list-style-type: decimal !important;
                  }
                  [contenteditable] hr { border: none; border-top: 1px solid #e5e7eb; margin: 0.8rem 0; }
                  [contenteditable] a { color: #2d6a4f; text-decoration: underline; }
                `}</style>
              </div>

              {/* Preview Panel */}
              <div className={cn("px-6 pb-4", tab !== "preview" && "hidden")}>
                <p className="text-xs text-muted-foreground mb-3 flex items-center gap-1.5">
                  <Eye size={11} /> Preview of how the email will look in inboxes
                </p>
                <EmailPreview subject={form.subject} bodyHtml={form.body} />
              </div>
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-border flex items-center justify-end gap-3 flex-shrink-0 bg-white">
              {error && (
                <div className="flex items-center gap-2 text-red-600 text-sm flex-1">
                  <AlertCircle size={14} /> {error}
                </div>
              )}
        
              <button type="button" onClick={onClose}
                className="px-4 py-2.5 border border-border rounded-xl text-sm text-muted-foreground hover:bg-muted transition-colors cursor-pointer">
                Cancel
              </button>
              <button type="button" onClick={send}
                disabled={!form.subject.trim()}
                className="flex items-center gap-2 px-5 py-2.5 bg-[#D95B2F] text-white text-sm font-bold rounded-xl hover:bg-[#C84F27]/80 disabled:opacity-50 transition-colors cursor-pointer">
                Send
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────
export default function AdminSubscribers() {
  const PAGE_SIZE = 10;
  const [subs, setSubs] = useState<Sub[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ imported: number; skipped: number; errors: string[] } | null>(null);
  const [importError, setImportError] = useState("");
  const [showCompose, setShowCompose] = useState(false);
  const [newSubFlash, setNewSubFlash] = useState<number | null>(null);
  const [confirmDeleteSub, setConfirmDeleteSub] = useState<Sub | null>(null);
  const [deletingSubId, setDeletingSubId] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { permission, requestPermission, notify, toasts, dismissToast } = useAdminNotifications();

  async function fetchSubs() {
    setLoading(true);
    try {
      const data = await apiFetch("/subscribers");
      setSubs(Array.isArray(data) ? data : []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { fetchSubs(); }, []);

  useEffect(() => {
    let es: EventSource;
    let pollTimer: ReturnType<typeof setTimeout>;
    function connect() {
      es = new EventSource(`${API}/subscribers/notifications`, { withCredentials: true });
      es.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "new_subscriber" && msg.subscriber) {
            const sub: Sub = msg.subscriber;
            setSubs((prev) => prev.some((s) => s.id === sub.id) ? prev : [sub, ...prev]);
            setNewSubFlash(sub.id);
            setTimeout(() => setNewSubFlash(null), 4000);
            notify("🌿 New Subscriber!", `${sub.name}${sub.country ? ` · ${sub.country}` : ""} just subscribed.`);
          }
        } catch {}
      };
      es.onerror = () => {
        es.close();
        pollTimer = setTimeout(() => { fetchSubs(); connect(); }, 30000);
      };
    }
    connect();
    return () => { es?.close(); clearTimeout(pollTimer); };
  }, []); // eslint-disable-line

  async function deleteSub(id: number) {
    setDeletingSubId(id);
    try {
      await apiFetch(`/subscribers/${id}`, { method: "DELETE" });
      setSubs((prev) => prev.filter((s) => s.id !== id));
      notify("Removed", "Subscriber has been removed.");
      setConfirmDeleteSub(null);
    } catch {
      notify("Error", "Failed to remove subscriber.");
    } finally {
      setDeletingSubId(null);
    }
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setImporting(true); setImportResult(null); setImportError("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`${API}/subscribers/import`, { method: "POST", credentials: "include", body: fd });
      const data = await res.json();
      if (!res.ok) setImportError(data.message || "Import failed.");
      else { setImportResult(data); await fetchSubs(); }
    } catch { setImportError("Upload failed. Please try again."); }
    finally { setImporting(false); }
  }

  function downloadCSV() {
    const header = "Name,Phone,Email,Country,Subscribed At";
    const rows = subs.map((s) =>
      [s.name, s.phone, s.email, s.country ?? "", new Date(s.subscribedAt).toLocaleString("en-IN")].map((v) => `"${v}"`).join(",")
    );
    const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `susruta-subscribers-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AdminLayout>
      {showCompose && <ComposeModal count={subs.length} onClose={() => setShowCompose(false)} />}

      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-sans font-bold text-foreground">Subscribers</h1>
          <p className="text-muted-foreground text-sm mt-1">
            {subs.length} {subs.length === 1 ? "person" : "people"} subscribed for launch updates
          </p>
        </div>
        
        <div className="flex items-center gap-2 flex-wrap">
          {permission !== "granted" ? (
            <button
              onClick={requestPermission}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 text-amber-700 text-xs font-medium hover:bg-amber-100 cursor-pointer"
            >
              <Bell size={13} /> Enable Notifications
            </button>
          ) : (
            <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-green-50 text-green-700 text-xs font-medium border border-green-200">
              <Bell size={13} /> Notifications On
            </div>
          )}

          <button
            onClick={fetchSubs}
            disabled={loading}
            className="p-2 rounded-xl border border-border text-muted-foreground hover:bg-muted cursor-pointer disabled:opacity-50"
            title="Refresh"
          >
            <RefreshCw size={15} className={loading ? "animate-spin text-primary" : ""} />
          </button>

          {/* Import Excel - White */}
          <button
            onClick={() => fileRef.current?.click()}
            disabled={importing}
            className="flex items-center gap-2 px-4 py-2 rounded-xl border border-border bg-white text-xs font-semibold hover:bg-muted disabled:opacity-60 cursor-pointer"
          >
            {importing ? (
              <>
                <span className="w-3.5 h-3.5 border-2 border-gray-500 border-t-transparent rounded-full animate-spin" />
                Importing…
              </>
            ) : (
              <>
                <Upload size={14} /> Import
              </>
            )}
          </button>

          {/* Export CSV - White */}
          {subs.length > 0 && (
            <button
              onClick={downloadCSV}
              className="flex items-center gap-2 px-4 py-2 rounded-xl border border-border bg-white text-xs font-semibold hover:bg-muted cursor-pointer"
            >
              <Download size={14} /> Export
            </button>
          )}

          {/* Send Newsletter - Orange */}
          {subs.length > 0 && (
            <button
              onClick={() => setShowCompose(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#D95B2F] text-white text-sm font-bold hover:bg-[#c94e27] cursor-pointer"
            >
              <Mail size={14} /> Send Newsletter
            </button>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={handleImport}
          />
        </div>

      </div>

      {importResult && (
        <div className={cn("rounded-2xl border p-4 mb-6 flex items-start gap-3", importResult.skipped > 0 ? "bg-amber-50 border-amber-200" : "bg-green-50 border-green-200")}>
          <CheckCircle2 size={18} className={importResult.skipped > 0 ? "text-amber-600 mt-0.5" : "text-green-600 mt-0.5"} />
          <div className="flex-1">
            <p className="font-semibold text-sm">Import complete — {importResult.imported} added{importResult.skipped > 0 ? `, ${importResult.skipped} skipped` : ""}</p>
            {importResult.errors.length > 0 && <ul className="mt-2 text-xs text-amber-800 space-y-0.5">{importResult.errors.map((e, i) => <li key={i}>• {e}</li>)}</ul>}
          </div>
          <button onClick={() => setImportResult(null)} className="text-muted-foreground text-xs">Dismiss</button>
        </div>
      )}
      {importError && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 mb-6 flex items-center gap-3 text-red-700 text-sm">
          <AlertCircle size={16} /> {importError}
          <button onClick={() => setImportError("")} className="ml-auto text-xs hover:underline">Dismiss</button>
        </div>
      )}

      <div className="bg-blue-50 border border-blue-200 rounded-2xl p-4 mb-6">
        <div className="flex items-start gap-3">
          <FileSpreadsheet size={18} className="text-blue-600 mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-blue-800 mb-1">Excel / CSV Import Format</p>
            <p className="text-xs text-blue-700">Columns: <strong>Name</strong>, <strong>Phone</strong>, <strong>Email</strong>, <strong>Country</strong> (optional). Duplicates skipped. Formats: .xlsx, .xls, .csv</p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <RefreshCw size={20} className="animate-spin mr-2" /> Loading…
        </div>
      ) : subs.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">
          <Users size={40} className="mx-auto mb-3 opacity-25" />
          <p className="font-medium">No subscribers yet</p>
          <p className="text-sm mt-1">People who subscribe via the popup on the home page will appear here.</p>
        </div>
      ) : (
        <div className={cn("bg-white rounded-2xl border border-border overflow-hidden shadow-sm flex flex-col", subs.length > PAGE_SIZE && "min-h-[580px]")}>
          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  {["#", "Name", "Phone", "Email", "Country", "Subscribed", "Status"].map((h) => (
                    <th key={h} className="text-left px-5 py-3.5 font-semibold text-muted-foreground text-xs tracking-wider">{h}</th>
                  ))}
                  <th className="px-5 py-3.5" />
                </tr>
              </thead>
              <tbody>
                {subs.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((s, i) => {
                  const rowNumber = (currentPage - 1) * PAGE_SIZE + i + 1;
                  return (
                    <tr key={s.id} className={cn("border-b border-border/60 last:border-0 transition-colors",
                      newSubFlash === s.id ? "bg-green-50 animate-pulse" :
                      s.unsubscribed ? "bg-muted/30 opacity-60" : "hover:bg-muted/20")}>
                      <td className="px-5 py-3.5 text-muted-foreground text-xs">{rowNumber}</td>
                      <td className="px-5 py-3.5 font-medium text-foreground">
                        {s.name}
                        {newSubFlash === s.id && <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-green-100 text-green-700 border border-green-200">NEW</span>}
                      </td>
                      <td className="px-5 py-3.5 text-muted-foreground">{s.phone}</td>
                      <td className="px-5 py-3.5 text-primary">{s.email}</td>
                      <td className="px-5 py-3.5 text-muted-foreground text-xs">{s.country || <span className="opacity-30">—</span>}</td>
                      <td className="px-5 py-3.5 text-muted-foreground text-xs whitespace-nowrap">
                        {new Date(s.subscribedAt).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td className="px-5 py-3.5">
                        {s.unsubscribed ? (
                          <span
                            title={s.unsubscribeReason ? `Reason: ${s.unsubscribeReason}` : "Unsubscribed"}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-50 text-red-600 border border-red-200 cursor-default"
                          >
                            Unsubscribed
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-green-50 text-green-700 border border-green-200">
                            Active
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSub(s)}
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                          title="Remove subscriber"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <AdminPagination
            currentPage={currentPage}
            totalItems={subs.length}
            pageSize={PAGE_SIZE}
            onPageChange={setCurrentPage}
            itemLabel="subscribers"
          />
        </div>
      )}

      <ConfirmDeleteDialog
        isOpen={!!confirmDeleteSub}
        title="Remove Subscriber?"
        description={
          confirmDeleteSub ? (
            <p>
              Are you sure you want to remove <strong className="text-gray-900">{confirmDeleteSub.name}</strong> ({confirmDeleteSub.email}) from the subscribers list?
            </p>
          ) : null
        }
        warningText="They will no longer receive hospital newsletter broadcasts."
        confirmLabel="Remove"
        isLoading={deletingSubId !== null}
        onConfirm={() => {
          if (confirmDeleteSub) deleteSub(confirmDeleteSub.id);
        }}
        onClose={() => {
          if (!deletingSubId) setConfirmDeleteSub(null);
        }}
      />

      <AdminToastContainer toasts={toasts} onDismiss={dismissToast} />
    </AdminLayout>
  );
}
