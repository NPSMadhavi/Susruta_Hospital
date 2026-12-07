/**
 * /queue-display — Public TV / waiting-room display.
 *
 * Shows up to 3 live In Queue patients from the actual database.
 * Displays Patient ID and Status only — no names, tokens, or personal details.
 * Automatically synchronises via SSE with a 15 s polling fallback.
 * reCAPTCHA badge is suppressed on this page.
 */

import React, { useState, useEffect, useCallback, useRef } from "react";
import { Loader2, Maximize2, Minimize2 } from "lucide-react";
import logoImg from "@assets/logo_1773840200056.png";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const MAX_QUEUE = 3;

type QueueEntry = {
  patientCode: string;
  status: string;
};

type QueueSnapshot = {
  queue: QueueEntry[];
  capacity: number;
  count: number;
};

// ── Status badge — soft mint pill with sage dot ─────────────────────────────
function StatusBadge() {
  return (
    <span
      className="inline-flex items-center font-semibold"
      style={{
        background: "#E3F3EA",
        border: "1px solid #CCE6D7",
        color: "#226847",
        borderRadius: "9999px",
        padding: "0.55rem 1.45rem",
        gap: "0.6rem",
        fontSize: "clamp(0.95rem, 1.5vw, 1.2rem)",
        letterSpacing: "0.01em",
      }}
    >
      <span
        style={{
          width: "0.65rem",
          height: "0.65rem",
          borderRadius: "50%",
          background: "#92C3AA",
          flexShrink: 0,
        }}
      />
      In Queue
    </span>
  );
}

// ── Patient ID chip — compact warm peach rounded rectangle ──────────────────
function PatientIdChip({ code }: { code: string }) {
  return (
    <span
      className="inline-flex items-center justify-center font-bold"
      style={{
        background: "#FCE9DA",
        color: "#C44D1E",
        borderRadius: "14px",
        padding: "0.65rem 1.85rem",
        minWidth: "clamp(8.5rem, 14vw, 11rem)",
        fontSize: "clamp(1.85rem, 3.6vw, 2.75rem)",
        lineHeight: 1.1,
        letterSpacing: "0.02em",
      }}
    >
      {code}
    </span>
  );
}

// ── Main component ──────────────────────────────────────────────────────────
export default function QueueDisplay() {
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const isFetchingRef = useRef(false);

  // Hide reCAPTCHA badge on this page
  useEffect(() => {
    const style = document.createElement("style");
    style.id = "queue-display-hide-recaptcha";
    style.textContent =
      ".grecaptcha-badge { display: none !important; visibility: hidden !important; }";
    document.head.appendChild(style);
    return () => {
      document.getElementById("queue-display-hide-recaptcha")?.remove();
    };
  }, []);

  // Track fullscreen state
  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen API may be restricted in some embeddings — ignore silently
    }
  };

  // Fetch current queue snapshot from the backend
  const fetchQueue = useCallback(async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    try {
      const res = await fetch(`${BASE}/api/appointments/queue-display`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Unable to load queue status.");
      const data: QueueSnapshot = await res.json();
      const entries = Array.isArray(data.queue)
        ? data.queue.filter((e) => e.status === "in_queue").slice(0, MAX_QUEUE)
        : [];
      setSnapshot({ queue: entries, capacity: MAX_QUEUE, count: entries.length });
      setError("");
    } catch (err: any) {
      setError(err?.message || "Connection issue. Retrying…");
    } finally {
      setLoading(false);
      isFetchingRef.current = false;
    }
  }, []);

  // Initial load
  useEffect(() => {
    fetchQueue();
  }, [fetchQueue]);

  // SSE subscription + polling fallback
  useEffect(() => {
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (es) es.close();
      es = new EventSource(`${BASE}/api/appointments/queue-display/stream`);
      es.addEventListener("queue_changed", () => fetchQueue());
      es.onerror = () => {
        es?.close();
        es = null;
        reconnectTimer = setTimeout(connect, 5_000);
      };
    };

    connect();
    const poll = setInterval(fetchQueue, 15_000);
    const onHide = () => { es?.close(); es = null; };
    window.addEventListener("pagehide", onHide);

    return () => {
      window.removeEventListener("pagehide", onHide);
      es?.close();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(poll);
    };
  }, [fetchQueue]);

  const queueEntries = (snapshot?.queue ?? []).slice(0, MAX_QUEUE);

  return (
    <div
      className="min-h-screen flex flex-col"
      style={{
        background: "#FAF7F2",
        fontFamily: "'DM Sans', 'Inter', 'Helvetica Neue', sans-serif",
      }}
    >
      {/* ── Header ───────────────────────────────────────────────── */}
      <header className="w-full px-6 sm:px-8">
        <div
          className="flex items-center justify-between py-4"
          style={{ borderBottom: "1px solid #EAE5DD" }}
        >
          
          
          {/* Logo + title */}
          <div className="flex flex-col items-start">
            {/* Logo and hospital name */}
            <div className="flex items-center gap-2.5">
              <img
                src={logoImg}
                alt="Susruta Hospital logo"
                style={{
                  height: "clamp(2.5rem, 3.5vw, 3.2rem)",
                  width: "auto",
                  objectFit: "contain",
                }}
              />
            </div>

            {/* Subtitle below hospital name */}
            <div
              style={{
                color: "#6E6A63",
                fontSize: "clamp(0.9rem, 1.3vw, 1.1rem)",
                fontWeight: 400,
                marginTop: "0.35rem",
                marginLeft: "3.4rem",
                letterSpacing: "0.01em",
              }}
            >
              Patient Consultation Queue
            </div>
          </div>


          {/* Fullscreen toggle */}
          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            className="inline-flex items-center gap-2 cursor-pointer transition-colors hover:bg-[#F5F2EC]"
            style={{
              padding: "0.45rem 1.05rem",
              border: "1px solid #E5E0D8",
              borderRadius: "9999px",
              background: "#FFFFFF",
              boxShadow: "0 1px 3px rgba(0, 0, 0, 0.04)",
              color: "#2D3138",
              fontSize: "clamp(0.75rem, 1vw, 0.88rem)",
              fontWeight: 500,
            }}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            <span>{isFullscreen ? "Exit Fullscreen" : "Fullscreen"}</span>
          </button>
        </div>
      </header>

      {/* ── Main content ─────────────────────────────────────────── */}
      <main
        className="flex-1 flex flex-col justify-center"
        style={{ padding: "clamp(1.5rem, 3.5vw, 3rem) clamp(1.5rem, 5vw, 4.5rem)" }}
      >
        <div
          className="w-full mx-auto"
          style={{ maxWidth: "960px" }}
        >
          {loading ? (
            <div
              className="flex flex-col items-center justify-center gap-4"
              style={{
                background: "#FFFFFF",
                borderRadius: "1.35rem",
                border: "1px solid #EFECE6",
                boxShadow: "0 10px 30px -5px rgba(0, 0, 0, 0.06), 0 2px 8px -2px rgba(0, 0, 0, 0.03)",
                padding: "5rem 2rem",
              }}
            >
              <Loader2
                size={36}
                className="animate-spin"
                style={{ color: "#C44D1E" }}
              />
              <p style={{ color: "#6E6A63", fontSize: "1rem", fontWeight: 500 }}>
                Loading queue…
              </p>
            </div>
          ) : (
            /* Queue card */
            <div
              style={{
                background: "#FFFFFF",
                borderRadius: "1.35rem",
                border: "1px solid #EFECE6",
                boxShadow: "0 10px 30px -5px rgba(0, 0, 0, 0.06), 0 2px 8px -2px rgba(0, 0, 0, 0.03)",
                overflow: "hidden",
              }}
            >
              {/* Column headers */}
              <div
                className="flex items-center justify-between"
                style={{
                  padding: "1rem 2.5rem",
                  borderBottom: "1px solid #EFECE6",
                  background: "#FAF9F7",
                }}
              >
                <span
                  style={{
                    fontSize: "clamp(0.7rem, 0.95vw, 0.82rem)",
                    fontWeight: 600,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    color: "#6B6760",
                  }}
                >
                  Patient ID
                </span>
                <span
                  style={{
                    fontSize: "clamp(0.7rem, 0.95vw, 0.82rem)",
                    fontWeight: 600,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    color: "#6B6760",
                  }}
                >
                  Status
                </span>
              </div>

              {/* Rows */}
              {queueEntries.length === 0 ? (
                <div
                  className="flex items-center justify-center"
                  style={{ padding: "5rem 2rem" }}
                >
                  <p
                    style={{
                      color: "#94A3B8",
                      fontSize: "clamp(1rem, 2vw, 1.4rem)",
                      fontWeight: 600,
                    }}
                  >
                    No Patients in Queue
                  </p>
                </div>
              ) : (
                queueEntries.map((entry, idx) => (
                  <div
                    key={`${entry.patientCode}-${idx}`}
                    className="flex items-center justify-between"
                    style={{
                      padding: "clamp(1.25rem, 2.2vw, 1.75rem) 2.5rem",
                      borderBottom:
                        idx < queueEntries.length - 1
                          ? "1px solid #EFECE6"
                          : "none",
                      background: "#FFFFFF",
                    }}
                  >
                    <PatientIdChip code={entry.patientCode} />
                    <StatusBadge />
                  </div>
                ))
              )}
            </div>
          )}

          {/* Error notice — shown below the card when stale data is still visible */}
          {error && !loading && (
            <p
              className="text-center mt-4"
              style={{ color: "#7A7670", fontSize: "0.8rem" }}
            >
              {error}
            </p>
          )}

          {/* Tagline */}
          {!loading && (
            <p
              className="text-center mt-7"
              style={{
                color: "#6B6760",
                fontSize: "clamp(0.85rem, 1.2vw, 1rem)",
              }}
            >
              Please wait until your{" "}
              <strong style={{ color: "#22201D", fontWeight: 700 }}>Patient ID</strong> is called.
            </p>
          )}
        </div>
      </main>

      {/* ── Footer ───────────────────────────────────────────────── */}
      <footer className="w-full px-6 sm:px-8">
        <div
          className="py-3.5"
          style={{ borderTop: "1px solid #EAE5DD" }}
        >
          <span style={{ color: "#7A7670", fontSize: "0.78rem", fontWeight: 400 }}>
            Susruta Hospital · Live Queue Display
          </span>
        </div>
      </footer>
    </div>
  );
}
