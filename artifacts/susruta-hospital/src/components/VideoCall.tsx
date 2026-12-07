import React, { useState, useCallback, useRef, useEffect } from "react";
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
import { RoomEvent, Track, type Participant } from "livekit-client";
import {
  Video, Loader2, AlertCircle, Copy, CheckCircle2, Link, Users,
  Paperclip, FileText, Upload, Mic, MicOff, VideoOff, PhoneOff,
  UserCheck, Clock, Eye, EyeOff, X, Minimize2, Maximize2, ArrowLeftRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { RecaptchaLegalNotice } from "@/lib/recaptcha";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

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
async function fetchGuestToken(apptId: number, name?: string): Promise<CallCredentials> {
  const qs = name ? `?name=${encodeURIComponent(name)}` : "";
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

// ── Single Participant Tile ────────────────────────────────────
function ParticipantTile({
  participant,
  colourIdx = 0,
  isLocal,
  isPip = false,
  fit = "contain",
}: {
  participant: Participant;
  colourIdx?: number;
  isLocal: boolean;
  isPip?: boolean;
  fit?: "contain" | "cover";
}) {
  const isSpeaking = useIsSpeaking(participant);
  const camPub = participant.getTrackPublication(Track.Source.Camera);
  const micPub = participant.getTrackPublication(Track.Source.Microphone);
  const isCamOn = !!(camPub && !camPub.isMuted && camPub.track);
  const isMicOn = !!(micPub && !micPub.isMuted);
  const initials = getInitials(participant.name);
  const colour = AVATAR_COLOURS[colourIdx % AVATAR_COLOURS.length];

  // Build a proper TrackReference for VideoTrack
  const trackRef = camPub ? { participant, source: Track.Source.Camera, publication: camPub } : null;

  return (
    <div
      className={cn(
        "relative w-full h-full flex items-center justify-center select-none overflow-hidden transition-all duration-200 rounded-none",
        isCamOn ? "bg-[#0d0d0f]" : "bg-white",
        isSpeaking && !isPip && "ring-2 ring-inset ring-emerald-500 border-2 border-emerald-500",
        isSpeaking && isPip && "ring-2 ring-inset ring-emerald-500"
      )}
    >
      {/* Video or Avatar */}
      {isCamOn && trackRef ? (
        <VideoTrack
          trackRef={trackRef as any}
          className={cn(
            "w-full h-full select-none",
            fit === "cover"
              ? "object-cover object-center"
              : "object-contain object-center max-h-full max-w-full mx-auto"
          )}
          style={{ transform: isLocal ? "scaleX(-1)" : "none" }}
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-3 p-4">
          <div
            className={cn(
              "rounded-full flex items-center justify-center shadow-lg shrink-0",
              colour,
              isPip ? "w-11 h-11 text-sm font-bold" : "w-20 h-20 sm:w-24 sm:h-24 text-2xl sm:text-3xl font-extrabold"
            )}
          >
            <span className="text-white tracking-tight">{initials}</span>
          </div>
          {!isPip && (
            <div className="text-center">
              <p className="text-[#1E293B] font-bold text-base sm:text-lg">{participant.name || "Unknown"}</p>
              <p className="text-[#64748B] text-xs mt-0.5">Camera is off</p>
            </div>
          )}
        </div>
      )}

      
      {/* Name + mic pill */}
      <div
        className={cn(
          "absolute flex items-center gap-2 bg-white/95 backdrop-blur-xs rounded-full z-10 select-none border border-[#E5E2DC] shadow-sm pointer-events-none",
          isPip
            ? "bottom-2 left-2 px-2.5 py-0.5 text-[10px]"
            : "bottom-3 left-3 sm:bottom-4 sm:left-4 px-3 py-1 text-xs"
        )}
      >
        {!isMicOn ? (
          <span className="flex items-center justify-center w-4 h-4 rounded-full bg-slate-100 shrink-0">
            <MicOff size={9} className="text-slate-600" />
          </span>
        ) : (
          <Mic
            size={12}
            className={cn(
              "shrink-0",
              isSpeaking ? "text-emerald-600" : "text-[#64748B]"
            )}
          />
        )}

        <span className="text-[#1E293B] font-semibold truncate max-w-[140px] sm:max-w-[220px]">
          {participant.name || "Unknown"}{isLocal ? " (You)" : ""}
        </span>

        {isSpeaking && (
          <span className="flex items-end gap-0.5 h-3 shrink-0">
            <span className="w-0.5 h-1.5 bg-emerald-600 rounded-full animate-pulse" />
            <span className="w-0.5 h-2.5 bg-emerald-600 rounded-full animate-pulse" />
            <span className="w-0.5 h-1.5 bg-emerald-600 rounded-full animate-pulse" />
          </span>
        )}
      </div>

    </div>
  );
}

// ── Participants Sidebar / Drawer ───────────────────────────────
function ParticipantsSidebar({ participants, localParticipant, onAskToUnmute }: {
  participants: Participant[];
  localParticipant: Participant;
  onAskToUnmute?: (participant: Participant) => void;
}) {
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
                  {p.name || "Unknown"}{isLocal ? " (You)" : ""}
                </p>
                <p className="text-[#64748B] text-[11px]">
                  {isCamOn ? "Camera on" : "Camera off"}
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
                  title={`Ask ${p.name || "patient"} to unmute`}
                  className="text-[9px] font-bold text-[#D95B2F] hover:text-white bg-[#FDF2EE] hover:bg-[#D95B2F] border border-[#F5D0C3] rounded-md px-1.5 py-1 whitespace-nowrap transition-colors"
                >
                  Ask unmute
                </button>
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
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={label}
      className={cn(
        "relative inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl transition-all select-none disabled:opacity-40 shrink-0 cursor-pointer border text-xs font-semibold",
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
      <span className="hidden sm:inline truncate max-w-[90px]">{label}</span>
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

  // ── Floating Zoom-Style Mini Window ──────────────────────────────
  if (isMinimized) {
    const activeRemote = remoteParticipants.find(p => p.identity !== localParticipant.identity) || remoteParticipants[0];
    const displayParticipant = activeRemote || localParticipant;

    return (
      <div
        onClick={() => onMaximize?.()}
        className="relative w-full h-full bg-[#141416] text-white select-none cursor-pointer group overflow-hidden"
      >
        {/* Invisible audio renderer keeps audio stream playing */}
        <RoomAudioRenderer />

        {/* Video feed */}
        <div className="w-full h-full pointer-events-none">
          <ParticipantTile
            participant={displayParticipant}
            colourIdx={0}
            isLocal={!activeRemote}
            fit="cover"
          />
        </div>

        {/* Top header badge */}
        <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between z-20 pointer-events-auto">
          <div className="flex items-center gap-1.5 bg-black/75 backdrop-blur-md px-2.5 py-1 rounded-full border border-white/15 text-[11px] font-mono shadow-md">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span className="text-emerald-400 font-bold tracking-wider">{fmtElapsed(elapsed)}</span>
          </div>

          <button
            onClick={(e) => {
              e.stopPropagation();
              onMaximize?.();
            }}
            className="p-1.5 rounded-lg bg-black/75 hover:bg-black/95 text-white/90 hover:text-white border border-white/15 transition-all shadow-md cursor-pointer"
            title="Expand to Full Video Call"
          >
            <Maximize2 size={13} />
          </button>
        </div>

        {/* Bottom controls bar (Zoom-style) */}
        <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between z-20 pointer-events-auto">
          <div className="bg-black/75 backdrop-blur-md px-2.5 py-1 rounded-lg border border-white/15 text-[11px] font-bold text-white truncate max-w-[100px] sm:max-w-[120px] shadow-md">
            {activeRemote?.name || (role === "doctor" ? "Patient" : "Dr. Murali")}
          </div>

          <div className="flex items-center gap-1.5">
            {canUseMicrophone && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMic();
                }}
                className={cn(
                  "p-1.5 rounded-lg text-white transition-all shadow-md cursor-pointer",
                  micOn ? "bg-black/75 hover:bg-black/95 border border-white/15" : "bg-red-600 hover:bg-red-700"
                )}
                title={micOn ? "Mute" : "Unmute"}
              >
                {micOn ? <Mic size={12} /> : <MicOff size={12} />}
              </button>
            )}

            {canUseCamera && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCam();
                }}
                className={cn(
                  "p-1.5 rounded-lg text-white transition-all shadow-md cursor-pointer",
                  camOn ? "bg-black/75 hover:bg-black/95 border border-white/15" : "bg-red-600 hover:bg-red-700"
                )}
                title={camOn ? "Stop Video" : "Start Video"}
              >
                {camOn ? <Video size={12} /> : <VideoOff size={12} />}
              </button>
            )}

            <button
              onClick={(e) => {
                e.stopPropagation();
                handleLeave();
              }}
              className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold text-[11px] flex items-center gap-1 transition-all shadow-md cursor-pointer"
              title="Leave Consultation"
            >
              <PhoneOff size={11} />
              <span>Leave</span>
            </button>
          </div>
        </div>

        {/* Hover hint */}
        <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none flex items-center justify-center">
          <span className="text-[11px] font-semibold text-white/90 bg-black/70 px-2.5 py-1 rounded-md border border-white/10 shadow-lg">
            Click to expand
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex flex-col w-full h-full bg-[#FAF9F6] text-[#1E293B] select-none overflow-hidden" style={{ minHeight: "100%" }}>
      {/* ── Audio renderer (invisible) */}
      <RoomAudioRenderer />

      
      {/* ── Top Header: Fixed Three-Column Layout ── */}
      <div className="shrink-0 grid grid-cols-3 items-center w-full gap-0 px-3 sm:px-5 h-14 bg-white border-b border-[#EFECE6] z-30">

        {/* LEFT SECTION: Fixed 1/3 width */}
        <div className="min-w-0 w-full flex items-center justify-start gap-2">
          <div className="w-8 h-8 rounded-xl bg-[#D95B2F] flex items-center justify-center shrink-0 shadow-sm">
            <Video size={15} className="text-white" />
          </div>

          <div className="flex items-center gap-2 min-w-0 overflow-hidden">
            <span className="text-[#1E293B] font-bold text-xs sm:text-sm truncate">
              {title || (role === "doctor" ? "Online Consultation Session" : "Consultation with Dr. P. Murali Krishna")}
            </span>

            {/* Fixed timer width */}
            <div className="hidden md:flex items-center gap-1 text-emerald-600 text-xs font-mono font-semibold shrink-0 w-[76px]">
              <Clock size={12} className="shrink-0" />
              <span className="tabular-nums whitespace-nowrap">
                {fmtElapsed(elapsed)}
              </span>
            </div>
          </div>
        </div>

        {/* CENTER SECTION: Fixed 1/3 width */}
        <div className="min-w-0 w-full flex items-center justify-center gap-1.5 sm:gap-2">
          {canUseMicrophone && (
            <CtrlBtn
              icon={micOn ? <Mic size={15} /> : <MicOff size={15} />}
              label={micOn ? "Mute" : "Unmute"}
              active={micOn}
              danger={false}
              onClick={() => toggleMic()}
            />
          )}

          {canUseCamera && (
            <CtrlBtn
              icon={camOn ? <Video size={15} /> : <VideoOff size={15} />}
              label={camOn ? "Stop Video" : "Start Video"}
              active={camOn}
              danger={false}
              onClick={() => toggleCam()}
            />
          )}

          <CtrlBtn
            icon={<Users size={15} />}
            label="People"
            accent={true}
            active={showPeople}
            badge={allParticipants.length}
            onClick={() => setShowPeople(v => !v)}
          />
        </div>

        {/* RIGHT SECTION: Fixed 1/3 width */}
        <div className="min-w-0 w-full flex items-center justify-end gap-1.5 sm:gap-2">
          {role === "admin" && (
            <span className="hidden lg:inline-block text-[10px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 whitespace-nowrap">
              Monitoring
            </span>
          )}

          {onMinimize && (
            <button
              onClick={onMinimize}
              className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-white hover:bg-[#FAF9F6] text-[#334155] border border-[#E5E2DC] transition-all text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs shrink-0"
              title="Minimize to floating window"
            >
              <Minimize2 size={13} />
              <span className="hidden sm:inline">Minimize</span>
            </button>
          )}

          <button
            onClick={handleLeave}
            className="px-3 sm:px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center gap-1.5 transition-colors shadow-sm cursor-pointer shrink-0"
            title="Leave consultation"
          >
            <PhoneOff size={13} />
            <span className="hidden sm:inline">Leave Call</span>
          </button>
        </div>

      </div>


      {/* ── Main Stage (Full-Height Rectangular Screens) ─────────────────── */}
      <div className="flex-1 min-h-0 relative flex items-center justify-center bg-[#FAF9F6] overflow-hidden w-full h-full p-1 sm:p-1.5">
        {allParticipants.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-center">
              <Loader2 size={28} className="text-[#D95B2F] animate-spin mx-auto mb-3" />
              <p className="text-[#64748B] text-sm font-medium">Waiting for others to join…</p>
            </div>
          </div>
        ) : allParticipants.length === 1 ? (
          /* Solo / Waiting for other participant */
          <div className="w-full h-full relative flex items-center justify-center overflow-hidden rounded-none border border-[#E5E2DC] bg-white shadow-sm">
            <ParticipantTile
              participant={allParticipants[0]}
              colourIdx={0}
              isLocal={allParticipants[0].identity === localParticipant.identity}
              fit="cover"
            />
            {allParticipants[0].identity === localParticipant.identity && (
              <div className="absolute top-6 inset-x-4 mx-auto max-w-md bg-white/95 backdrop-blur-md border border-[#E5E2DC] rounded-2xl p-4 text-center shadow-lg z-20">
                <div className="flex items-center justify-center gap-2 mb-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                  <p className="text-[#1E293B] font-bold text-sm">
                    {role === "patient" ? "Waiting for Dr. P. Murali Krishna to join..." : "Waiting for patient to join..."}
                  </p>
                </div>
                <p className="text-[#64748B] text-xs">
                  {role === "patient"
                    ? "Your camera and microphone are ready. The doctor will connect shortly."
                    : "Your camera and microphone are active. You will be connected as soon as the patient arrives."}
                </p>
              </div>
            )}
          </div>
        ) : allParticipants.length === 2 ? (
          /* 2 participants: Full-height Rectangular Main Video + Floating Bottom-Right PiP */
          (() => {
            const remoteOne = remoteParticipants[0] || localParticipant;
            const mainP = isSwapped ? localParticipant : remoteOne;
            const secP = isSwapped ? remoteOne : localParticipant;

            return (
              <div className="relative w-full h-full rounded-none overflow-hidden border border-[#E5E2DC] bg-white shadow-sm">
                <ParticipantTile
                  participant={mainP}
                  colourIdx={isSwapped ? 1 : 0}
                  isLocal={mainP.identity === localParticipant.identity}
                  fit="cover"
                />

                {/* Floating Bottom-Right Rectangular PiP */}
                <div
                  onClick={() => setIsSwapped(v => !v)}
                  className="absolute bottom-3 right-3 sm:bottom-4 sm:right-4 w-36 sm:w-56 md:w-64 aspect-video rounded-none overflow-hidden border-2 border-white/90 hover:border-emerald-500 bg-white shadow-2xl cursor-pointer group z-20 transition-all duration-200 hover:scale-[1.02]"
                  title="Click to swap main and secondary video"
                >
                  <ParticipantTile
                    participant={secP}
                    colourIdx={isSwapped ? 0 : 1}
                    isLocal={secP.identity === localParticipant.identity}
                    isPip={true}
                    fit="cover"
                  />

                  <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center pointer-events-none">
                    <span className="text-[11px] font-bold text-[#1E293B] bg-white/95 px-2.5 py-1 rounded-lg border border-[#E5E2DC] shadow-md flex items-center gap-1.5">
                      <ArrowLeftRight size={12} className="text-emerald-600" /> Click to Swap
                    </span>
                  </div>

                  <div className="absolute top-2 right-2 p-1 rounded-lg bg-white/90 text-[#334155] border border-[#E5E2DC] transition-colors pointer-events-none shadow-xs">
                    <ArrowLeftRight size={11} />
                  </div>
                </div>
              </div>
            );
          })()
        ) : (
          /* 3 or more participants: Full-height Rectangular Grid */
          <div className="w-full h-full flex flex-wrap items-stretch justify-center gap-1.5 overflow-hidden">
            {allParticipants.map((p, i) => (
              <div
                key={p.identity}
                className={cn(
                  "relative rounded-none overflow-hidden border border-[#E5E2DC] bg-white shadow-sm",
                  allParticipants.length <= 4
                    ? "w-full sm:w-[calc(50%-0.25rem)] h-[calc(50%-0.25rem)]"
                    : "w-full sm:w-[calc(33.333%-0.35rem)] h-[calc(50%-0.25rem)]"
                )}
              >
                <ParticipantTile
                  participant={p}
                  colourIdx={i}
                  isLocal={p.identity === localParticipant.identity}
                  fit="cover"
                />
              </div>
            ))}
          </div>
        )}

        {/* ── Floating People Drawer ── */}
        {showPeople && (
          <div className="absolute top-3 bottom-3 right-3 w-72 sm:w-80 bg-white rounded-2xl border border-[#E5E2DC] z-40 shadow-xl flex flex-col overflow-hidden animate-in slide-in-from-right duration-200">
            <div className="flex items-center justify-between px-4 py-3.5 border-b border-[#EFECE6]">
              <span className="text-[#1E293B] font-bold text-sm">People</span>
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#64748B] font-medium">
                  {allParticipants.length} in call
                </span>
                <button
                  onClick={() => setShowPeople(false)}
                  className="text-[#64748B] hover:text-[#1E293B] p-1 rounded-lg hover:bg-[#FAF9F6] transition-colors cursor-pointer"
                  aria-label="Close participants"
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
              <h3 className="text-[#1E293B] font-bold text-lg mb-1">Consultation Ended</h3>
              <p className="text-[#64748B] text-xs sm:text-sm mb-5">
                {doctorLeftNotice || "Dr. P. Murali Krishna has left the consultation. Transitioning..."}
              </p>
              <div className="flex items-center justify-center gap-2 text-emerald-600 text-xs font-semibold">
                <Loader2 size={14} className="animate-spin" />
                <span>Closing call...</span>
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
              <p className="text-gray-900 text-sm font-bold">Please turn on your microphone</p>
              <p className="text-gray-500 text-xs truncate">
                {unmuteRequest.includes("blocked") ? unmuteRequest : `${unmuteRequest} is asking you to unmute.`}
              </p>
            </div>
            {!unmuteRequest.includes("blocked") && (
              <button
                onClick={acceptUnmuteRequest}
                disabled={unmuteBusy}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-60 transition-colors"
              >
                {unmuteBusy ? "Enabling…" : "Unmute"}
              </button>
            )}
            <button
              onClick={() => setUnmuteRequest(null)}
              className="text-gray-400 hover:text-gray-700 p-1"
              aria-label="Dismiss microphone request"
            >
              ×
            </button>
          </div>
        )}
      </div>

      {/* ── Compact Legal Footer (gives maximum height to video screens) ── */}
      {typeof window !== "undefined" && window.grecaptcha && (
        <div className="shrink-0 bg-white border-t border-[#EFECE6] py-1 px-3 z-30">
          <RecaptchaLegalNotice className="text-center text-[10px] text-[#64748B] [&_a]:text-[#475569] [&_a:hover]:text-[#1E293B]" />
        </div>
      )}
    </div>
  );
}

// ── Guest Link Display ─────────────────────────────────────────
export function GuestLinkCard({ apptId }: { apptId: number; guestToken?: string | null }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/guest-call/${apptId}`;
  async function copy() {
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }
  return (
    <div className="mt-3 bg-blue-50 border border-blue-200 rounded-xl px-4 py-3.5">
      <div className="flex items-center gap-2 mb-2">
        <Link size={14} className="text-blue-600 shrink-0" />
        <p className="text-xs font-bold text-blue-700">Caregiver / Family Join Link</p>
      </div>
      <p className="text-[11px] text-blue-600 mb-2.5 leading-relaxed">
        Share this link with a family member or caregiver so they can join the call as a guest (up to 3 people total).
      </p>
      <div className="flex items-center gap-2 bg-white border border-blue-200 rounded-lg px-3 py-2">
        <p className="text-[11px] text-blue-800 font-mono flex-1 min-w-0 truncate">{url}</p>
        <button onClick={copy}
          className="flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors shrink-0">
          {copied ? <CheckCircle2 size={12} /> : <Copy size={12} />}
          {copied ? "Copied!" : "Copy Link"}
        </button>
      </div>
    </div>
  );
}

// ── In-Call Document Upload ────────────────────────────────────
type UploadedDoc = { name: string; objectPath: string; contentType: string; size: number };
export function CallDocumentUpload({ apptId }: { apptId: number }) {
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
          <p className="text-xs font-bold text-gray-700">Share Documents with Doctor</p>
        </div>
        <button onClick={() => fileRef.current?.click()} disabled={uploading}
          className="flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-[#1a3d2b] text-white hover:bg-[#15322a] disabled:opacity-60 transition-colors">
          {uploading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
          {uploading ? "Uploading…" : "Upload File"}
        </button>
        <input ref={fileRef} type="file" className="hidden" onChange={handleFile}
          accept="image/*,.pdf,.doc,.docx,.jpg,.jpeg,.png" />
      </div>
      {err && <p className="text-xs text-red-600 mb-2">{err}</p>}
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
        <p className="text-[11px] text-gray-400">Upload reports, lab results or any relevant files for the doctor to review.</p>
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
    } catch (e: any) { setError(e.message || "Could not join call"); }
    finally { setLoading(false); }
  }, [apptId, directCallId, role]);

  useEffect(() => {
    if (autoJoin && !autoJoinFired.current) { autoJoinFired.current = true; join(); }
  }, [autoJoin, join]);

  function handleDisconnect() {
    setInCall(false);
    setCreds(null);
    if (keepOpenOnDisconnect) {
      setError("The call connection was interrupted. Please try joining again.");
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
          <AlertCircle size={15} className="shrink-0" />{error}
        </div>
      )}
      <div className="text-center">
        <div className="w-14 h-14 rounded-2xl bg-emerald-600 flex items-center justify-center mx-auto mb-3">
          <Video size={24} className="text-white" />
        </div>
        <p className="font-bold text-gray-900 text-base mb-1">
          {role === "doctor" ? "Start Video Consultation" : "Join Video Consultation"}
        </p>
        <p className="text-sm text-gray-500 mb-4">
          {role === "doctor"
            ? "Camera and microphone will be enabled when you join."
            : "Your doctor is ready. Join the video call now."}
        </p>
        <button onClick={join} disabled={loading}
          className="flex items-center gap-2 mx-auto px-6 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-bold rounded-xl transition-colors text-sm">
          {loading
            ? <><Loader2 size={16} className="animate-spin" /> Joining…</>
            : <><Video size={16} /> {role === "doctor" ? "Start Call" : "Join Call"}</>}
        </button>
      </div>
    </div>
  );
}

// ── Admin call overlay (monitor-only, no publish) ─────────────
export function AdminVideoRoom({ token, serverUrl, onLeave }: {
  token: string; serverUrl: string; onLeave: () => void;
}) {
  return (
    <LiveKitRoom
      token={token} serverUrl={serverUrl}
      connect={true} video={false} audio={false}
      onDisconnected={onLeave}
      onError={(err) => console.warn("[LiveKit] Room notice:", err)}
      style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", height: "100%" }}>
      <SusrutaVideoRoom role="admin" onLeave={onLeave} />
    </LiveKitRoom>
  );
}

// ── Standalone Guest Call Page ─────────────────────────────────
export function GuestCallPage({ apptId }: { apptId: number }) {
  const guestName = useRef("Guest");
  const [step, setStep] = useState<"loading" | "waiting" | "joining" | "call" | "ended">("loading");
  const [creds, setCreds] = useState<CallCredentials | null>(null);
  const [error, setError] = useState("");
  // Permission: null = not asked, true = granted, false = denied
  const [permStatus, setPermStatus] = useState<null | "granted" | "denied" | "unavailable">(null);
  const [permAsking, setPermAsking] = useState(false);

  // On mount: fetch status + patient name, then go straight to waiting/joining
  useEffect(() => {
    fetch(`${BASE}/api/guest/status/${apptId}`)
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) { setError("This appointment link is not valid."); setStep("waiting"); return; }
        if (data.patientFirstName) guestName.current = `${data.patientFirstName}'s Guest`;
        if (data.joinEnabled) setStep("joining"); else setStep("waiting");
      })
      .catch(() => { setError("Could not connect. Check your internet."); setStep("waiting"); });
  }, [apptId]);

  // SSE subscription while waiting
  useEffect(() => {
    if (step !== "waiting") return;
    const es = new EventSource(`${BASE}/api/guest/sse/${apptId}`);
    es.addEventListener("join_enabled", () => { es.close(); setStep("joining"); });
    es.addEventListener("session_ended", () => { es.close(); setStep("ended"); });
    return () => es.close();
  }, [step, apptId]);

  // Fetch token when step becomes "joining"
  useEffect(() => {
    if (step !== "joining") return;
    let cancelled = false;
    (async () => {
      await new Promise(r => setTimeout(r, 800));
      if (cancelled) return;
      try {
        const c = await fetchGuestToken(apptId, guestName.current);
        if (!cancelled) { setCreds(c); setStep("call"); }
      } catch (e: any) {
        if (!cancelled) { setError(e.message || "Could not join call"); setStep("waiting"); }
      }
    })();
    return () => { cancelled = true; };
  }, [step, apptId]);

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
    fetch(`${BASE}/api/guest/permissions/${apptId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: guestName.current, camera: cam, mic }),
    }).catch(() => {});
  }

  // ── Renders ──────────────────────────────────────────────────

  if (step === "ended") {
    return (
      <div className="min-h-screen bg-[#111] flex items-center justify-center p-4">
        <div className="text-center text-white">
          <CheckCircle2 size={48} className="text-emerald-400 mx-auto mb-4" />
          <p className="text-xl font-bold">Consultation Ended</p>
          <p className="text-white/40 mt-2">Thank you for joining. You may close this window.</p>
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
          onDisconnected={() => setStep("ended")}
          onError={(err) => console.warn("[LiveKit] Room notice:", err)}
          style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", height: "100%" }}>
          <SusrutaVideoRoom role="guest" onLeave={() => setStep("ended")} apptId={apptId} title="Consultation with Dr. P. Murali Krishna" />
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
        <h1 className="text-xl font-bold text-gray-900 mb-1">Susruta Hospital</h1>
        <p className="text-sm text-gray-500 mb-6">Video Consultation — Waiting Room</p>

        {/* Status indicator */}
        <div className="flex items-center justify-center gap-2.5 py-3.5 bg-blue-50 rounded-xl border border-blue-100 mb-5">
          <Loader2 size={16} className={cn("text-blue-500 shrink-0", step !== "loading" && "animate-spin")} />
          <span className="text-sm text-blue-700 font-medium">
            {step === "loading" ? "Connecting…"
              : step === "joining" ? "Joining call…"
              : "Waiting for doctor…"}
          </span>
        </div>

        {/* Camera / mic permission prompt */}
        {permStatus === null && step !== "loading" && (
          <button onClick={handleAllowAccess} disabled={permAsking}
            className="w-full flex items-center justify-center gap-2 py-3 bg-[#1a3d2b] hover:bg-[#15322a] disabled:opacity-60 text-white font-semibold rounded-xl transition-colors text-sm mb-3">
            {permAsking
              ? <><Loader2 size={15} className="animate-spin" /> Opening…</>
              : <><Video size={15} /> Allow Camera &amp; Microphone</>}
          </button>
        )}
        {permStatus === "granted" && (
          <div className="flex items-center justify-center gap-2 py-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-sm text-emerald-700 font-medium mb-3">
            <CheckCircle2 size={15} /> Camera &amp; Microphone ready
          </div>
        )}
        {permStatus === "denied" && (
          <div className="flex items-start gap-2 py-2.5 px-3 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-800 text-left mb-3">
            <VideoOff size={15} className="shrink-0 mt-0.5" /> Access was denied. Others may not see or hear you.
          </div>
        )}
        {permStatus === "unavailable" && (
          <div className="flex items-start gap-2 py-2.5 px-3 bg-gray-50 border border-gray-200 rounded-xl text-sm text-gray-600 text-left mb-3">
            <VideoOff size={15} className="shrink-0 mt-0.5" /> No camera or microphone found. You can still listen.
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-xl px-3 py-2.5 text-sm text-red-700 text-left">
            <AlertCircle size={14} className="shrink-0" /> {error}
          </div>
        )}

        <p className="text-[11px] text-gray-400 mt-5">Susruta Hospital · Do not close this tab</p>
      </div>
    </div>
  );
}
