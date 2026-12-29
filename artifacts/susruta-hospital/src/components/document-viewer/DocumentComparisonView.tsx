import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import React, { useRef, useState } from "react";
import { X } from "lucide-react";
import { ViewerDocument } from "./types";
import { DocumentPreviewPane, PreviewPaneHandle } from "./DocumentPreviewPane";

interface DocumentComparisonViewProps {
  documents: ViewerDocument[];
  docA: ViewerDocument;
  docB: ViewerDocument;
  onChangeDocA: (doc: ViewerDocument) => void;
  onChangeDocB: (doc: ViewerDocument) => void;
  onCloseCompare: () => void;
  onDownload?: (doc: ViewerDocument) => void;
  primaryPaneRef?: React.Ref<PreviewPaneHandle>;
}

export function DocumentComparisonView({
  documents,
  docA,
  docB,
  onChangeDocA,
  onChangeDocB,
  onCloseCompare,
  onDownload,
  primaryPaneRef,
}: DocumentComparisonViewProps) {
  usePatientLanguage();
  const [splitPct, setSplitPct] = useState(50);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(22, Math.min(78, pct)));
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  return (
    <div
      ref={containerRef}
      className="flex-1 min-h-0 flex flex-col md:flex-row bg-[#22272e] overflow-hidden"
    >
      {/* Left Pane: Document A */}
      <div
        className="min-w-0 min-h-0 flex flex-col border-b md:border-b-0 border-gray-700 h-1/2 md:h-auto"
        style={{ flexBasis: `${splitPct}%`, flexGrow: 0, flexShrink: 0 }}
      >
        <div className="shrink-0 bg-[#181c22] border-b border-[#2d333b] border-t-2 border-t-[#D95B2F] px-3 py-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-[11px] font-bold text-[#f27e54] shrink-0">A -</span>
            <select
              value={docA.id}
              onChange={(e) => {
                const found = documents.find((d) => d.id === e.target.value);
                if (found) onChangeDocA(found);
              }}
              className="bg-transparent text-xs font-semibold text-gray-200 truncate outline-none cursor-pointer max-w-full"
              title={docA.name}
            >
              {documents.map((d) => (
                <option key={d.id} value={d.id} className="bg-[#181c22] text-gray-200">
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <DocumentPreviewPane
          doc={docA}
          onDownload={onDownload}
          compactToolbar
          paneRef={primaryPaneRef}
        />
      </div>

      {/* Draggable Divider (desktop) */}
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        title={pt("documents.drag_divider_to_resize")}
        className="hidden md:flex w-1.5 shrink-0 cursor-col-resize bg-[#181c22] hover:bg-[#D95B2F] active:bg-[#D95B2F] transition-colors items-center justify-center touch-none select-none"
      >
        <div className="w-0.5 h-10 rounded-full bg-gray-500/70" />
      </div>

      {/* Right Pane: Document B */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col h-1/2 md:h-auto">
        <div className="shrink-0 bg-[#181c22] border-b border-[#2d333b] border-t-2 border-t-[#D95B2F] px-3 py-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-[11px] font-bold text-[#f27e54] shrink-0">B -</span>
            <select
              value={docB.id}
              onChange={(e) => {
                const found = documents.find((d) => d.id === e.target.value);
                if (found) onChangeDocB(found);
              }}
              className="bg-transparent text-xs font-semibold text-gray-200 truncate outline-none cursor-pointer max-w-full"
              title={docB.name}
            >
              {documents.map((d) => (
                <option key={d.id} value={d.id} className="bg-[#181c22] text-gray-200">
                  {d.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={onCloseCompare}
            title={pt("documents.close_comparison")}
            className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-white transition-colors cursor-pointer shrink-0"
          >
            <X size={13} />
          </button>
        </div>
        <DocumentPreviewPane doc={docB} onDownload={onDownload} compactToolbar />
      </div>
    </div>
  );
}
