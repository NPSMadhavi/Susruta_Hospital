import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import React, { useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import { getSafeCanvasPixelRatio } from "@/hooks/use-document-zoom-pan";
import { cn } from "@/lib/utils";

if (typeof (Promise as any).withResolvers === "undefined") {
  (Promise as any).withResolvers = function () {
    let resolve: any, reject: any;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

if (typeof window !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
}

export interface LoadedPdfPage {
  pageNum: number;
  page: any;
  baseWidth: number;
  baseHeight: number;
}

const PDF_CACHE_LIMIT = 15;
const pdfBytesCache = new Map<string, Uint8Array>();

function setCachedPdfBytes(url: string, bytes: Uint8Array) {
  if (pdfBytesCache.has(url)) {
    pdfBytesCache.delete(url);
  } else if (pdfBytesCache.size >= PDF_CACHE_LIMIT) {
    const oldestKey = pdfBytesCache.keys().next().value;
    if (oldestKey) pdfBytesCache.delete(oldestKey);
  }
  pdfBytesCache.set(url, bytes);
}

export function usePdfDocument(url: string | null, retryKey: number = 0) {
  const [pages, setPages] = useState<LoadedPdfPage[]>([]);
  const [loading, setLoading] = useState(Boolean(url));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!url) {
      setPages([]);
      setLoading(false);
      setError(null);
      return;
    }

    if (retryKey > 0) {
      pdfBytesCache.delete(url);
    }

    let active = true;
    let loadingTask: any = null;
    const abortController = new AbortController();
    setLoading(true);
    setError(null);
    setPages([]);

    const loadFromBytes = async (bytes: Uint8Array) => {
      if (!active) return;
      // Pass a copy so PDF.js worker transfer does not detach the cached buffer
      loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
      const pdf = await loadingTask.promise;
      if (!active) return;

      const total = pdf.numPages;
      if (total === 0) {
        setPages([]);
        setLoading(false);
        return;
      }

      const firstPage = await pdf.getPage(1);
      if (!active) return;
      const firstVp = firstPage.getViewport({ scale: 1 });
      const firstItem: LoadedPdfPage = {
        pageNum: 1,
        page: firstPage,
        baseWidth: firstVp.width,
        baseHeight: firstVp.height,
      };
      setPages([firstItem]);
      setLoading(false);

      if (total === 1) return;

      const restPromises = Array.from({ length: total - 1 }, (_, idx) => {
        const pNum = idx + 2;
        return pdf.getPage(pNum).then((p: any) => {
          const vp = p.getViewport({ scale: 1 });
          return {
            pageNum: pNum,
            page: p,
            baseWidth: vp.width,
            baseHeight: vp.height,
          } as LoadedPdfPage;
        });
      });

      const restItems = await Promise.all(restPromises);
      if (!active) return;
      setPages([firstItem, ...restItems]);
    };

    const run = async () => {
      try {
        const cached = pdfBytesCache.get(url);
        if (cached) {
          await loadFromBytes(cached);
          return;
        }

        const res = await fetch(url, {
          credentials: "include",
          signal: abortController.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        if (!active) return;
        const bytes = new Uint8Array(buf);
        setCachedPdfBytes(url, bytes);
        await loadFromBytes(bytes);
      } catch (err: any) {
        if (!active || err?.name === "AbortError") return;
        console.error("[DocumentViewer] PDF loading error:", err);
        setError(pt("documents.unable_to_load_pdf_document_please_check_your_connection_or_download_the_file"));
        setLoading(false);
      }
    };

    run();

    return () => {
      active = false;
      abortController.abort();
      try {
        loadingTask?.destroy();
      } catch {}
    };
  }, [url, retryKey]);

  return { pages, numPages: pages.length, loading, error };
}

export function PdfCanvasPage({
  page,
  pageNum,
  baseWidth,
  baseHeight,
  scale,
  rotation,
  onRegisterRef,
}: {
  page: any;
  pageNum: number;
  baseWidth: number;
  baseHeight: number;
  scale: number;
  rotation: number;
  onRegisterRef?: (pageNum: number, el: HTMLDivElement | null) => void;
}) {
  usePatientLanguage();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<any>(null);

  const isRot90 = rotation % 180 !== 0;
  const cssWidth = Math.max(1, Math.round((isRot90 ? baseHeight : baseWidth) * scale));
  const cssHeight = Math.max(1, Math.round((isRot90 ? baseWidth : baseHeight) * scale));

  useEffect(() => {
    if (!page || !canvasRef.current) return;

    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {}
    }

    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const pixelRatio = getSafeCanvasPixelRatio(cssWidth, cssHeight);
    const viewport = page.getViewport({ scale: scale * pixelRatio, rotation });

    canvas.width = viewport.width;
    canvas.height = viewport.height;

    const task = page.render({ canvasContext: ctx, viewport });
    renderTaskRef.current = task;

    task.promise.catch((err: any) => {
      if (err?.name !== "RenderingCancelledException") {
        console.error("[DocumentViewer] PDF page render error:", err);
      }
    });

    return () => {
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
      }
    };
  }, [page, scale, rotation]);

  return (
    <div
      ref={(el) => onRegisterRef?.(pageNum, el)}
      data-page-num={pageNum}
      style={{ width: cssWidth, height: cssHeight }}
      className="bg-white shadow-[0_6px_28px_rgba(0,0,0,0.35)] rounded-xs overflow-hidden select-none shrink-0"
    >
      <canvas ref={canvasRef} className="block w-full h-full pointer-events-none" />
    </div>
  );
}

export function PdfPageSidebar({
  pages,
  currentPage,
  onSelectPage,
}: {
  pages: LoadedPdfPage[];
  currentPage: number;
  onSelectPage: (pageNum: number) => void;
}) {
  usePatientLanguage();
  return (
    <div className="w-28 sm:w-32 shrink-0 bg-[#181c22] border-r border-[#2d333b] overflow-y-auto p-2.5 space-y-3 select-none">
      {pages.map((p) => (
        <PdfSidebarThumb
          key={p.pageNum}
          item={p}
          active={currentPage === p.pageNum}
          onClick={() => onSelectPage(p.pageNum)}
        />
      ))}
    </div>
  );
}

function PdfSidebarThumb({
  item,
  active,
  onClick,
}: {
  item: LoadedPdfPage;
  active: boolean;
  onClick: () => void;
}) {
  usePatientLanguage();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (active && buttonRef.current) {
      buttonRef.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !item.page) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const targetWidth = 86;
    const thumbScale = targetWidth / item.baseWidth;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    const viewport = item.page.getViewport({ scale: thumbScale * pixelRatio });

    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = `${viewport.width / pixelRatio}px`;
    canvas.style.height = `${viewport.height / pixelRatio}px`;

    const task = item.page.render({ canvasContext: ctx, viewport });
    task.promise.catch(() => {});

    return () => {
      try {
        task.cancel();
      } catch {}
    };
  }, [item]);

  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "w-full flex flex-col items-center gap-1.5 p-1.5 rounded-lg transition-all cursor-pointer",
        active
          ? "bg-[#262c35] ring-2 ring-[#D95B2F]"
          : "hover:bg-[#22272e] opacity-80 hover:opacity-100"
      )}
    >
      <div className="bg-white rounded-xs overflow-hidden shadow-sm">
        <canvas ref={canvasRef} className="block pointer-events-none" />
      </div>
      <span
        className={cn(
          "text-[11px] font-semibold",
          active ? "text-[#f27e54]" : "text-gray-400"
        )}
      >
        {item.pageNum}
      </span>
    </button>
  );
}
