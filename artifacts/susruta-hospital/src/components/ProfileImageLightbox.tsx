import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

interface ProfileImageLightboxProps {
  src: string | null;
  alt?: string;
  anchorRect?: DOMRect | null;
  onClose: () => void;
}

export function ProfileImageLightbox({
  src,
  alt = "Profile picture",
  onClose,
}: ProfileImageLightboxProps) {
  usePatientLanguage();
  useEffect(() => {
    if (!src) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [src, onClose]);

  if (!src) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={pt("public.profile_image_preview")}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-[100] pointer-events-auto bg-black/10 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative inline-block leading-none animate-in zoom-in-95 fade-in duration-200"
      >
        <img
          src={src}
          alt={alt}
          className="max-w-[min(500px,calc(100vw-2rem))] max-h-[min(450px,calc(100vh-2rem))] w-auto h-auto object-contain rounded-2xl shadow-2xl block"
        />
        <button
          type="button"
          aria-label={pt("public.close_preview")}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/55 hover:bg-black/75 text-white flex items-center justify-center transition cursor-pointer"
        >
          <X size={15} />
        </button>
      </div>
    </div>,
    document.body
  );
}
