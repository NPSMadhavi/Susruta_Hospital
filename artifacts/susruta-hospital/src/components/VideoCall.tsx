import { patientError } from '@/lib/patient-feedback';
import { pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";

import React, { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { subscribeSse } from "@/lib/sse-manager";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoTrack,
  useParticipants,
  useLocalParticipant,
  useIsSpeaking,
  useTrackToggle,
  useDisconnectButton,
  useRoomContext,
} from "@livekit/components-react";
import { RoomEvent, Track, VideoPresets, type Participant, type RoomOptions } from "livekit-client";
import {
  Video, Loader2, AlertCircle, Copy, CheckCircle2, Link, Users,
  Paperclip, FileText, Upload, Mic, MicOff, VideoOff, PhoneOff,
  UserCheck, Clock, Eye, EyeOff, X, Minimize2, Maximize2, PictureInPicture2,
} from "lucide-react";
import { cn } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// Shared LiveKit room options: adaptive streaming + dynacast + 720p capture with 540p/216p simulcast
const VIDEO_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: true,
  dynacast: true,
  stopLocalTrackOnUnpublish: true,
  videoCaptureDefaults: {
    resolution: VideoPresets.h720.resolution,
    facingMode: "user",
  },
  publishDefaults: {
    simulcast: true,
    videoCodec: "vp8",
    videoEncoding: {
      ...VideoPresets.h720.encoding,
      maxBitrate: 1_700_000,
      maxFramerate: 30,
    },
    videoSimulcastLayers: [
      VideoPresets.h540,
      VideoPresets.h216,
    ],
    degradationPreference: "balanced",
    dtx: true,
    red: true,
  },
};

const MONITOR_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: true,
  dynacast: true,
};

if (typeof window !== "undefined") {
  window.addEventListener("unhandledrejection", (event) => {
    if (
      event?.reason?.message?.includes("engine not connected within timeout") ||
      event?.reason?.message?.includes("publishing rejected")
    ) {
      console.warn("[LiveKit] Suppressed engine timeout notice:", event.reason?.message);
      event.preventDefault();
    }
  });
}

// ── Types ──────────────────────────────────────────────────────
type CallCredentials = { token: string; serverUrl: string; roomName: string };
type Role = "patient" | "doctor" | "guest" | "admin";

// ── Token fetchers ─────────────────────────────────────────────
async function fetchPatientToken(apptId: number): Promise<CallCredentials> {
  const r = await fetch(`${BASE}/api/livekit/patient-token/${apptId}`, { credentials: "include" });
  if (!r.ok) { const err = await r.json().catch(() => ({})); throw new Error(err.message || "Could not get call token"); }
  return r.json();
}
async function fetchDoctorToken(apptId: number): Promise<CallCredentials> {
  const r = await fetch(`${BASE}/api/livekit/doctor-token/${apptId}`, { credentials: "include" });
  if (!r.ok) { const err = await r.json().catch(() => ({})); throw new Error(err.message || "Could not get call token"); }
  return r.json();
}
async function fetchGuestToken(apptId: number, name?: string, inviteToken?: string | null): Promise<CallCredentials> {
  const params = new URLSearchParams();
  if (name) params.set("name", name);
  if (inviteToken) params.set("token", inviteToken);
  const qs = params.toString() ? `?${params.toString()}` : "";
  const r = await fetch(`${BASE}/api/livekit/guest-token/${apptId}${qs}`);
  if (!r.ok) throw new Error("Call is not active");
  return r.json();
}
async function fetchDirectPatientToken(callId: number): Promise<CallCredentials> {
  const r = await fetch(`${BASE}/api/livekit/direct-patient-token/${callId}`, { credentials: "include" });
  if (!r.ok) { const err = await r.json().catch(() => ({})); throw new Error(err.message || "This direct call is no longer active"); }
  return r.json();
}
async function fetchDirectDoctorToken(callId: number): Promise<CallCredentials> {
  const r = await fetch(`${BASE}/api/livekit/direct-doctor-token/${callId}`, { credentials: "include" });
  if (!r.ok) { const err = await r.json().catch(() => ({})); throw new Error(err.message || "This direct call is no longer active"); }
  return r.json();
}

// ── Helpers ───────────────────────────────────────────────────
function getInitials(name?: string) {
  if (!name) return "?";
  return name.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase();
}

function fmtElapsed(secs: number) {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// Avatar colours per participant index
const AVATAR_COLOURS = [
  "bg-teal-700",
  "bg-purple-600",
  "bg-blue-600",
  "bg-orange-600",
  "bg-pink-600",
];

const AVATAR_HEX_COLOURS = [
  "#0f766e",
  "#9333ea",
  "#2563eb",
  "#ea580c",
  "#db2777",
];

// ── Single Participant Tile ────────────────────────────────────
function ParticipantTile({
  participant,
  colourIdx = 0,
  isLocal,
  isPip = false,
  fit = "contain",
  hideOverlay = false,
  isActiveSpeaker,
  showPipLabel = false,
}: {
  participant: Participant;
  colourIdx?: number;
  isLocal: boolean;
  isPip?: boolean;
  fit?: "contain" | "cover";
  hideOverlay?: boolean;
  isActiveSpeaker?: boolean;
  showPipLabel?: boolean;
}) {
  usePatientLanguage();
  const hookIsSpeaking = useIsSpeaking(participant);
  const isSpeaking = isActiveSpeaker ?? hookIsSpeaking;
  const camPub = participant.getTrackPublication(Track.Source.Camera);
  const micPub = participant.getTrackPublication(Track.Source.Microphone);
  const isCamOn = !!(camPub && !camPub.isMuted && camPub.track);
  const isMicOn = !!(micPub && !micPub.isMuted);
  const initials = getInitials(participant.name);
  const colour = AVATAR_COLOURS[colourIdx % AVATAR_COLOURS.length];

  // Build a stable TrackReference for VideoTrack so timer ticks don't recreate the ref
  const trackRef = React.useMemo(
    () => (camPub ? { participant, source: Track.Source.Camera, publication: camPub } : null),
    [participant, camPub],
  );

  return (
    <div
      className={cn(
        "relative isolate w-full h-full flex items-center justify-center select-none overflow-hidden transition-colors duration-300 rounded-none",
        isCamOn ? "bg-[#FAF9F6]" : isSpeaking ? "bg-emerald-50/40" : "bg-white"
      )}
    >
      {/* Video or Avatar Layer (z-0, isolated from overlay) */}
      {isCamOn && trackRef ? (
        <div className="relative z-0 w-full h-full flex items-center justify-center overflow-hidden">
          <VideoTrack
            trackRef={trackRef as any}
            disablePictureInPicture
            className={cn(
              "w-full h-full select-none",
              fit === "cover"
                ? "object-cover object-center"
                : "object-contain object-center"
            )}
            style={{ transform: isLocal ? "scaleX(-1)" : undefined }}
          />
        </div>
      ) : (
        <div className="relative z-0 flex flex-col items-center justify-center gap-3 p-4">
          <div
            className={cn(
              "rounded-full flex items-center justify-center shadow-lg shrink-0 transition-all duration-300",
              colour,
              isPip ? "w-11 h-11 text-sm font-bold" : "w-20 h-20 sm:w-24 sm:h-24 text-2xl sm:text-3xl font-extrabold",
              isSpeaking && "ring-4 ring-emerald-400/60 scale-[1.03]"
            )}
          >
            <span className="text-white tracking-tight">{initials}</span>
          </div>
          {!isPip && (
            <div className="text-center">
              <p className="text-[#1E293B] font-bold text-base sm:text-lg">{participant.name || pt("public.unknown")}</p>
              <p className="text-[#64748B] text-xs mt-0.5">{pt("public.camera_is_off")}</p>
            </div>
          )}
        </div>
      )}

      {/* Single Active Speaker Border Overlay (z-10: above z-0 video so video never overlaps it, below z-20 controls) */}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 z-10 border-2 transition-opacity duration-300",
          isSpeaking ? "border-emerald-500 opacity-100" : "border-transparent opacity-0"
        )}
      />

      {/* Name + mic pill (separate z-20 layer above video; hover/tap-only on small PiP) */}
      {!hideOverlay && (
        <div
          style={{ transform: "translateZ(0)" }}
          className={cn(
            "absolute z-20 inline-flex items-center gap-1.5 bg-black/65 backdrop-blur-sm rounded-full select-none border border-white/15 shadow-sm pointer-events-none max-w-[calc(100%-1rem)] transition-all duration-200",
            isPip
              ? cn(
                  "bottom-1.5 left-1.5 px-2 py-0.5 text-[10px]",
                  showPipLabel
                    ? "opacity-100 translate-y-0"
                    : "opacity-0 translate-y-1 group-hover/pip:opacity-100 group-hover/pip:translate-y-0 group-focus-within/pip:opacity-100 group-focus-within/pip:translate-y-0"
                )
              : "bottom-3 left-3 sm:bottom-4 sm:left-4 px-3 py-1 text-xs opacity-100"
          )}
        >
          {!isMicOn ? (
            <span className="flex items-center justify-center w-3.5 h-3.5 rounded-full bg-red-500/25 shrink-0">
              <MicOff size={isPip ? 9 : 10} className="text-red-300" />
            </span>
          ) : (
            <Mic
              size={isPip ? 10 : 12}
              className={cn(
                "shrink-0",
                isSpeaking ? "text-emerald-400" : "text-white/85"
              )}
            />
          )}

          <span className="text-white font-semibold truncate min-w-0">
            {participant.name || pt("public.unknown")}{isLocal ? pt("public.you") : ""}
          </span>

          {isSpeaking && (
            <span className="flex items-end gap-0.5 h-3 shrink-0">
              <span className="w-0.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
              <span className="w-0.5 h-2.5 bg-emerald-400 rounded-full animate-pulse" />
              <span className="w-0.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ── Participants Sidebar / Drawer ───────────────────────────────
function ParticipantsSidebar({ participants, localParticipant, onAskToUnmute }: {
  participants: Participant[];
  localParticipant: Participant;
  onAskToUnmute?: (participant: Participant) => void;
}) {
  usePatientLanguage();
  return (
    <div className="flex flex-col h-full bg-white overflow-hidden">
      <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-2">
        {participants.map((p, i) => {
          const isLocal = p.identity === localParticipant.identity;
          const camPub = p.getTrackPublication(Track.Source.Camera);
          const micPub = p.getTrackPublication(Track.Source.Microphone);
          const isCamOn = !!(camPub && !camPub.isMuted && camPub.track);
          const isMicOn = !!(micPub && !micPub.isMuted);
          const colour = AVATAR_COLOURS[i % AVATAR_COLOURS.length];
          return (
            <div key={p.identity} className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl border border-[#EFECE6] bg-[#FAF9F6]/50">
              <div className={cn(
                "w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-white text-xs font-bold shadow-xs",
                colour,
              )}>
                {getInitials(p.name)}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[#1E293B] text-xs font-bold truncate">
                  {p.name || pt("public.unknown")}{isLocal ? pt("public.you") : ""}
                </p>
                <p className="text-[#64748B] text-[11px]">
                  {isCamOn ? pt("public.camera_on") : pt("public.camera_off")}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {isMicOn
                  ? <Mic size={14} className="text-emerald-600" />
                  : <MicOff size={14} className="text-red-500" />}
                {isCamOn
                  ? <Video size={14} className="text-emerald-600" />
                  : <VideoOff size={14} className="text-red-500" />}
              </div>
              {onAskToUnmute && !isLocal && !isMicOn && (
                <button
                  onClick={() => onAskToUnmute(p)}
                  title={pt("public.ask_v0_to_unmute", {v0: p.name || "patient"})}
                  className="text-[9px] font-bold text-[#D95B2F] hover:text-white bg-[#FDF2EE] hover:bg-[#D95B2F] border border-[#F5D0C3] rounded-md px-1.5 py-1 whitespace-nowrap transition-colors"
                >{pt("public.ask_unmute")}</button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Control Bar Button (Compact Top-Bar Style) ─────────────────────────
function CtrlBtn({ icon, label, active, danger, accent, onClick, disabled, badge }: {
  icon: React.ReactNode; label: string;
  active?: boolean; danger?: boolean; accent?: boolean;
  onClick?: () => void; disabled?: boolean;
  badge?: number;
}) {
  usePatientLanguage();
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={patientText(label)}
      aria-label={patientText(label)}
      className={cn(
        "relative inline-flex flex-1 sm:flex-initial min-w-0 items-center justify-center gap-1.5 px-1.5 sm:px-3 py-2 sm:py-1.5 rounded-xl transition-all select-none disabled:opacity-40 sm:shrink-0 cursor-pointer border text-xs font-semibold",
        danger
          ? "bg-red-600 hover:bg-red-700 text-white border-red-600 shadow-xs"
          : accent
            ? "bg-[#FDF2EE] border-[#F5D0C3] text-[#D95B2F] hover:bg-[#FAE4DC]"
            : active
              ? "bg-white border-[#E5E2DC] text-[#334155] hover:bg-[#FAF9F6] shadow-xs"
              : "bg-white border-[#E5E2DC] text-[#334155] hover:bg-[#FAF9F6] shadow-xs",
      )}
    >
      <span className="flex items-center justify-center shrink-0">
        {icon}
      </span>
      <span className="hidden sm:inline truncate max-w-[90px]">{patientText(label)}</span>
      {badge !== undefined && badge > 0 && (
        <span className="ml-0.5 min-w-[18px] h-[18px] px-1 flex items-center justify-center text-[10px] font-bold rounded-full bg-emerald-600 text-white">
          {badge}
        </span>
      )}
    </button>
  );
}

// ── Main Custom Room UI ────────────────────────────────────────
function SusrutaVideoRoom({
  role,
  onLeave,
  title,
  apptId,
  directCallId,
  isMinimized,
  onMinimize,
  onMaximize,
}: {
  role: Role;
  onLeave?: () => void;
  title?: string;
  apptId?: number;
  directCallId?: number;
  isMinimized?: boolean;
  onMinimize?: () => void;
  onMaximize?: () => void;
}) {
  usePatientLanguage();
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const room = useRoomContext();
  const { buttonProps: leaveProps } = useDisconnectButton({});
  const { enabled: micOn, toggle: toggleMic } = useTrackToggle({ source: Track.Source.Microphone });
  const { enabled: camOn, toggle: toggleCam } = useTrackToggle({ source: Track.Source.Camera });

  const [showPeople, setShowPeople] = useState(false);
  const [isSwapped, setIsSwapped] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [unmuteRequest, setUnmuteRequest] = useState<string | null>(null);
  const [unmuteBusy, setUnmuteBusy] = useState(false);
  const [doctorHasLeft, setDoctorHasLeft] = useState(false);
  const [doctorLeftNotice, setDoctorLeftNotice] = useState<string | null>(null);
  const startRef = useRef(Date.now());
  const hadDoctorJoinedRef = useRef(false);
  const isLeavingRef = useRef(false);

  // Single active speaker tracking via LiveKit RoomEvent.ActiveSpeakersChanged (by participant identity)
  const [activeSpeakerId, setActiveSpeakerId] = useState<string | null>(null);
  const speakerClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const syncSpeakers = (speakers: Participant[]) => {
      const primaryId = speakers[0]?.identity ?? null;
      if (speakerClearTimerRef.current) {
        clearTimeout(speakerClearTimerRef.current);
        speakerClearTimerRef.current = null;
      }
      if (primaryId) {
        setActiveSpeakerId(primaryId);
      } else {
        // Brief grace period avoids border flickering during short syllable pauses
        speakerClearTimerRef.current = setTimeout(() => {
          setActiveSpeakerId(null);
          speakerClearTimerRef.current = null;
        }, 250);
      }
    };

    const handleParticipantDisconnected = (p: Participant) => {
      setActiveSpeakerId((prev) => (prev === p.identity ? null : prev));
    };

    const handleRoomDisconnected = () => {
      if (speakerClearTimerRef.current) {
        clearTimeout(speakerClearTimerRef.current);
        speakerClearTimerRef.current = null;
      }
      setActiveSpeakerId(null);
    };

    if (room.activeSpeakers?.length) {
      syncSpeakers(room.activeSpeakers);
    }

    room.on(RoomEvent.ActiveSpeakersChanged, syncSpeakers);
    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    room.on(RoomEvent.Disconnected, handleRoomDisconnected);

    return () => {
      if (speakerClearTimerRef.current) {
        clearTimeout(speakerClearTimerRef.current);
        speakerClearTimerRef.current = null;
      }
      room.off(RoomEvent.ActiveSpeakersChanged, syncSpeakers);
      room.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
      room.off(RoomEvent.Disconnected, handleRoomDisconnected);
    };
  }, [room]);

  // Draggable PiP state & refs (preserved across minimize/restore since SusrutaVideoRoom stays mounted)
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mainVideoWrapRef = useRef<HTMLDivElement | null>(null);
  const pipRef = useRef<HTMLDivElement | null>(null);
  const pipProxyVideoRef = useRef<HTMLVideoElement | null>(null);
  const pipCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipStreamRef = useRef<MediaStream | null>(null);
  const pipDrawTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activePipVideoRef = useRef<HTMLVideoElement | null>(null);
  const [pipPos, setPipPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingPip, setIsDraggingPip] = useState(false);
  const [isBrowserPipActive, setIsBrowserPipActive] = useState(false);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressSwapClickRef = useRef(false);

  // Keep latest main participant info in a ref so the PiP canvas draw loop always reflects camera ON/OFF & swaps
  const pipSourceMetaRef = useRef<{ name: string; initials: string; colourHex: string; isLocal: boolean }>({
    name: "Participant",
    initials: "?",
    colourHex: AVATAR_HEX_COLOURS[0],
    isLocal: false,
  });

  const cleanupBrowserPip = useCallback(() => {
    if (pipDrawTimerRef.current) {
      clearInterval(pipDrawTimerRef.current);
      pipDrawTimerRef.current = null;
    }
    if (pipStreamRef.current) {
      pipStreamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
      pipStreamRef.current = null;
    }
    if (pipProxyVideoRef.current) {
      pipProxyVideoRef.current.srcObject = null;
    }
    pipCanvasRef.current = null;
    activePipVideoRef.current = null;
    setIsBrowserPipActive(false);
  }, []);

  const drawPipCanvasFrame = useCallback(() => {
    const canvas = pipCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const { name, initials, colourHex, isLocal } = pipSourceMetaRef.current;
    const liveVideo = mainVideoWrapRef.current?.querySelector("video") as HTMLVideoElement | null;

    ctx.fillStyle = "#FAF9F6";
    ctx.fillRect(0, 0, W, H);

    if (liveVideo && liveVideo.readyState >= 2 && liveVideo.videoWidth > 0 && liveVideo.videoHeight > 0) {
      const vw = liveVideo.videoWidth;
      const vh = liveVideo.videoHeight;
      const scale = Math.min(W / vw, H / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      const dx = (W - dw) / 2;
      const dy = (H - dh) / 2;

      ctx.save();
      if (isLocal) {
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(liveVideo, dx, dy, dw, dh);
      ctx.restore();
    } else {
      // Camera OFF fallback: render avatar circle, initials, and participant name
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, W, H);

      const cx = W / 2;
      const cy = H / 2 - 22;
      const radius = 52;

      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = colourHex;
      ctx.fill();

      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 34px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(initials, cx, cy + 2);

      ctx.fillStyle = "#1E293B";
      ctx.font = "bold 20px sans-serif";
      ctx.fillText(name, cx, cy + radius + 28, W - 48);

      ctx.fillStyle = "#64748B";
      ctx.font = "14px sans-serif";
      ctx.fillText("Camera is off", cx, cy + radius + 52);
    }
  }, []);

  useEffect(() => {
    return () => {
      const el = activePipVideoRef.current;
      if (el && typeof document !== "undefined" && document.pictureInPictureElement === el) {
        document.exitPictureInPicture().catch(() => {});
      }
      cleanupBrowserPip();
    };
  }, [cleanupBrowserPip]);

  const handleToggleBrowserPip = useCallback(async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (typeof document === "undefined") return;

    const proxyVideo = pipProxyVideoRef.current;
    if (
      proxyVideo &&
      document.pictureInPictureEnabled &&
      typeof proxyVideo.requestPictureInPicture === "function" &&
      typeof HTMLCanvasElement !== "undefined" &&
      typeof HTMLCanvasElement.prototype.captureStream === "function"
    ) {
      try {
        if (document.pictureInPictureElement === proxyVideo) {
          await document.exitPictureInPicture();
          return;
        }

        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 360;
        pipCanvasRef.current = canvas;

        drawPipCanvasFrame();
        const stream = canvas.captureStream(15);
        pipStreamRef.current = stream;
        proxyVideo.srcObject = stream;
        proxyVideo.muted = true;
        await proxyVideo.play();

        if (pipDrawTimerRef.current) clearInterval(pipDrawTimerRef.current);
        pipDrawTimerRef.current = setInterval(drawPipCanvasFrame, 66);

        const onEnter = () => {
          setIsBrowserPipActive(true);
        };
        const onLeave = () => {
          proxyVideo.removeEventListener("enterpictureinpicture", onEnter);
          proxyVideo.removeEventListener("leavepictureinpicture", onLeave);
          cleanupBrowserPip();
        };

        proxyVideo.addEventListener("enterpictureinpicture", onEnter);
        proxyVideo.addEventListener("leavepictureinpicture", onLeave);
        activePipVideoRef.current = proxyVideo;
        await proxyVideo.requestPictureInPicture();
      } catch (err) {
        cleanupBrowserPip();
        console.warn("[LiveKit] Picture-in-Picture unavailable:", err);
      }
      return;
    }

    // Fallback for browsers without canvas.captureStream (e.g., Safari webkitPresentationMode on live video)
    const liveVideo = mainVideoWrapRef.current?.querySelector("video") as
      | (HTMLVideoElement & {
          webkitSupportsPresentationMode?: (mode: string) => boolean;
          webkitSetPresentationMode?: (mode: string) => void;
          webkitPresentationMode?: string;
        })
      | null;

    if (!liveVideo) return;

    if (document.pictureInPictureEnabled && typeof liveVideo.requestPictureInPicture === "function") {
      try {
        if (document.pictureInPictureElement === liveVideo) {
          await document.exitPictureInPicture();
          return;
        }
        const onEnter = () => setIsBrowserPipActive(true);
        const onLeave = () => {
          setIsBrowserPipActive(false);
          liveVideo.disablePictureInPicture = true;
          liveVideo.removeEventListener("enterpictureinpicture", onEnter);
          liveVideo.removeEventListener("leavepictureinpicture", onLeave);
          if (activePipVideoRef.current === liveVideo) activePipVideoRef.current = null;
        };
        liveVideo.addEventListener("enterpictureinpicture", onEnter);
        liveVideo.addEventListener("leavepictureinpicture", onLeave);
        liveVideo.disablePictureInPicture = false;
        activePipVideoRef.current = liveVideo;
        await liveVideo.requestPictureInPicture();
      } catch (err) {
        liveVideo.disablePictureInPicture = true;
        setIsBrowserPipActive(false);
        console.warn("[LiveKit] Picture-in-Picture unavailable:", err);
      }
      return;
    }

    if (
      typeof liveVideo.webkitSupportsPresentationMode === "function" &&
      liveVideo.webkitSupportsPresentationMode("picture-in-picture") &&
      typeof liveVideo.webkitSetPresentationMode === "function"
    ) {
      try {
        const nextMode =
          liveVideo.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture";
        liveVideo.webkitSetPresentationMode(nextMode);
        setIsBrowserPipActive(nextMode === "picture-in-picture");
      } catch (err) {
        console.warn("[LiveKit] Safari Picture-in-Picture unavailable:", err);
      }
    }
  }, [cleanupBrowserPip, drawPipCanvasFrame]);

  const clampPipPosition = useCallback((x: number, y: number) => {
    const stage = stageRef.current;
    const pip = pipRef.current;
    if (!stage || !pip) return { x, y };
    const edgePad = stage.clientWidth < 640 ? 8 : 12;
    const maxX = Math.max(edgePad, stage.clientWidth - pip.offsetWidth - edgePad);
    const maxY = Math.max(edgePad, stage.clientHeight - pip.offsetHeight - edgePad);
    return {
      x: Math.min(Math.max(edgePad, x), maxX),
      y: Math.min(Math.max(edgePad, y), maxY),
    };
  }, []);

  // Re-clamp PiP position on stage resize or device orientation change
  const isTwoParticipantStage = !isMinimized && participants.length === 2;
  useEffect(() => {
    if (!isTwoParticipantStage) return;
    const stage = stageRef.current;
    if (!stage) return;

    const handleReclamp = () => {
      setPipPos((prev) => (prev ? clampPipPosition(prev.x, prev.y) : prev));
    };

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleReclamp) : null;
    ro?.observe(stage);
    window.addEventListener("resize", handleReclamp);
    window.addEventListener("orientationchange", handleReclamp);

    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", handleReclamp);
      window.removeEventListener("orientationchange", handleReclamp);
    };
  }, [isTwoParticipantStage, clampPipPosition]);

  const handlePipPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const pip = pipRef.current;
    const stage = stageRef.current;
    if (!pip || !stage) return;

    const originX = pipPos ? pipPos.x : pip.offsetLeft;
    const originY = pipPos ? pipPos.y : pip.offsetTop;

    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX,
      originY,
      moved: false,
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  }, [pipPos]);

  const handlePipPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 6) {
      drag.moved = true;
      setIsDraggingPip(true);
    }
    if (drag.moved) {
      e.preventDefault();
      setPipPos(clampPipPosition(drag.originX + dx, drag.originY + dy));
    }
  }, [clampPipPosition]);

  const handlePipPointerUpOrCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (drag.moved) {
      suppressSwapClickRef.current = true;
    }
    dragStateRef.current = null;
    setIsDraggingPip(false);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  }, []);

  const handlePipClick = useCallback(() => {
    if (suppressSwapClickRef.current) {
      suppressSwapClickRef.current = false;
      return;
    }
    setIsSwapped((v) => !v);
  }, []);

  // Hide floating reCAPTCHA badge while full-screen video call is active
  useEffect(() => {
    if (isMinimized) {
      document.documentElement.removeAttribute("data-video-call-active");
      return;
    }
    document.documentElement.setAttribute("data-video-call-active", "true");
    return () => {
      document.documentElement.removeAttribute("data-video-call-active");
    };
  }, [isMinimized]);

  // Timer
  useEffect(() => {
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - startRef.current) / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const canUseMicrophone = true;
  const canUseCamera = true;
  const allParticipants = participants;

  // Remote participants
  const remoteParticipants = allParticipants.filter(p => p.identity !== localParticipant.identity);
  const isDoctorPresent = allParticipants.some(
    p => p.identity === "doctor" || p.name?.toLowerCase().includes("murali")
  );

  useEffect(() => {
    if (isDoctorPresent) {
      hadDoctorJoinedRef.current = true;
    }
  }, [isDoctorPresent]);

  const endCallAsDoctorLeft = useCallback((noticeText?: string) => {
    if (isLeavingRef.current) return;
    isLeavingRef.current = true;
    setDoctorHasLeft(true);
    setDoctorLeftNotice(noticeText || "Dr. P. Murali Krishna has ended the consultation.");
    setTimeout(() => {
      try { room.disconnect(); } catch {}
      onLeave?.();
    }, 700);
  }, [room, onLeave]);

  // Handle in-call WebRTC events for doctor disconnect
  useEffect(() => {
    if (role !== "patient" && role !== "guest") return;

    function handleParticipantDisconnected(p: Participant) {
      if (p.identity === "doctor" || (hadDoctorJoinedRef.current && !allParticipants.some(x => x.identity === "doctor"))) {
        endCallAsDoctorLeft("Dr. P. Murali Krishna has left the consultation.");
      }
    }

    function handleRoomDisconnected() {
      if (hadDoctorJoinedRef.current) {
        endCallAsDoctorLeft("Consultation session ended.");
      }
    }

    function handleData(payload: Uint8Array, participant?: Participant) {
      try {
        const message = JSON.parse(new TextDecoder().decode(payload));
        if (message?.type === "call-ended" || message?.type === "consultation-ended" || message?.type === "doctor-left") {
          endCallAsDoctorLeft("Dr. P. Murali Krishna has ended the consultation.");
          return;
        }
        if (message?.type === "request-unmute" &&
            (!message.target || message.target === localParticipant.identity)) {
          setUnmuteRequest(participant?.name || "The care team");
        }
      } catch {}
    }

    room.on(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
    room.on(RoomEvent.Disconnected, handleRoomDisconnected);
    room.on(RoomEvent.DataReceived, handleData as any);

    return () => {
      room.off(RoomEvent.ParticipantDisconnected, handleParticipantDisconnected);
      room.off(RoomEvent.Disconnected, handleRoomDisconnected);
      room.off(RoomEvent.DataReceived, handleData as any);
    };
  }, [room, role, localParticipant.identity, allParticipants, endCallAsDoctorLeft]);

  // Reactive participant presence check
  useEffect(() => {
    if (role === "patient" || role === "guest") {
      if (hadDoctorJoinedRef.current && !isDoctorPresent) {
        endCallAsDoctorLeft("Dr. P. Murali Krishna has left the consultation.");
      }
    }
  }, [role, isDoctorPresent, endCallAsDoctorLeft]);

  async function askToUnmute(participant: Participant) {
    try {
      await localParticipant.publishData(
        new TextEncoder().encode(JSON.stringify({
          type: "request-unmute",
          target: participant.identity,
        })),
        { reliable: true, destinationIdentities: [participant.identity], topic: "susruta-call-control" },
      );
    } catch {}
  }

  async function acceptUnmuteRequest() {
    setUnmuteBusy(true);
    try {
      await localParticipant.setMicrophoneEnabled(true);
      setUnmuteRequest(null);
    } catch {
      setUnmuteRequest("Microphone access was blocked. Please allow it in your browser settings.");
    } finally {
      setUnmuteBusy(false);
    }
  }

  async function handleLeave() {
    if (isLeavingRef.current) return;
    isLeavingRef.current = true;
    if (role === "doctor") {
      try {
        await localParticipant.publishData(
          new TextEncoder().encode(JSON.stringify({ type: "consultation-ended", by: "doctor" })),
          { reliable: true }
        );
      } catch {}
    }
    try { room.disconnect(); } catch {}
    (leaveProps as any).onClick?.();
    onLeave?.();
  }

  // 1-on-1 layout vs multi-participant layout
  const primaryRemote = remoteParticipants[0];
  const isOneOnOne = remoteParticipants.length === 1;
  const isSolo = remoteParticipants.length === 0;

  const miniWindowRef = useRef<HTMLDivElement | null>(null);
  const [miniControlsVisible, setMiniControlsVisible] = useState(false);

  // Reset minimized controls visibility when expanding back to full view
  useEffect(() => {
    if (!isMinimized) {
      setMiniControlsVisible(false);
      return;
    }
    if (!miniControlsVisible) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (miniWindowRef.current && !miniWindowRef.current.contains(e.target as Node)) {
        setMiniControlsVisible(false);
      }
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown);
  }, [isMinimized, miniControlsVisible]);

  // ── Floating Zoom-Style Mini Window ──────────────────────────────
  if (isMinimized) {
    const activeRemote = remoteParticipants.find(p => p.identity !== localParticipant.identity) || remoteParticipants[0];
    const displayParticipant = activeRemote || localParticipant;

    return (
      <div
        ref={miniWindowRef}
        onMouseEnter={() => setMiniControlsVisible(true)}
        onMouseLeave={() => setMiniControlsVisible(false)}
        onClick={() => setMiniControlsVisible((v) => !v)}
        className="relative w-full h-full bg-[#FAF9F6] text-white select-none overflow-hidden"
      >
        {/* Invisible audio renderer keeps audio stream playing */}
        <RoomAudioRenderer />

        {/* Video feed */}
        <div className="w-full h-full pointer-events-none">
          <ParticipantTile
            participant={displayParticipant}
            colourIdx={0}
            isLocal={!activeRemote}
            fit="contain"
            hideOverlay={true}
            isActiveSpeaker={activeSpeakerId === displayParticipant.identity}
          />
        </div>

        {/* Top bar: timer always visible; Expand button shown only on hover/tap */}
        <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between z-20 pointer-events-none">
          <div className="flex items-center gap-1.5 bg-black/75 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/15 text-[11px] font-mono shadow-md">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-emerald-400 font-bold tracking-wider">{fmtElapsed(elapsed)}</span>
          </div>

          <button
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onMaximize?.();
            }}
            className={cn(
              "p-1.5 rounded-lg bg-black/75 hover:bg-black/95 text-white/90 hover:text-white border border-white/15 transition-opacity duration-200 shadow-md cursor-pointer",
              miniControlsVisible ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
            )}
            title={pt("public.expand_to_full_video_call")}
            aria-label={pt("public.expand_to_full_video_call")}
          >
            <Maximize2 size={13} />
          </button>
        </div>

        {/* Bottom bar: participant name + controls hidden by default, shown on hover/tap */}
        <div
          className={cn(
            "absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 z-20 transition-opacity duration-200",
            miniControlsVisible ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
          )}
        >
          <div className="bg-black/75 backdrop-blur-md px-2.5 py-1 rounded-lg border border-white/15 text-[11px] font-bold text-white truncate max-w-[100px] sm:max-w-[120px] shadow-md">
            {activeRemote?.name || (role === "doctor" ? pt("public.patient") : pt("public.dr_murali"))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {canUseMicrophone && (
              <button
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMic();
                }}
                className={cn(
                  "p-1.5 rounded-lg transition-colors shadow-md cursor-pointer border",
                  micOn
                    ? "bg-white/95 hover:bg-[#FAF9F6] text-[#334155] border-[#E5E2DC]"
                    : "bg-[#F1F5F9]/95 hover:bg-[#E2E8F0] text-[#64748B] border-[#CBD5E1]"
                )}
                title={micOn ? pt("public.mute") : pt("public.unmute")}
                aria-label={micOn ? pt("public.mute") : pt("public.unmute")}
              >
                {micOn ? <Mic size={12} /> : <MicOff size={12} />}
              </button>
            )}

            {canUseCamera && (
              <button
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCam();
                }}
                className={cn(
                  "p-1.5 rounded-lg transition-colors shadow-md cursor-pointer border",
                  camOn
                    ? "bg-white/95 hover:bg-[#FAF9F6] text-[#334155] border-[#E5E2DC]"
                    : "bg-[#F1F5F9]/95 hover:bg-[#E2E8F0] text-[#64748B] border-[#CBD5E1]"
                )}
                title={camOn ? pt("public.stop_video") : pt("public.start_video")}
                aria-label={camOn ? pt("public.stop_video") : pt("public.start_video")}
              >
                {camOn ? <Video size={12} /> : <VideoOff size={12} />}
              </button>
            )}

            <button
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleLeave();
              }}
              className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] flex items-center gap-1 transition-colors shadow-md cursor-pointer"
              title={pt("public.leave_consultation")}
              aria-label={pt("public.leave_consultation")}
            >
              <PhoneOff size={11} />
              <span>{pt("public.leave")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const leaveButton = (
    <button
      onClick={handleLeave}
      className="px-2.5 sm:px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] sm:text-xs inline-flex items-center justify-center gap-1.5 transition-colors shadow-sm cursor-pointer shrink-0"
      title={pt("public.leave_consultation_2")}
      aria-label={pt("public.leave_call")}
    >
      <PhoneOff size={13} className="shrink-0" />
      <span>{pt("public.leave_call")}</span>
    </button>
  );

  return (
    <div className="relative flex flex-col w-full h-full bg-[#FAF9F6] text-[#1E293B] select-none overflow-hidden" style={{ minHeight: "100%" }}>
      {/* ── Audio renderer (invisible) */}
      <RoomAudioRenderer />
      {/* ── Hidden PiP proxy video (used only when browser PiP is active) */}
      <video
        ref={pipProxyVideoRef}
        muted
        playsInline
        aria-hidden="true"
        className="fixed w-px h-px opacity-0 pointer-events-none -z-10"
      />

      
      {/* ── Responsive Header & Controls (Top 3-Col on sm+; Top Bar + Bottom Controls on Mobile) ── */}
      <div className="contents sm:grid sm:shrink-0 sm:grid-cols-3 sm:items-center sm:w-full sm:gap-0 sm:px-5 sm:h-14 sm:bg-white sm:border-b sm:border-[#EFECE6] sm:z-30">

        {/* TOP BAR (Mobile order-1: icon + timer on left, count + Leave Call on right; Desktop col-1: icon + title + timer) */}
        <div className="order-1 sm:order-none shrink-0 min-w-0 w-full flex items-center justify-between sm:justify-start gap-2 px-3 sm:px-0 h-12 sm:h-auto bg-white sm:bg-transparent border-b border-[#EFECE6] sm:border-b-0 z-30">
          <div className="flex items-center gap-2 min-w-0 overflow-hidden">
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl bg-[#D95B2F] flex items-center justify-center shrink-0 shadow-sm">
              <Video size={14} className="text-white sm:w-[15px] sm:h-[15px]" />
            </div>

            <div className="flex items-center gap-2 min-w-0 overflow-hidden">
              <span className="hidden sm:inline text-[#1E293B] font-bold text-sm truncate">
                {patientText(title) || (role === "doctor" ? pt("portal.online_consultation_session") : pt("portal.consultation_with_dr_p_murali_krishna"))}
              </span>

              <div className="flex items-center gap-1 text-emerald-600 text-xs font-mono font-semibold shrink-0 sm:w-[76px]">
                <Clock size={12} className="shrink-0" />
                <span className="tabular-nums whitespace-nowrap">
                  {fmtElapsed(elapsed)}
                </span>
              </div>
            </div>
          </div>

          <div className="sm:hidden flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] font-semibold text-[#64748B] bg-[#FAF9F6] border border-[#EFECE6] px-2 py-1 rounded-full whitespace-nowrap">
              {allParticipants.length}{" "}{pt("public.in_call")}</span>
            {leaveButton}
          </div>
        </div>

        {/* CONTROLS (Mobile order-3 dedicated bottom bar: Mute, Video, People, Minimize; Desktop cols 2 & 3 via sm:contents) */}
        <div className="order-3 sm:order-none shrink-0 flex items-center justify-between gap-1.5 px-2.5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] bg-white border-t border-[#EFECE6] z-30 w-full overflow-hidden sm:contents">
          {/* CENTER SECTION on Desktop */}
          <div className="contents sm:flex sm:items-center sm:justify-center sm:gap-2 sm:min-w-0 sm:w-full">
            {canUseMicrophone && (
              <CtrlBtn
                icon={micOn ? <Mic size={15} /> : <MicOff size={15} />}
                label={micOn ? pt("public.mute") : pt("public.unmute")}
                active={micOn}
                danger={false}
                onClick={() => toggleMic()}
              />
            )}

            {canUseCamera && (
              <CtrlBtn
                icon={camOn ? <Video size={15} /> : <VideoOff size={15} />}
                label={camOn ? pt("public.stop_video") : pt("public.start_video")}
                active={camOn}
                danger={false}
                onClick={() => toggleCam()}
              />
            )}

            <CtrlBtn
              icon={<Users size={15} />}
              label={pt("public.people")}
              accent={true}
              active={showPeople}
              badge={allParticipants.length}
              onClick={() => setShowPeople(v => !v)}
            />
          </div>

          {/* RIGHT SECTION on Desktop (Minimize appears in mobile bottom bar; Leave Call appears in desktop col-3) */}
          <div className="contents sm:flex sm:items-center sm:justify-end sm:gap-2 sm:min-w-0 sm:w-full">
            {role === "admin" && (
              <span className="hidden lg:inline-block text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">{pt("public.monitoring")}</span>
            )}

            {onMinimize && (
              <button
                onClick={onMinimize}
                className="flex-1 sm:flex-initial min-w-0 px-1.5 sm:px-3 py-2 sm:py-1.5 rounded-xl bg-white hover:bg-[#FAF9F6] text-[#334155] border border-[#E5E2DC] transition-all text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs sm:shrink-0"
                title={pt("public.minimize_to_floating_window")}
                aria-label={pt("public.minimize")}
              >
                <Minimize2 size={14} className="shrink-0 sm:w-[13px] sm:h-[13px]" />
                <span className="hidden sm:inline">{pt("public.minimize")}</span>
              </button>
            )}

            <span className="hidden sm:inline-flex">{leaveButton}</span>
          </div>
        </div>

      </div>


      {/* ── Main Stage (order-2: directly below top header, above mobile controls bar) ── */}
      <div className="order-2 flex-1 min-h-0 relative flex items-center justify-center bg-[#FAF9F6] overflow-hidden w-full h-full p-1 sm:p-1.5">
        {allParticipants.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center">
              <Loader2 size={28} className="text-[#D95B2F] animate-spin mx-auto mb-3" />
              <p className="text-[#64748B] text-sm font-medium">{pt("public.waiting_for_others_to_join")}</p>
            </div>
          </div>
        ) : allParticipants.length === 1 ? (
          /* Solo / Waiting for other participant */
          <div className="w-full h-full relative flex items-center justify-center overflow-hidden rounded-none border border-[#E5E2DC] bg-[#FAF9F6] shadow-sm">
            <ParticipantTile
              participant={allParticipants[0]}
              colourIdx={0}
              isLocal={allParticipants[0].identity === localParticipant.identity}
              fit="contain"
              isActiveSpeaker={activeSpeakerId === allParticipants[0].identity}
            />
            {allParticipants[0].identity === localParticipant.identity && (
              <div className="absolute top-3 sm:top-5 inset-x-4 mx-auto max-w-md bg-white/95 backdrop-blur-md border border-[#E5E2DC] rounded-2xl p-3 sm:p-4 text-center shadow-lg z-20">
                <div className="flex items-center justify-center gap-2 mb-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                  <p className="text-[#1E293B] font-bold text-xs sm:text-sm">
                    {role === "patient" ? pt("public.waiting_for_dr_p_murali_krishna_to_join") : pt("public.waiting_for_patient_to_join")}
                  </p>
                </div>
                <p className="text-[#64748B] text-[11px] sm:text-xs">
                  {role === "patient"
                    ? pt("public.your_camera_and_microphone_are_ready_the_doctor_will_connect_shortly")
                    : pt("public.your_camera_and_microphone_are_active_you_will_be_connected_as_soon_as_the_patient_ar")}
                </p>
              </div>
            )}
          </div>
        ) : allParticipants.length === 2 ? (
          /* 2 participants: Full-Viewport Main Video + Draggable PiP */
          (() => {
            const remoteOne = remoteParticipants[0] || localParticipant;
            const mainP = isSwapped ? localParticipant : remoteOne;
            const secP = isSwapped ? remoteOne : localParticipant;

            const isMainSpeaking = activeSpeakerId === mainP.identity;
            const isSecSpeaking = activeSpeakerId === secP.identity;
            const mainColourIdx = isSwapped ? 1 : 0;

            pipSourceMetaRef.current = {
              name: mainP.name || "Unknown",
              initials: getInitials(mainP.name),
              colourHex: AVATAR_HEX_COLOURS[mainColourIdx % AVATAR_HEX_COLOURS.length],
              isLocal: mainP.identity === localParticipant.identity,
            };

            return (
              <div
                ref={stageRef}
                className="relative w-full h-full rounded-none overflow-hidden border border-[#E5E2DC] bg-[#FAF9F6] shadow-sm"
              >
                <div ref={mainVideoWrapRef} className="w-full h-full">
                  <ParticipantTile
                    participant={mainP}
                    colourIdx={mainColourIdx}
                    isLocal={mainP.identity === localParticipant.identity}
                    fit="contain"
                    isActiveSpeaker={isMainSpeaking}
                  />
                </div>

                {/* Draggable & Entirely Clickable Floating PiP Preview (Swap icon hidden; click/tap still swaps) */}
                <div
                  ref={pipRef}
                  tabIndex={0}
                  role="button"
                  aria-label={pt("public.small_preview_v0_drag_to_move_click_or_tap_to_swap_with_main_video", {v0: secP.name || "Participant"})}
                  onPointerDown={handlePipPointerDown}
                  onPointerMove={handlePipPointerMove}
                  onPointerUp={handlePipPointerUpOrCancel}
                  onPointerCancel={handlePipPointerUpOrCancel}
                  onClick={handlePipClick}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setIsSwapped((v) => !v);
                    }
                  }}
                  style={{
                    touchAction: "none",
                    ...(pipPos
                      ? { left: `${pipPos.x}px`, top: `${pipPos.y}px`, right: "auto", bottom: "auto" }
                      : {}),
                  }}
                  className={cn(
                    "group/pip absolute bottom-2.5 right-2.5 sm:bottom-3.5 sm:right-3.5 w-32 sm:w-48 md:w-56 aspect-video rounded-none overflow-hidden border bg-white shadow-lg z-20 transition-colors duration-200 select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500",
                    isDraggingPip
                      ? "cursor-grabbing border-emerald-500"
                      : "cursor-pointer border-[#E5E2DC] hover:border-emerald-500"
                  )}
                  title={pt("public.drag_to_move_click_to_swap")}
                >
                  <ParticipantTile
                    participant={secP}
                    colourIdx={isSwapped ? 0 : 1}
                    isLocal={secP.identity === localParticipant.identity}
                    isPip={true}
                    fit="contain"
                    isActiveSpeaker={isSecSpeaking}
                  />

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={handleToggleBrowserPip}
                    title={isBrowserPipActive ? pt("public.exit_picture_in_picture") : pt("public.open_browser_picture_in_picture")}
                    aria-label={isBrowserPipActive ? pt("public.exit_picture_in_picture") : pt("public.open_browser_picture_in_picture")}
                    className={cn(
                      "absolute top-1.5 right-1.5 sm:top-2 sm:right-2 z-20 p-1 rounded-md border backdrop-blur-sm transition-colors shadow-xs cursor-pointer",
                      isBrowserPipActive
                        ? "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-500"
                        : "bg-black/55 hover:bg-black/75 text-white border-white/20"
                    )}
                  >
                    <PictureInPicture2 size={12} />
                  </button>
                </div>
              </div>
            );
          })()
        ) : (
          /* 3 or more participants: Balanced Centered Grid (2 on top + 1 centered below for 3 participants) */
          <div
            className="w-full h-full flex flex-wrap items-center justify-center content-center gap-2 sm:gap-3 p-1 sm:p-2 bg-[#FAF9F6] overflow-y-auto"
            style={{ containerType: "size" }}
          >
            {allParticipants.map((p, i) => {
              const isSpeaker = activeSpeakerId === p.identity;
              return (
                <div
                  key={p.identity}
                  className={cn(
                    "relative aspect-video rounded-none overflow-hidden border border-[#E5E2DC] bg-[#FAF9F6] shadow-sm shrink-0",
                    allParticipants.length <= 4
                      ? "w-[min(100cqw,440px)] sm:w-[min(calc(50cqw-0.5rem),calc((50cqh-0.5rem)*16/9),560px)]"
                      : "w-[min(100cqw,420px)] sm:w-[min(calc(33.333cqw-0.67rem),calc((50cqh-0.5rem)*16/9),440px)]"
                  )}
                >
                  <ParticipantTile
                    participant={p}
                    colourIdx={i}
                    isLocal={p.identity === localParticipant.identity}
                    fit="contain"
                    isActiveSpeaker={isSpeaker}
                  />
                </div>
              );
            })}
          </div>
        )}

        {/* ── Floating People Drawer ── */}
        {showPeople && (
          <div className="absolute top-3 bottom-3 right-3 w-72 sm:w-80 bg-white rounded-2xl border border-[#E5E2DC] z-40 shadow-xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[#EFECE6]">
              <span className="text-[#1E293B] font-bold text-sm">{pt("public.people")}</span>
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#64748B] font-medium">
                  {allParticipants.length}{" "}{pt("public.in_call")}</span>
                <button
                  onClick={() => setShowPeople(false)}
                  className="text-[#64748B] hover:text-[#1E293B] p-1 rounded-lg hover:bg-[#FAF9F6] transition-colors cursor-pointer"
                  aria-label={pt("public.close_participants")}
                >
                  <X size={15} />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto">
              <ParticipantsSidebar
                participants={allParticipants}
                localParticipant={localParticipant}
                onAskToUnmute={role === "admin" ? askToUnmute : undefined}
              />
            </div>
          </div>
        )}

        {/* ── Call Ended by Doctor Notice Overlay ─────────────────────── */}
        {doctorHasLeft && (
          <div className="absolute inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
            <div className="bg-white border border-[#E5E2DC] rounded-3xl p-6 sm:p-8 max-w-sm w-full text-center shadow-2xl">
              <div className="w-14 h-14 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto mb-4 text-emerald-600">
                <CheckCircle2 size={28} />
              </div>
              <h3 className="text-[#1E293B] font-bold text-lg mb-1">{pt("public.consultation_ended")}</h3>
              <p className="text-[#64748B] text-xs sm:text-sm mb-5">
                {doctorLeftNotice || pt("public.dr_p_murali_krishna_has_left_the_consultation_transitioning")}
              </p>
              <div className="flex items-center justify-center gap-2 text-emerald-600 text-xs font-semibold">
                <Loader2 size={14} className="animate-spin" />
                <span>{pt("public.closing_call")}</span>
              </div>
            </div>
          </div>
        )}

        {/* ── Unmute Request Banner ─────────────────────────────────── */}
        {role === "patient" && unmuteRequest && !doctorHasLeft && (
          <div className="absolute left-4 right-4 bottom-4 z-30 mx-auto max-w-md rounded-2xl bg-white shadow-2xl border border-amber-200 p-3.5 flex items-center gap-3 animate-in slide-in-from-bottom duration-200">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <Mic size={17} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-gray-900 text-sm font-bold">{pt("public.please_turn_on_your_microphone")}</p>
              <p className="text-gray-500 text-xs truncate">
                {unmuteRequest.includes("blocked") ? unmuteRequest : pt("public.v0_is_asking_you_to_unmute", {v0: unmuteRequest})}
              </p>
            </div>
            {!unmuteRequest.includes("blocked") && (
              <button
                onClick={acceptUnmuteRequest}
                disabled={unmuteBusy}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-60 transition-colors"
              >
                {unmuteBusy ? pt("public.enabling") : pt("public.unmute")}
              </button>
            )}
            <button
              onClick={() => setUnmuteRequest(null)}
              className="text-gray-400 hover:text-gray-700 p-1"
              aria-label={pt("public.dismiss_microphone_request")}
            >
              ×
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Guest Link Display ─────────────────────────────────────────
export function GuestLinkCard({ apptId, guestToken }: { apptId: number; guestToken?: string | null }) {
  usePatientLanguage();
  const [copied, setCopied] = useState(false);
  const [inviteToken, setInviteToken] = useState<string>(guestToken || "");

  useEffect(() => {
    if (guestToken) { setInviteToken(guestToken); return; }
    fetch(`${BASE}/api/guest/invite/${apptId}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.token) setInviteToken(d.token); })
      .catch(() => {});
  }, [apptId, guestToken]);

  const url = inviteToken
    ? `${window.location.origin}/guest-call/${apptId}?token=${encodeURIComponent(inviteToken)}`
    : `${window.location.origin}/guest-call/${apptId}`;
  async function copy() {
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }
  return (
    <div className="mt-3 bg-blue-50 border border-blue-200 rounded-xl px-4 py-3.5">
      <div className="flex items-center gap-2 mb-2">
        <Link size={14} className="text-blue-600 shrink-0" />
        <p className="text-xs font-bold text-blue-700">{pt("public.caregiver_family_join_link")}</p>
      </div>
      <p className="text-[11px] text-blue-600 mb-2.5 leading-relaxed">{pt("public.share_this_link_with_a_family_member_or_caregiver_so_they_can_join_the_call_as_a_gues")}</p>
      <div className="flex items-center gap-2 bg-white border border-blue-200 rounded-lg px-3 py-2">
        <p className="text-[11px] text-blue-800 font-mono flex-1 min-w-0 truncate">{url}</p>
        <button onClick={copy}
          className="flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors shrink-0">
          {copied ? <CheckCircle2 size={12} /> : <Copy size={12} />}
          {copied ? pt("public.copied") : pt("public.copy_link")}
        </button>
      </div>
    </div>
  );
}

// ── In-Call Document Upload ────────────────────────────────────
type UploadedDoc = { name: string; objectPath: string; contentType: string; size: number };
export function CallDocumentUpload({ apptId }: { apptId: number }) {
  usePatientLanguage();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploads, setUploads] = useState<UploadedDoc[]>([]);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState("");

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setUploading(true); setErr("");
    try {
      const urlRes = await fetch(`${BASE}/api/storage/uploads/request-url`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
      });
      if (!urlRes.ok) throw new Error("Could not get upload URL");
      const { uploadURL, objectPath } = await urlRes.json();
      const putRes = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      if (!putRes.ok) throw new Error("Upload failed");
      const doc: UploadedDoc = { name: file.name, objectPath, contentType: file.type, size: file.size };
      const saveRes = await fetch(`${BASE}/api/online-appointments/${apptId}/add-document`, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify(doc),
      });
      if (!saveRes.ok) throw new Error("Could not save document");
      setUploads(prev => [...prev, doc]);
    } catch (e: any) { setErr(e.message || "Upload failed"); }
    finally { setUploading(false); }
  }

  function fmtSize(b: number) {
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  }

  return (
    <div className="mt-3 bg-white border border-gray-200 rounded-xl px-4 py-3">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <Paperclip size={14} className="text-[#1a3d2b]" />
          <p className="text-xs font-bold text-gray-700">{pt("public.share_documents_with_doctor")}</p>
        </div>
        <button onClick={() => fileRef.current?.click()} disabled={uploading}
          className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-[#1a3d2b] text-white hover:bg-[#15322a] disabled:opacity-60 transition-colors">
          {uploading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
          {uploading ? pt("booking.uploading") : pt("public.upload_file")}
        </button>
        <input ref={fileRef} type="file" className="hidden" onChange={handleFile}
          accept="image/*,.pdf,.doc,.docx,.jpg,.jpeg,.png" />
      </div>
      {err && <p className="text-xs text-red-600 mb-2">{patientText(err)}</p>}
      {uploads.length > 0 && (
        <div className="space-y-1.5">
          {uploads.map((doc, i) => (
            <div key={i} className="flex items-center gap-2 bg-gray-50 rounded-lg px-2.5 py-1.5">
              <FileText size={13} className="text-[#1a3d2b] shrink-0" />
              <span className="text-xs text-gray-700 flex-1 truncate">{doc.name}</span>
              <span className="text-[10px] text-gray-400 shrink-0">{fmtSize(doc.size)}</span>
            </div>
          ))}
        </div>
      )}
      {uploads.length === 0 && !uploading && (
        <p className="text-[11px] text-gray-400">{pt("public.upload_reports_lab_results_or_any_relevant_files_for_the_doctor_to_review")}</p>
      )}
    </div>
  );
}

// ── Main VideoCall Component ───────────────────────────────────
interface VideoCallProps {
  apptId?: number;
  directCallId?: number;
  role: Role;
  guestToken?: string | null;
  onCallEnded?: () => void;
  className?: string;
  autoJoin?: boolean;
  keepOpenOnDisconnect?: boolean;
  title?: string;
  isMinimized?: boolean;
  onMinimize?: () => void;
  onMaximize?: () => void;
}

export function VideoCall({
  apptId,
  directCallId,
  role,
  guestToken,
  onCallEnded,
  className,
  autoJoin,
  keepOpenOnDisconnect = false,
  title,
  isMinimized,
  onMinimize,
  onMaximize,
}: VideoCallProps) {
  usePatientLanguage();
  const [creds, setCreds] = useState<CallCredentials | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [inCall, setInCall] = useState(false);
  const autoJoinFired = useRef(false);

  const join = useCallback(async () => {
    setLoading(true); setError("");
    try {
      let c: CallCredentials;
      if (directCallId !== undefined) {
        if (role === "patient") c = await fetchDirectPatientToken(directCallId);
        else if (role === "doctor") c = await fetchDirectDoctorToken(directCallId);
        else throw new Error("This call does not support guest access");
      } else if (apptId !== undefined) {
        if (role === "patient") c = await fetchPatientToken(apptId);
        else if (role === "doctor") c = await fetchDoctorToken(apptId);
        else c = await fetchGuestToken(apptId);
      } else {
        throw new Error("No call was selected");
      }
      setCreds(c); setInCall(true);
    } catch (e: any) { setError(patientError(e.message || "Could not join call", e)); }
    finally { setLoading(false); }
  }, [apptId, directCallId, role]);

  useEffect(() => {
    if (autoJoin && !autoJoinFired.current) { autoJoinFired.current = true; join(); }
  }, [autoJoin, join]);

  function handleDisconnect() {
    setInCall(false);
    setCreds(null);
    if (keepOpenOnDisconnect) {
      setError(pt("public.the_call_connection_was_interrupted_please_try_joining_again"));
      return;
    }
    onCallEnded?.();
  }

  function handleUserLeave() {
    setInCall(false);
    setCreds(null);
    onCallEnded?.();
  }

  if (inCall && creds) {
    return (
      <div className={cn("w-full h-full flex-1 flex flex-col min-h-0 bg-black overflow-hidden relative", className)}>
        <LiveKitRoom
          token={creds.token} serverUrl={creds.serverUrl}
          connect={true} video={true} audio={true}
          options={VIDEO_ROOM_OPTIONS}
          onDisconnected={handleDisconnect}
          onError={(err) => console.warn("[LiveKit] Room notice:", err)}
          style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", height: "100%", width: "100%" }}>
          <SusrutaVideoRoom
            role={role}
            onLeave={handleUserLeave}
            title={title}
            apptId={apptId}
            directCallId={directCallId}
            isMinimized={isMinimized}
            onMinimize={onMinimize}
            onMaximize={onMaximize}
          />
        </LiveKitRoom>
      </div>
    );
  }

  return (
    <div className={cn("rounded-2xl border-2 border-emerald-400 bg-emerald-50 p-5", className)}>
      {error && (
        <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-xl px-3 py-2.5 mb-3 text-sm text-red-700">
          <AlertCircle size={15} className="shrink-0" />{patientText(error)}
        </div>
      )}
      <div className="text-center">
        <div className="w-14 h-14 rounded-2xl bg-emerald-600 flex items-center justify-center mx-auto mb-3">
          <Video size={24} className="text-white" />
        </div>
        <p className="font-bold text-gray-900 text-base mb-1">
          {role === "doctor" ? pt("public.start_video_consultation") : pt("public.join_video_consultation")}
        </p>
        <p className="text-sm text-gray-500 mb-4">
          {role === "doctor"
            ? pt("public.camera_and_microphone_will_be_enabled_when_you_join")
            : pt("public.your_doctor_is_ready_join_the_video_call_now")}
        </p>
        <button onClick={join} disabled={loading}
          className="flex items-center gap-2 mx-auto px-6 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold rounded-xl transition-colors text-sm">
          {loading
            ? <><Loader2 size={16} className="animate-spin" />{" "}{pt("public.joining")}</>
            : <><Video size={16} /> {role === "doctor" ? pt("public.start_call") : pt("portal.join_call")}</>}
        </button>
      </div>
    </div>
  );
}

// ── Admin call overlay (monitor-only, no publish) ─────────────
export function AdminVideoRoom({ token, serverUrl, onLeave }: {
  token: string; serverUrl: string; onLeave: () => void;
}) {
  usePatientLanguage();
  return (
    <LiveKitRoom
      token={token} serverUrl={serverUrl}
      connect={true} video={false} audio={false}
      options={MONITOR_ROOM_OPTIONS}
      onDisconnected={onLeave}
      onError={(err) => console.warn("[LiveKit] Room notice:", err)}
      style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", height: "100%" }}>
      <SusrutaVideoRoom role="admin" onLeave={onLeave} />
    </LiveKitRoom>
  );
}

// ── Standalone Guest Call Page ─────────────────────────────────
export function GuestCallPage({ apptId }: { apptId: number }) {
  usePatientLanguage();
  const guestName = useRef("Guest");
  const inviteToken = useMemo(() => {
    try {
      return new URLSearchParams(window.location.search).get("token") || "";
    } catch {
      return "";
    }
  }, []);
  const tokenQs = inviteToken ? `?token=${encodeURIComponent(inviteToken)}` : "";
  const [step, setStep] = useState<"loading" | "waiting" | "joining" | "call" | "ended">("loading");
  const [creds, setCreds] = useState<CallCredentials | null>(null);
  const [error, setError] = useState("");
  // Permission: null = not asked, true = granted, false = denied
  const [permStatus, setPermStatus] = useState<null | "granted" | "denied" | "unavailable">(null);
  const [permAsking, setPermAsking] = useState(false);

  // On mount: fetch status + patient name, then go straight to waiting/joining
  useEffect(() => {
    fetch(`${BASE}/api/guest/status/${apptId}${tokenQs}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) { setError(pt("public.this_appointment_link_is_invalid_or_expired")); setStep("waiting"); return; }
        if (data.patientFirstName) guestName.current = `${data.patientFirstName}'s Guest`;
        if (data.joinEnabled) setStep("joining"); else setStep("waiting");
      })
      .catch(() => { setError(pt("public.could_not_connect_check_your_internet")); setStep("waiting"); });
  }, [apptId, tokenQs]);

  // SSE subscription while waiting
  useEffect(() => {
    if (step !== "waiting" || !inviteToken) return;
    return subscribeSse(
      `${BASE}/api/guest/sse/${apptId}${tokenQs}`,
      {
        join_enabled: () => setStep("joining"),
        session_ended: () => setStep("ended"),
      },
      { withCredentials: false },
    );
  }, [step, apptId, inviteToken, tokenQs]);

  // Fetch token when step becomes "joining"
  useEffect(() => {
    if (step !== "joining") return;
    let cancelled = false;
    (async () => {
      await new Promise(r => setTimeout(r, 800));
      if (cancelled) return;
      try {
        const c = await fetchGuestToken(apptId, guestName.current, inviteToken);
        if (!cancelled) { setCreds(c); setStep("call"); }
      } catch (e: any) {
        if (!cancelled) { setError(patientError(e.message || "Could not join call", e)); setStep("waiting"); }
      }
    })();
    return () => { cancelled = true; };
  }, [step, apptId, inviteToken]);

  // Permission button inside the waiting room (user gesture required for getUserMedia)
  async function handleAllowAccess() {
    setPermAsking(true);
    let cam = false;
    let mic = false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      cam = stream.getVideoTracks().length > 0;
      mic = stream.getAudioTracks().length > 0;
      stream.getTracks().forEach(t => t.stop());
      setPermStatus("granted");
    } catch (e: any) {
      // Try audio-only fallback
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mic = audioStream.getAudioTracks().length > 0;
        audioStream.getTracks().forEach(t => t.stop());
      } catch {}
      if ((e as any).name === "NotFoundError") setPermStatus("unavailable");
      else setPermStatus("denied");
    } finally { setPermAsking(false); }
    // Report permission status to server so admin can see it in real-time
    const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// Shared LiveKit room options: adaptive streaming + dynacast + 720p capture with 540p/216p simulcast
const VIDEO_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: true,
  dynacast: true,
  stopLocalTrackOnUnpublish: true,
  videoCaptureDefaults: {
    resolution: VideoPresets.h720.resolution,
    facingMode: "user",
  },
  publishDefaults: {
    simulcast: true,
    videoCodec: "vp8",
    videoEncoding: {
      ...VideoPresets.h720.encoding,
      maxBitrate: 1_700_000,
      maxFramerate: 30,
    },
    videoSimulcastLayers: [
      VideoPresets.h540,
      VideoPresets.h216,
    ],
    degradationPreference: "balanced",
    dtx: true,
    red: true,
  },
};

const MONITOR_ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: true,
  dynacast: true,
};
    fetch(`${BASE}/api/guest/permissions/${apptId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: guestName.current, camera: cam, mic, token: inviteToken }),
    }).catch(() => {});
  }

  // ── Renders ──────────────────────────────────────────────────

  if (step === "ended") {
    return (
      <div className="min-h-screen bg-[#111] flex items-center justify-center p-4">
        <div className="text-center text-white">
          <CheckCircle2 size={48} className="text-emerald-400 mx-auto mb-4" />
          <p className="text-xl font-bold">{pt("public.consultation_ended")}</p>
          <p className="text-white/40 mt-2">{pt("public.thank_you_for_joining_you_may_close_this_window")}</p>
        </div>
      </div>
    );
  }

  if (step === "call" && creds) {
    return (
      <div className="w-full h-full min-h-0 flex flex-col bg-black" style={{ height: "100dvh" }}>
        <LiveKitRoom
          token={creds.token} serverUrl={creds.serverUrl}
          connect={true} video={true} audio={true}
          options={VIDEO_ROOM_OPTIONS}
          onDisconnected={() => setStep("ended")}
          onError={(err) => console.warn("[LiveKit] Room notice:", err)}
          style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", height: "100%" }}>
          <SusrutaVideoRoom role="guest" onLeave={() => setStep("ended")} apptId={apptId} title={pt("portal.consultation_with_dr_p_murali_krishna")} />
        </LiveKitRoom>
      </div>
    );
  }

  // loading / waiting / joining — all show the same waiting room card
  return (
    <div className="min-h-screen bg-[#111] flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl p-8 w-full max-w-sm text-center">
        {/* Hospital badge */}
        <div className="w-16 h-16 rounded-2xl bg-[#1a3d2b] flex items-center justify-center mx-auto mb-4">
          <Clock size={28} className="text-white" />
        </div>
        <h1 className="text-xl font-bold text-gray-900 mb-1">{pt("hospital.name")}</h1>
        <p className="text-sm text-gray-500 mb-6">{pt("public.video_consultation_waiting_room")}</p>

        {/* Status indicator */}
        <div className="flex items-center justify-center gap-2.5 py-3.5 bg-blue-50 rounded-xl border border-blue-100 mb-5">
          <Loader2 size={16} className={cn("text-blue-500 shrink-0", step !== "loading" && "animate-spin")} />
          <span className="text-sm text-blue-700 font-medium">
            {step === "loading" ? pt("public.connecting")
              : step === "joining" ? pt("public.joining_call")
              : pt("public.waiting_for_doctor")}
          </span>
        </div>

        {/* Camera / mic permission prompt */}
        {permStatus === null && step !== "loading" && (
          <button onClick={handleAllowAccess} disabled={permAsking}
            className="w-full flex items-center justify-center gap-2 py-3 bg-[#1a3d2b] hover:bg-[#15322a] disabled:opacity-60 text-white font-semibold rounded-xl transition-colors text-sm mb-3">
            {permAsking
              ? <><Loader2 size={15} className="animate-spin" />{" "}{pt("public.opening")}</>
              : <><Video size={15} />{" "}{pt("public.allow_camera_microphone")}</>}
          </button>
        )}
        {permStatus === "granted" && (
          <div className="flex items-center justify-center gap-2 py-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-700 font-medium mb-3">
            <CheckCircle2 size={15} />{" "}{pt("public.camera_microphone_ready")}</div>
        )}
        {permStatus === "denied" && (
          <div className="flex items-start gap-2 py-2.5 px-3 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-800 text-left mb-3">
            <VideoOff size={15} className="shrink-0 mt-0.5" />{" "}{pt("public.access_was_denied_others_may_not_see_or_hear_you")}</div>
        )}
        {permStatus === "unavailable" && (
          <div className="flex items-start gap-2 py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-sm text-gray-600 text-left mb-3">
            <VideoOff size={15} className="shrink-0 mt-0.5" />{" "}{pt("public.no_camera_or_microphone_found_you_can_still_listen")}</div>
        )}

        {error && (
          <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-xl px-3 py-2.5 text-sm text-red-700 text-left">
            <AlertCircle size={14} className="shrink-0" /> {patientText(error)}
          </div>
        )}

        <p className="text-[11px] text-gray-400 mt-5">{pt("public.susruta_hospital_do_not_close_this_tab")}</p>
      </div>
    </div>
  );
}
