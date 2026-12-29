import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import React, { createContext, useContext, useState, useEffect, useRef, useCallback, lazy, Suspense } from "react";
import { useLocation } from "wouter";
import { cn } from "@/lib/utils";

const VideoCall = lazy(() => import("@/components/VideoCall").then((module) => ({ default: module.VideoCall })));

export interface ActiveCallConfig {
  apptId?: number;
  directCallId?: number;
  role: "doctor" | "patient" | "guest" | "admin";
  title?: string;
  patientName?: string;
  patientCode?: string | null;
  onCallEnded?: () => void;
}

interface ActiveCallContextType {
  activeCall: ActiveCallConfig | null;
  isCallActive: boolean;
  isCallMinimized: boolean;
  startCall: (config: ActiveCallConfig) => void;
  minimizeCall: () => void;
  maximizeCall: () => void;
  endCall: () => void;
}

const ActiveCallContext = createContext<ActiveCallContextType | null>(null);

export function useActiveCall() {
  const ctx = useContext(ActiveCallContext);
  if (!ctx) {
    throw new Error("useActiveCall must be used within an ActiveCallProvider");
  }
  return ctx;
}

export function ActiveCallProvider({ children }: { children: React.ReactNode }) {
  usePatientLanguage();
  const [activeCall, setActiveCall] = useState<ActiveCallConfig | null>(null);
  const [isCallMinimized, setIsCallMinimized] = useState(false);
  const [location] = useLocation();
  const prevLocationRef = useRef(location);
  const isEndingRef = useRef(false);
  const activeCallRef = useRef<ActiveCallConfig | null>(null);
  activeCallRef.current = activeCall;

  // Draggable minimized floating window state & refs
  const miniWrapperRef = useRef<HTMLDivElement | null>(null);
  const [miniPos, setMiniPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingMini, setIsDraggingMini] = useState(false);
  const miniDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressMiniClickRef = useRef(false);

  const clampMiniPosition = useCallback((x: number, y: number) => {
    const el = miniWrapperRef.current;
    if (!el || typeof window === "undefined") return { x, y };
    const edgePad = window.innerWidth < 640 ? 8 : 16;
    const maxX = Math.max(edgePad, window.innerWidth - el.offsetWidth - edgePad);
    const maxY = Math.max(edgePad, window.innerHeight - el.offsetHeight - edgePad);
    return {
      x: Math.min(Math.max(edgePad, x), maxX),
      y: Math.min(Math.max(edgePad, y), maxY),
    };
  }, []);

  useEffect(() => {
    if (!activeCall || !isCallMinimized) return;
    const handleReclamp = () => {
      setMiniPos((prev) => (prev ? clampMiniPosition(prev.x, prev.y) : prev));
    };
    window.addEventListener("resize", handleReclamp);
    window.addEventListener("orientationchange", handleReclamp);
    return () => {
      window.removeEventListener("resize", handleReclamp);
      window.removeEventListener("orientationchange", handleReclamp);
    };
  }, [activeCall, isCallMinimized, clampMiniPosition]);

  const handleMiniPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isCallMinimized) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const el = miniWrapperRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const originX = miniPos ? miniPos.x : rect.left;
    const originY = miniPos ? miniPos.y : rect.top;

    miniDragRef.current = {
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
  }, [isCallMinimized, miniPos]);

  const handleMiniPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = miniDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 6) {
      drag.moved = true;
      setIsDraggingMini(true);
    }
    if (drag.moved) {
      e.preventDefault();
      setMiniPos(clampMiniPosition(drag.originX + dx, drag.originY + dy));
    }
  }, [clampMiniPosition]);

  const handleMiniPointerUpOrCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = miniDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (drag.moved) {
      suppressMiniClickRef.current = true;
    }
    miniDragRef.current = null;
    setIsDraggingMini(false);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  }, []);

  const handleMiniClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressMiniClickRef.current) {
      suppressMiniClickRef.current = false;
      e.stopPropagation();
      e.preventDefault();
    }
  }, []);

  const startCall = useCallback((config: ActiveCallConfig) => {
    isEndingRef.current = false;
    setActiveCall(config);
    setIsCallMinimized(false);
    try {
      window.history.pushState({ videoCallActive: true }, "");
    } catch {}
  }, []);

  const minimizeCall = useCallback(() => {
    setIsCallMinimized(true);
  }, []);

  const maximizeCall = useCallback(() => {
    setIsCallMinimized(false);
  }, []);

  const endCall = useCallback(() => {
    if (isEndingRef.current) return;
    isEndingRef.current = true;
    const currentCall = activeCallRef.current;
    if (currentCall?.onCallEnded) {
      try {
        currentCall.onCallEnded();
      } catch (e) {
        console.error("[ActiveCall] Error in onCallEnded callback:", e);
      }
    }
    setActiveCall(null);
    setIsCallMinimized(false);
    setMiniPos(null);
  }, []);

  // Handle browser Back button (popstate):
  // When in full-screen call, Back minimizes the call instead of disconnecting WebRTC!
  useEffect(() => {
    if (!activeCall) return;

    const handlePopState = (e: PopStateEvent) => {
      if (!isCallMinimized) {
        // Intercept: minimize call into floating window
        setIsCallMinimized(true);
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [activeCall, isCallMinimized]);

  // Handle SPA route navigation:
  // If user navigates to another route while in full-screen call, minimize it to floating window
  useEffect(() => {
    if (activeCall && !isCallMinimized) {
      if (prevLocationRef.current !== location) {
        setIsCallMinimized(true);
      }
    }
    prevLocationRef.current = location;
  }, [location, activeCall, isCallMinimized]);

  return (
    <ActiveCallContext.Provider
      value={{
        activeCall,
        isCallActive: !!activeCall,
        isCallMinimized,
        startCall,
        minimizeCall,
        maximizeCall,
        endCall,
      }}
    >
      {children}

      {/* Persistent Video Call Session — stays mounted across route changes */}
      {activeCall && (
        <div
          ref={miniWrapperRef}
          onPointerDown={isCallMinimized ? handleMiniPointerDown : undefined}
          onPointerMove={isCallMinimized ? handleMiniPointerMove : undefined}
          onPointerUp={isCallMinimized ? handleMiniPointerUpOrCancel : undefined}
          onPointerCancel={isCallMinimized ? handleMiniPointerUpOrCancel : undefined}
          onClickCapture={isCallMinimized ? handleMiniClickCapture : undefined}
          style={
            isCallMinimized
              ? {
                  touchAction: "none",
                  ...(miniPos
                    ? { left: `${miniPos.x}px`, top: `${miniPos.y}px`, right: "auto", bottom: "auto" }
                    : {}),
                }
              : undefined
          }
          className={cn(
            isCallMinimized
              ? cn(
                  "fixed bottom-5 right-5 z-[250] w-64 sm:w-80 aspect-video rounded-none shadow-lg border bg-[#FAF9F6] overflow-hidden select-none",
                  isDraggingMini ? "cursor-grabbing border-emerald-500" : "cursor-grab border-[#E5E2DC]"
                )
              : "fixed inset-0 z-[200] bg-black flex flex-col animate-in fade-in duration-200 transition-all duration-300"
          )}
        >
          <Suspense fallback={<div className="min-h-screen bg-black" role="status" aria-label={pt("public.loading_call")} />}>
            <VideoCall
              apptId={activeCall.apptId}
              directCallId={activeCall.directCallId}
              role={activeCall.role}
              autoJoin
              title={activeCall.title}
              isMinimized={isCallMinimized}
              onMinimize={minimizeCall}
              onMaximize={maximizeCall}
              onCallEnded={endCall}
              className="w-full h-full rounded-none border-0"
            />
          </Suspense>
        </div>
      )}
    </ActiveCallContext.Provider>
  );
}
