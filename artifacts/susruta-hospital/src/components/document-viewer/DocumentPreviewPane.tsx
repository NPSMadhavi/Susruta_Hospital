import { pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";
import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ZoomIn,
  ZoomOut,
  Maximize,
  RotateCw,
  ChevronUp,
  ChevronDown,
  PanelLeft,
  Loader2,
  AlertCircle,
  Download,
  RefreshCw,
  FileText,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ViewerDocument, isViewerImage, isViewerPdf } from "./types";
import { PdfCanvasPage, PdfPageSidebar, usePdfDocument } from "./PdfPageCanvas";

export interface PreviewPaneHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fitToScreen: () => void;
  rotate: () => void;
  prevPage: () => void;
  nextPage: () => void;
}

interface DocumentPreviewPaneProps {
  doc: ViewerDocument;
  onDownload?: (doc: ViewerDocument) => void;
  compactToolbar?: boolean;
  paneRef?: React.Ref<PreviewPaneHandle>;
}

const ZOOM_STEPS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0] as const;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;

export function DocumentPreviewPane({
  doc,
  onDownload,
  compactToolbar = false,
  paneRef,
}: DocumentPreviewPaneProps) {
  usePatientLanguage();
  const isLocalObjectUrl = doc.url.startsWith("blob:") || doc.url.startsWith("data:");
  const [resolvedContentType, setResolvedContentType] = useState<string | null>(null);
  const [detectingType, setDetectingType] = useState(!isLocalObjectUrl && Boolean(doc.url));
  const [probeError, setProbeError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  // Probe actual MIME type from server headers so files without extensions (or misnamed files) render properly
  useEffect(() => {
    if (!doc.url || doc.url.startsWith("blob:") || doc.url.startsWith("data:")) {
      setResolvedContentType(null);
      setDetectingType(false);
      setProbeError(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setDetectingType(true);
    setProbeError(null);
    setResolvedContentType(null);

    fetch(doc.url, { method: "HEAD", credentials: "include", signal: controller.signal })
      .then((res) => {
        if (cancelled) return;
        if (!res.ok) {
          setProbeError("Unable to load document. The file may be missing or inaccessible.");
          setDetectingType(false);
          return;
        }
        const ct = res.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
        if (ct && (ct === "application/pdf" || ct.startsWith("image/"))) {
          setResolvedContentType(ct);
        }
        setDetectingType(false);
      })
      .catch((err) => {
        if (cancelled || err?.name === "AbortError") return;
        // Fall back to doc.contentType / extension if HEAD is blocked (e.g. cross-origin)
        setDetectingType(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [doc.id, doc.url, retryKey]);

  const effectiveDoc = resolvedContentType
    ? { ...doc, contentType: resolvedContentType }
    : doc;
  const isPdf = !detectingType && !probeError && isViewerPdf(effectiveDoc);
  const isImg = !detectingType && !probeError && isViewerImage(effectiveDoc);

  const [zoom, setZoom] = useState<number>(1.0);
  const [rotation, setRotation] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [showSidebar, setShowSidebar] = useState(!compactToolbar);
  const [imgLoading, setImgLoading] = useState(isImg);
  const [imgError, setImgError] = useState(false);
  const [imgNatural, setImgNatural] = useState<{ w: number; h: number } | null>(null);
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({ w: 600, h: 600 });

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const pendingScrollRatioYRef = useRef<number | null>(null);
  const resetScrollOnNextLayoutRef = useRef(false);
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const programmaticScrollUntilRef = useRef(0);

  const { pages, numPages, loading: pdfLoading, error: pdfError } = usePdfDocument(
    isPdf ? doc.url : null,
    retryKey
  );

  // Reset per-document state on document change (Default zoom = 100%)
  useEffect(() => {
    setZoom(1.0);
    setRotation(0);
    setCurrentPage(1);
    setImgError(false);
    setImgNatural(null);
    pendingScrollRatioYRef.current = null;
    resetScrollOnNextLayoutRef.current = true;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      scrollRef.current.scrollLeft = 0;
    }

    if (isImg && imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setImgLoading(false);
      setImgNatural({
        w: imgRef.current.naturalWidth,
        h: imgRef.current.naturalHeight,
      });
    } else {
      setImgLoading(isImg);
    }
  }, [doc.id, doc.url, isImg]);

  // Track available viewer dimensions on panel or window resize
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateSize = () => {
      setContainerSize({
        w: Math.max(160, el.clientWidth - 32),
        h: Math.max(160, el.clientHeight - 32),
      });
    };
    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute uniform scale so document never exceeds available width (zero horizontal scroll)
  const isRot90 = rotation % 180 !== 0;
  let docBaseW = 600;
  let docBaseH = 800;
  if (isPdf && pages.length > 0) {
    docBaseW = isRot90 ? pages[0].baseHeight : pages[0].baseWidth;
    docBaseH = isRot90 ? pages[0].baseWidth : pages[0].baseHeight;
  } else if (isImg && imgNatural) {
    docBaseW = isRot90 ? imgNatural.h : imgNatural.w;
    docBaseH = isRot90 ? imgNatural.w : imgNatural.h;
  }

  const fitScale = Math.min(containerSize.w / docBaseW, containerSize.h / docBaseH);
  const maxWidthScale = containerSize.w / docBaseW;
  const effectiveScale = Math.max(0.1, Math.min(maxWidthScale, fitScale * zoom));

  const captureVerticalFocalPoint = useCallback(() => {
    const el = scrollRef.current;
    if (!el || el.scrollHeight <= 0) return;
    pendingScrollRatioYRef.current = (el.scrollTop + el.clientHeight / 2) / el.scrollHeight;
  }, []);

  const fitToScreen = useCallback(() => {
    resetScrollOnNextLayoutRef.current = true;
    pendingScrollRatioYRef.current = null;
    setZoom(1.0);
  }, []);

  const zoomIn = useCallback(() => {
    captureVerticalFocalPoint();
    setZoom((z) => {
      const next = ZOOM_STEPS.find((s) => s > z + 0.001);
      return next ?? MAX_ZOOM;
    });
  }, [captureVerticalFocalPoint]);

  const zoomOut = useCallback(() => {
    captureVerticalFocalPoint();
    setZoom((z) => {
      for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
        if (ZOOM_STEPS[i] < z - 0.001) return ZOOM_STEPS[i];
      }
      return MIN_ZOOM;
    });
  }, [captureVerticalFocalPoint]);

  const rotate = useCallback(() => {
    captureVerticalFocalPoint();
    setRotation((r) => (r + 90) % 360);
  }, [captureVerticalFocalPoint]);

  const registerPageRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(pageNum, el);
    else pageRefs.current.delete(pageNum);
  }, []);

  const scrollToPage = useCallback(
    (pageNum: number) => {
      if (!isPdf || !numPages) return;
      const clamped = Math.max(1, Math.min(numPages, pageNum));
      programmaticScrollUntilRef.current = Date.now() + 450;
      currentPageRef.current = clamped;
      setCurrentPage(clamped);
      const el = pageRefs.current.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    [isPdf, numPages]
  );

  const prevPage = useCallback(() => {
    if (!isPdf || numPages <= 1) return;
    if (currentPageRef.current > 1) {
      scrollToPage(currentPageRef.current - 1);
    }
  }, [isPdf, numPages, scrollToPage]);

  const nextPage = useCallback(() => {
    if (!isPdf || numPages <= 1) return;
    if (currentPageRef.current < numPages) {
      scrollToPage(currentPageRef.current + 1);
    }
  }, [isPdf, numPages, scrollToPage]);

  useImperativeHandle(paneRef, () => ({ zoomIn, zoomOut, fitToScreen, rotate, prevPage, nextPage }), [
    zoomIn,
    zoomOut,
    fitToScreen,
    rotate,
    prevPage,
    nextPage,
  ]);

  // Clamp and restore vertical scroll position synchronously after zoom/rotation/resize
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    el.scrollLeft = 0;

    if (resetScrollOnNextLayoutRef.current) {
      resetScrollOnNextLayoutRef.current = false;
      el.scrollTop = 0;
      return;
    }

    const maxT = Math.max(0, el.scrollHeight - el.clientHeight);
    const ratioY = pendingScrollRatioYRef.current;
    if (ratioY !== null) {
      pendingScrollRatioYRef.current = null;
      const nextT = ratioY * el.scrollHeight - el.clientHeight / 2;
      el.scrollTop = Math.max(0, Math.min(maxT, nextT));
    } else if (el.scrollTop > maxT) {
      el.scrollTop = maxT;
    }
  }, [zoom, rotation, containerSize.w, containerSize.h, pages.length, imgNatural]);

  // Track visible page while scrolling
  useEffect(() => {
    if (!isPdf || pages.length <= 1 || !scrollRef.current) return;
    const root = scrollRef.current;

    const observer = new IntersectionObserver(
      (entries) => {
        if (Date.now() < programmaticScrollUntilRef.current) return;
        let bestPage = currentPageRef.current;
        let bestRatio = 0;
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio > bestRatio) {
            const num = Number((entry.target as HTMLElement).dataset.pageNum);
            if (!isNaN(num)) {
              bestRatio = entry.intersectionRatio;
              bestPage = num;
            }
          }
        }
        if (bestRatio > 0) {
          setCurrentPage(bestPage);
        }
      },
      { root, threshold: [0.25, 0.5, 0.75] }
    );

    for (const el of pageRefs.current.values()) {
      observer.observe(el);
    }

    return () => observer.disconnect();
  }, [isPdf, pages]);

  const zoomPercent = Math.round(zoom * 100);

  // Compute rendered image dimensions (never exceeding containerSize.w, aspect ratio preserved)
  const imgW = imgNatural ? Math.max(1, Math.round(imgNatural.w * effectiveScale)) : undefined;
  const imgH = imgNatural ? Math.max(1, Math.round(imgNatural.h * effectiveScale)) : undefined;
  const imgBoxW = imgW && imgH ? (isRot90 ? imgH : imgW) : undefined;
  const imgBoxH = imgW && imgH ? (isRot90 ? imgW : imgH) : undefined;

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#22272e] overflow-hidden">
      {/* Compact Toolbar */}
      <div className="shrink-0 bg-white border-b border-gray-200 px-3 sm:px-4 py-1.5 flex flex-nowrap items-center justify-between gap-2 text-gray-700 overflow-x-auto whitespace-nowrap">
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {isPdf && (
            <button
              type="button"
              onClick={() => setShowSidebar((v) => !v)}
              title={showSidebar ? pt("documents.hide_page_thumbnails") : pt("documents.show_page_thumbnails")}
              className={cn(
                "p-1.5 rounded-lg border transition-colors cursor-pointer mr-1",
                showSidebar
                  ? "bg-[#FDF2EE] border-[#D95B2F]/40 text-[#D95B2F]"
                  : "border-transparent hover:bg-gray-100 text-gray-600"
              )}
            >
              <PanelLeft size={16} />
            </button>
          )}

          <button
            type="button"
            onClick={zoomOut}
            disabled={zoom <= MIN_ZOOM}
            title={pt("documents.zoom_out")}
            className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <ZoomOut size={16} />
          </button>

          <span className="min-w-[46px] text-center text-xs font-semibold text-gray-700 tabular-nums">
            {zoomPercent}%
          </span>

          <button
            type="button"
            onClick={zoomIn}
            disabled={zoom >= MAX_ZOOM}
            title={pt("documents.zoom_in")}
            className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <ZoomIn size={16} />
          </button>

          <button
            type="button"
            onClick={fitToScreen}
            title={pt("documents.fit_to_screen_0")}
            className={cn(
              "inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer",
              zoom === 1.0
                ? "bg-[#FDF2EE] text-[#D95B2F]"
                : "hover:bg-gray-100 text-gray-700"
            )}
          >
            <Maximize size={13} />
            {!compactToolbar && <span>{pt("documents.fit")}</span>}
          </button>

          <button
            type="button"
            onClick={rotate}
            title={pt("documents.rotate_90_r")}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors cursor-pointer"
          >
            <RotateCw size={15} />
          </button>
        </div>

        {isPdf && numPages > 0 && (
          <div className="flex items-center gap-1 text-xs font-semibold text-gray-700 shrink-0">
            <button
              type="button"
              onClick={() => scrollToPage(currentPage - 1)}
              disabled={currentPage <= 1}
              title={pt("documents.previous_page")}
              className="p-1 rounded-lg hover:bg-gray-100 disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ChevronUp size={15} />
            </button>
            <span className="px-1.5 tabular-nums">
              {currentPage} / {numPages}
            </span>
            <button
              type="button"
              onClick={() => scrollToPage(currentPage + 1)}
              disabled={currentPage >= numPages}
              title={pt("documents.next_page")}
              className="p-1 rounded-lg hover:bg-gray-100 disabled:opacity-35 transition-colors cursor-pointer"
            >
              <ChevronDown size={15} />
            </button>
          </div>
        )}
      </div>

      {/* Preview Body: Collapsible Page Sidebar + Dark Document Canvas (vertical scroll only) */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {isPdf && showSidebar && pages.length > 0 && (
          <PdfPageSidebar
            pages={pages}
            currentPage={currentPage}
            onSelectPage={scrollToPage}
          />
        )}

        <div ref={scrollRef} className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden p-4">
          {detectingType ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 text-gray-300">
              <Loader2 size={28} className="animate-spin text-[#D95B2F]" />
              <p className="text-xs font-medium">{pt("documents.loading_document")}</p>
            </div>
          ) : probeError ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-center max-w-sm mx-auto">
              <AlertCircle size={30} className="text-red-400" />
              <p className="text-sm font-medium text-gray-200">{patientText(probeError)}</p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryKey((k) => k + 1)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw size={13} />{" "}{pt("portal.retry")}</button>
                {onDownload && (
                  <button
                    type="button"
                    onClick={() => onDownload(doc)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D95B2F] hover:bg-[#c84d23] text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Download size={13} />{" "}{pt("portal.download")}</button>
                )}
              </div>
            </div>
          ) : isPdf ? (
            pdfLoading ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 text-gray-300">
                <Loader2 size={28} className="animate-spin text-[#D95B2F]" />
                <p className="text-xs font-medium">{pt("documents.loading_pdf_document")}</p>
              </div>
            ) : pdfError ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-center max-w-sm mx-auto">
                <AlertCircle size={30} className="text-red-400" />
                <p className="text-sm font-medium text-gray-200">{patientText(pdfError)}</p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setRetryKey((k) => k + 1)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <RefreshCw size={13} />{" "}{pt("portal.retry")}</button>
                  {onDownload && (
                    <button
                      type="button"
                      onClick={() => onDownload(doc)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D95B2F] hover:bg-[#c84d23] text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Download size={13} />{" "}{pt("portal.download")}</button>
                  )}
                </div>
              </div>
            ) : (
              <div className="w-full min-h-full flex flex-col items-center gap-5 pb-6">
                {pages.map((p) => (
                  <PdfCanvasPage
                    key={p.pageNum}
                    page={p.page}
                    pageNum={p.pageNum}
                    baseWidth={p.baseWidth}
                    baseHeight={p.baseHeight}
                    scale={effectiveScale}
                    rotation={rotation}
                    onRegisterRef={registerPageRef}
                  />
                ))}
              </div>
            )
          ) : isImg ? (
            imgError ? (
              <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-center max-w-sm mx-auto">
                <AlertCircle size={30} className="text-red-400" />
                <p className="text-sm font-medium text-gray-200">{pt("documents.unable_to_load_image_preview")}</p>
                <button
                  type="button"
                  onClick={() => {
                    setImgError(false);
                    setImgLoading(true);
                    setRetryKey((k) => k + 1);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw size={13} />{" "}{pt("portal.retry")}</button>
              </div>
            ) : (
              <div className="w-full min-h-full flex items-center justify-center relative">
                {imgLoading && (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <Loader2 size={28} className="animate-spin text-[#D95B2F]" />
                  </div>
                )}
                <div
                  style={
                    imgBoxW && imgBoxH
                      ? { width: imgBoxW, height: imgBoxH }
                      : undefined
                  }
                  className="relative flex items-center justify-center shrink-0 max-w-full"
                >
                  <img
                    ref={imgRef}
                    key={`${doc.url}-${retryKey}`}
                    src={doc.url}
                    alt={doc.name}
                    decoding="async"
                    fetchPriority="high"
                    onLoad={(e) => {
                      setImgLoading(false);
                      setImgNatural({
                        w: e.currentTarget.naturalWidth,
                        h: e.currentTarget.naturalHeight,
                      });
                    }}
                    onError={() => {
                      setImgLoading(false);
                      setImgError(true);
                    }}
                    style={
                      imgW && imgH
                        ? {
                            width: imgW,
                            height: imgH,
                            maxWidth: "none",
                            maxHeight: "none",
                            transform: rotation ? `rotate(${rotation}deg)` : undefined,
                          }
                        : {
                            maxWidth: "100%",
                            maxHeight: "100%",
                          }
                    }
                    className={cn(
                      "block rounded-sm shadow-[0_6px_28px_rgba(0,0,0,0.4)] select-none shrink-0",
                      imgLoading ? "opacity-0" : "opacity-100"
                    )}
                  />
                </div>
              </div>
            )
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-center max-w-sm mx-auto">
              <FileText size={32} className="text-gray-400" />
              <p className="text-sm font-medium text-gray-200">{pt("documents.inline_preview_is_not_supported_for_this_file_format")}</p>
              {onDownload && (
                <button
                  type="button"
                  onClick={() => onDownload(doc)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#D95B2F] hover:bg-[#c84d23] text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Download size={14} />{" "}{pt("documents.download_document")}</button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
