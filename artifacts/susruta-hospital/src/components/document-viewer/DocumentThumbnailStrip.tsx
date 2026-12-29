import { usePatientLanguage } from "@/lib/patient-i18n";
import React, { useEffect, useRef } from "react";
import { FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { ViewerDocument, isViewerImage, isViewerPdf } from "./types";

interface DocumentThumbnailStripProps {
  documents: ViewerDocument[];
  activeId: string;
  onSelect: (doc: ViewerDocument) => void;
  compareMode?: boolean;
  compareBId?: string | null;
}

export function DocumentThumbnailStrip({
  documents,
  activeId,
  onSelect,
  compareMode = false,
  compareBId = null,
}: DocumentThumbnailStripProps) {
  usePatientLanguage();
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  useEffect(() => {
    const el = itemRefs.current.get(activeId);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }, [activeId]);

  if (documents.length <= 1 && !compareMode) {
    return null;
  }

  return (
    <div className="shrink-0 bg-white border-b border-gray-200 px-3 sm:px-5 py-2.5 overflow-x-auto">
      <div className="flex items-center gap-2.5 min-w-max">
        {documents.map((doc) => {
          const isActiveA = doc.id === activeId;
          const isActiveB = compareMode && doc.id === compareBId;
          const img = isViewerImage(doc);
          const pdf = isViewerPdf(doc);

          return (
            <button
              key={doc.id}
              ref={(el) => {
                if (el) itemRefs.current.set(doc.id, el);
                else itemRefs.current.delete(doc.id);
              }}
              type="button"
              onClick={() => onSelect(doc)}
              title={doc.name}
              className={cn(
                "relative w-[76px] sm:w-[84px] rounded-xl border p-1.5 flex flex-col items-center gap-1 transition-all cursor-pointer shrink-0 bg-white",
                isActiveA
                  ? "border-[#D95B2F] ring-2 ring-[#D95B2F]/20 shadow-xs"
                  : isActiveB
                  ? "border-gray-700 ring-2 ring-gray-700/15"
                  : "border-gray-200 hover:border-gray-300"
              )}
            >
              {compareMode && (isActiveA || isActiveB) && (
                <span
                  className={cn(
                    "absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full text-[9px] font-bold text-white flex items-center justify-center shadow-xs z-10",
                    isActiveA ? "bg-[#D95B2F]" : "bg-gray-800"
                  )}
                >
                  {isActiveA ? "A" : "B"}
                </span>
              )}

              <div
                className={cn(
                  "w-full h-11 rounded-lg overflow-hidden flex items-center justify-center",
                  pdf ? "bg-red-50/80" : img ? "bg-emerald-50/40" : "bg-gray-100"
                )}
              >
                {img ? (
                  <img
                    src={doc.url}
                    alt={doc.name}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                ) : pdf ? (
                  <span className="text-[11px] font-extrabold tracking-wide text-red-600">
                    PDF
                  </span>
                ) : (
                  <FileText size={18} className="text-gray-400" />
                )}
              </div>

              <span className="w-full text-[10px] font-medium text-gray-600 truncate text-center leading-tight">
                {doc.name}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
