import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  X, ChevronLeft, ChevronRight, Columns2,
  Download, Loader2, Printer,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ViewerDocument } from "./types";
import { DocumentThumbnailStrip } from "./DocumentThumbnailStrip";
import { DocumentPreviewPane, PreviewPaneHandle } from "./DocumentPreviewPane";
import { DocumentComparisonView } from "./DocumentComparisonView";
import { printViewerDocument } from "./print-document";

interface DocumentViewerProps {
  documents: ViewerDocument[];
  initialDocId: string;
  onClose: () => void;
  onDownload: (doc: ViewerDocument) => Promise<void> | void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
}

export function DocumentViewer({
  documents,
  initialDocId,
  onClose,
  onDownload,
  isExpanded = false,
  onToggleExpand,
}: DocumentViewerProps) {
  usePatientLanguage();
  const safeDocs = documents.length > 0 ? documents : [];
  const initialIndex = Math.max(
    0,
    safeDocs.findIndex((d) => d.id === initialDocId)
  );

  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const [compareMode, setCompareMode] = useState(false);
  const [compareBIndex, setCompareBIndex] = useState(() =>
    safeDocs.length > 1 ? (initialIndex === 0 ? 1 : 0) : 0
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const primaryPaneRef = useRef<PreviewPaneHandle | null>(null);

  const activeDoc = safeDocs[activeIndex] || safeDocs[0];
  const compareDocB = safeDocs[compareBIndex] || safeDocs[0];

  // Prefetch adjacent documents into browser cache for instant switching
  useEffect(() => {
    if (safeDocs.length <= 1) return;
    const neighbors = [safeDocs[activeIndex + 1], safeDocs[activeIndex - 1]].filter(Boolean);
    const controller = new AbortController();
    for (const n of neighbors) {
      if (n?.url) {
        fetch(n.url, { credentials: "include", signal: controller.signal }).catch(() => {});
      }
    }
    return () => controller.abort();
  }, [activeIndex, safeDocs]);

  // Sync activeIndex and reset compareMode when documents or initialDocId changes
  useEffect(() => {
    setCompareMode(false);
    const idx = safeDocs.findIndex((d) => d.id === initialDocId);
    const targetIdx = idx >= 0 ? idx : 0;
    setActiveIndex(targetIdx);
    if (safeDocs.length > 1) {
      setCompareBIndex(targetIdx === 0 ? 1 : 0);
    } else {
      setCompareBIndex(0);
    }
  }, [initialDocId, safeDocs]);

  // Lock background page scroll only on mobile overlay
  useEffect(() => {
    if (typeof window !== "undefined" && window.innerWidth >= 768) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (onToggleExpand) {
      onToggleExpand();
      return;
    }
    if (!document.fullscreenElement && rootRef.current) {
      rootRef.current.requestFullscreen().catch(() => {});
    } else if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [onToggleExpand]);

  const goPrev = useCallback(() => {
    setActiveIndex((i) => (i > 0 ? i - 1 : i));
  }, []);

  const goNext = useCallback(() => {
    setActiveIndex((i) => (i < safeDocs.length - 1 ? i + 1 : i));
  }, [safeDocs.length]);

  const toggleCompare = useCallback(() => {
    if (safeDocs.length < 2) return;
    setCompareMode((prev) => {
      const next = !prev;
      if (next && compareBIndex === activeIndex) {
        setCompareBIndex(activeIndex === safeDocs.length - 1 ? activeIndex - 1 : activeIndex + 1);
      }
      return next;
    });
  }, [safeDocs.length, compareBIndex, activeIndex]);

  const handleDownload = useCallback(
    async (targetDoc?: ViewerDocument) => {
      const docToDownload = targetDoc || activeDoc;
      if (!docToDownload || isDownloading) return;
      setIsDownloading(true);
      try {
        await onDownload(docToDownload);
      } finally {
        setIsDownloading(false);
      }
    },
    [activeDoc, isDownloading, onDownload]
  );

  const handlePrint = useCallback(
    async (targetDoc?: ViewerDocument) => {
      const docToPrint = targetDoc || activeDoc;
      if (!docToPrint || isPrinting) return;
      setIsPrinting(true);
      try {
        await printViewerDocument(docToPrint);
      } catch (err) {
        console.error("[DocumentViewer] Print failed:", err);
      } finally {
        setIsPrinting(false);
      }
    },
    [activeDoc, isPrinting]
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "Escape") {
        if (document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        } else {
          onClose();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowUp") {
        if (!compareMode) {
          e.preventDefault();
          primaryPaneRef.current?.prevPage();
        }
      } else if (e.key === "ArrowDown") {
        if (!compareMode) {
          e.preventDefault();
          primaryPaneRef.current?.nextPage();
        }
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        primaryPaneRef.current?.zoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        primaryPaneRef.current?.zoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        primaryPaneRef.current?.fitToScreen();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        primaryPaneRef.current?.rotate();
      } else if (e.key === "c" || e.key === "C") {
        if (safeDocs.length >= 2) {
          e.preventDefault();
          toggleCompare();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, goPrev, goNext, toggleCompare, safeDocs.length, compareMode]);

  if (!activeDoc) return null;

  return (
    <div
      ref={rootRef}
      className={cn(
        "bg-white flex flex-col overflow-hidden",
        isExpanded
          ? "fixed inset-0 z-[150]"
          : "fixed inset-0 z-[150] md:static md:z-auto md:inset-auto md:w-full md:h-full"
      )}
    >
      {/* A. Top Header */}
      <header className="shrink-0 bg-white border-b border-gray-200 px-3 sm:px-5 py-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            title={pt("documents.close_viewer_esc")}
            className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-100 transition-colors cursor-pointer shrink-0"
          >
            <X size={18} />
          </button>

          <div className="min-w-0">
            <h2 className="text-sm font-bold text-[#1E293B] truncate">
              {compareMode && compareDocB ? compareDocB.name : activeDoc.name}
            </h2>
            <p className="text-[11px] text-[#64748B] font-medium truncate">{pt("documents.document")}{" "}{(compareMode ? compareBIndex : activeIndex) + 1}{" "}{pt("documents.of")}{" "}{safeDocs.length}
              {compareMode ? pt("documents.slot_b") : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={goPrev}
            disabled={activeIndex <= 0}
            title={pt("documents.previous_document")}
            className="p-1.5 rounded-lg border border-transparent hover:bg-gray-100 text-gray-600 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <ChevronLeft size={16} />
          </button>

          <button
            type="button"
            onClick={goNext}
            disabled={activeIndex >= safeDocs.length - 1}
            title={pt("documents.next_document")}
            className="p-1.5 rounded-lg border border-transparent hover:bg-gray-100 text-gray-600 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <ChevronRight size={16} />
          </button>

          <button
            type="button"
            onClick={() => handlePrint(activeDoc)}
            disabled={isPrinting}
            title={pt("documents.print_document")}
            aria-label={pt("documents.print_document")}
            className="p-1.5 rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isPrinting ? (
              <Loader2 size={15} className="animate-spin text-[#D95B2F]" />
            ) : (
              <Printer size={15} />
            )}
          </button>

          {safeDocs.length >= 2 && (
            <button
              type="button"
              onClick={toggleCompare}
              title={pt("documents.toggle_side_by_side_comparison_c")}
              className={cn(
                "inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer",
                compareMode
                  ? "bg-[#FDF2EE] border-[#D95B2F]/40 text-[#D95B2F]"
                  : "bg-white border-gray-200 text-gray-700 hover:bg-gray-50"
              )}
            >
              <Columns2 size={14} />
              <span className="hidden sm:inline">{pt("documents.compare")}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => handleDownload(activeDoc)}
            disabled={isDownloading}
            title={pt("documents.download_document_2")}
            className="p-1.5 rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors cursor-pointer"
          >
            {isDownloading ? (
              <Loader2 size={15} className="animate-spin text-[#D95B2F]" />
            ) : (
              <Download size={15} />
            )}
          </button>
        </div>
      </header>

      {/* B. Document Thumbnail Strip */}
      <DocumentThumbnailStrip
        documents={safeDocs}
        activeId={activeDoc.id}
        compareMode={compareMode}
        compareBId={compareDocB?.id ?? null}
        onSelect={(doc) => {
          const idx = safeDocs.findIndex((d) => d.id === doc.id);
          if (idx >= 0) {
            if (compareMode) {
              setCompareBIndex(idx);
            } else {
              setActiveIndex(idx);
            }
          }
        }}
      />

      {/* C & D. Toolbar + Main Preview / Side-by-Side Comparison */}
      {compareMode && compareDocB ? (
        <DocumentComparisonView
          documents={safeDocs}
          docA={activeDoc}
          docB={compareDocB}
          onChangeDocA={(doc) => {
            const idx = safeDocs.findIndex((d) => d.id === doc.id);
            if (idx >= 0) setActiveIndex(idx);
          }}
          onChangeDocB={(doc) => {
            const idx = safeDocs.findIndex((d) => d.id === doc.id);
            if (idx >= 0) setCompareBIndex(idx);
          }}
          onCloseCompare={() => setCompareMode(false)}
          onDownload={handleDownload}
          primaryPaneRef={primaryPaneRef}
        />
      ) : (
        <DocumentPreviewPane
          doc={activeDoc}
          onDownload={handleDownload}
          paneRef={primaryPaneRef}
        />
      )}

      {/* Bottom Keyboard Shortcuts Hint Bar */}
      <footer className="hidden sm:flex shrink-0 bg-white border-t border-gray-200 px-4 py-1.5 items-center gap-4 text-[11px] text-gray-500 overflow-x-auto whitespace-nowrap">
        <span className="shrink-0 whitespace-nowrap"><kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">←</kbd> <kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">→</kbd>{" "}{pt("documents.switch_document")}</span>
        <span className="shrink-0 whitespace-nowrap"><kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">+</kbd> <kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">-</kbd>{" "}{pt("documents.zoom")}</span>
        <span className="shrink-0 whitespace-nowrap"><kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">0</kbd>{" "}{pt("documents.fit_2")}</span>
        <span className="shrink-0 whitespace-nowrap"><kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">R</kbd>{" "}{pt("documents.rotate")}</span>
        {safeDocs.length >= 2 && (
          <span className="shrink-0 whitespace-nowrap"><kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">C</kbd>{" "}{pt("documents.compare_2")}</span>
        )}
        <span className="shrink-0 whitespace-nowrap"><kbd className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-mono text-[10px]">Esc</kbd>{" "}{pt("documents.close")}</span>
        {compareMode && <span className="text-gray-400 shrink-0 whitespace-nowrap">{pt("documents.drag_the_divider_to_resize")}</span>}
      </footer>
    </div>
  );
}
