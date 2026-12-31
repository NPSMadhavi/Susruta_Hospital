import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export const DOC_MIN_ZOOM = 0.25;
export const DOC_MAX_ZOOM = 10.0;
export const DOC_ZOOM_STEPS = [
  0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.5, 8.0, 10.0,
] as const;

export function clampDocZoom(value: number): number {
  if (!Number.isFinite(value)) return 1.0;
  return Math.max(DOC_MIN_ZOOM, Math.min(DOC_MAX_ZOOM, Number(value.toFixed(3))));
}

/**
 * Cap backing canvas pixel area to stay safely below mobile/Safari canvas limits
 * while preserving crispness at normal and high zoom levels.
 */
export function getSafeCanvasPixelRatio(cssWidth: number, cssHeight: number): number {
  const baseRatio = typeof window !== "undefined" ? Math.max(window.devicePixelRatio || 1, 1.5) : 1.5;
  const maxPixels = 12_000_000;
  const area = Math.max(1, cssWidth * cssHeight);
  const maxRatioForArea = Math.sqrt(maxPixels / area);
  return Math.max(0.5, Math.min(baseRatio, maxRatioForArea));
}

interface UseDocumentZoomPanOptions {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  initialZoom?: number;
  layoutDeps?: unknown[];
}

export function useDocumentZoomPan({
  scrollRef,
  initialZoom = 1.0,
  layoutDeps = [],
}: UseDocumentZoomPanOptions) {
  const [zoom, setZoom] = useState<number>(initialZoom);
  const [isPanning, setIsPanning] = useState(false);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const pendingFocalRef = useRef<{
    ratioX: number;
    ratioY: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const resetScrollRef = useRef(false);

  const captureFocalPoint = useCallback(
    (clientX?: number, clientY?: number) => {
      const el = scrollRef.current;
      if (!el || el.scrollWidth <= 0 || el.scrollHeight <= 0) return;
      const rect = el.getBoundingClientRect();
      const offsetX = clientX !== undefined ? clientX - rect.left : el.clientWidth / 2;
      const offsetY = clientY !== undefined ? clientY - rect.top : el.clientHeight / 2;
      pendingFocalRef.current = {
        ratioX: (el.scrollLeft + offsetX) / el.scrollWidth,
        ratioY: (el.scrollTop + offsetY) / el.scrollHeight,
        offsetX,
        offsetY,
      };
    },
    [scrollRef]
  );

  const resetZoom = useCallback(() => {
    resetScrollRef.current = true;
    pendingFocalRef.current = null;
    setZoom(1.0);
  }, []);

  const zoomIn = useCallback(() => {
    captureFocalPoint();
    setZoom((z) => {
      const next = DOC_ZOOM_STEPS.find((s) => s > z + 0.001);
      return next ?? DOC_MAX_ZOOM;
    });
  }, [captureFocalPoint]);

  const zoomOut = useCallback(() => {
    captureFocalPoint();
    setZoom((z) => {
      for (let i = DOC_ZOOM_STEPS.length - 1; i >= 0; i--) {
        if (DOC_ZOOM_STEPS[i] < z - 0.001) return DOC_ZOOM_STEPS[i];
      }
      return DOC_MIN_ZOOM;
    });
  }, [captureFocalPoint]);

  const setZoomAtPoint = useCallback(
    (nextZoom: number, clientX?: number, clientY?: number) => {
      captureFocalPoint(clientX, clientY);
      setZoom(clampDocZoom(nextZoom));
    },
    [captureFocalPoint]
  );

  // Restore scroll focal point synchronously after zoom/layout changes
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (resetScrollRef.current) {
      resetScrollRef.current = false;
      el.scrollTop = 0;
      el.scrollLeft = 0;
      return;
    }

    const maxL = Math.max(0, el.scrollWidth - el.clientWidth);
    const maxT = Math.max(0, el.scrollHeight - el.clientHeight);
    const focal = pendingFocalRef.current;
    if (focal) {
      pendingFocalRef.current = null;
      const nextL = focal.ratioX * el.scrollWidth - focal.offsetX;
      const nextT = focal.ratioY * el.scrollHeight - focal.offsetY;
      el.scrollLeft = Math.max(0, Math.min(maxL, nextL));
      el.scrollTop = Math.max(0, Math.min(maxT, nextT));
    } else {
      if (el.scrollLeft > maxL) el.scrollLeft = maxL;
      if (el.scrollTop > maxT) el.scrollTop = maxT;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, ...layoutDeps]);

  // Desktop / trackpad Ctrl+Wheel (or Meta+Wheel) smooth zoom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0025);
      const next = clampDocZoom(zoomRef.current * factor);
      if (Math.abs(next - zoomRef.current) > 0.001) {
        setZoomAtPoint(next, e.clientX, e.clientY);
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [scrollRef, setZoomAtPoint]);

  // Mobile / tablet two-finger pinch-to-zoom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    let pinchStartDist = 0;
    let pinchStartZoom = 1.0;

    const getTouchDistance = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinchStartDist = getTouchDistance(e.touches[0], e.touches[1]);
        pinchStartZoom = zoomRef.current;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        e.preventDefault();
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        const next = clampDocZoom(pinchStartZoom * (dist / pinchStartDist));
        if (Math.abs(next - zoomRef.current) > 0.005) {
          setZoomAtPoint(next, midX, midY);
        }
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStartDist = 0;
      }
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: true });
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    el.addEventListener("touchend", handleTouchEnd, { passive: true });
    el.addEventListener("touchcancel", handleTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [scrollRef, setZoomAtPoint]);

  // Mouse drag-to-pan when zoomed/scrollable
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const canScroll = el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2;
      if (!canScroll) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startScrollLeft = el.scrollLeft;
      startScrollTop = el.scrollTop;
      setIsPanning(true);
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (!dragging) return;
      e.preventDefault();
      el.scrollLeft = startScrollLeft - (e.clientX - startX);
      el.scrollTop = startScrollTop - (e.clientY - startY);
    };

    const stopDragging = () => {
      if (!dragging) return;
      dragging = false;
      setIsPanning(false);
    };

    el.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", stopDragging);
    return () => {
      el.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", stopDragging);
    };
  }, [scrollRef]);

  return {
    zoom,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoom,
    captureFocalPoint,
    resetScrollRef,
    isPanning,
  };
}
