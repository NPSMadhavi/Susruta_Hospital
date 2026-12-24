import React, { useState, useEffect } from "react";
import { cn } from "@/lib/utils";
import { ProfileImageLightbox } from "./ProfileImageLightbox";

interface PatientAvatarProps {
  name?: string | null;
  avatarUrl?: string | null;
  size?: number;
  className?: string;
  disablePreview?: boolean;
}

function getInitials(name?: string | null): string {
  if (!name || !name.trim()) return "P";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

export function PatientAvatar({
  name,
  avatarUrl,
  size = 40,
  className,
  disablePreview = false,
}: PatientAvatarProps) {
  const [imgError, setImgError] = useState(false);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    setImgError(false);
  }, [avatarUrl]);

  const showImage = Boolean(avatarUrl && !imgError);
  const canPreview = showImage && !disablePreview;
  const fontSize = size >= 64 ? "text-xl" : size >= 48 ? "text-base" : "text-xs";

  return (
    <>
      <div
        style={{ width: size, height: size }}
        onClick={
          canPreview
            ? (e) => {
                e.stopPropagation();
                setAnchorRect(e.currentTarget.getBoundingClientRect());
              }
            : undefined
        }
        className={cn(
          "rounded-full shrink-0 overflow-hidden flex items-center justify-center bg-orange-100 text-[#D95B2F] font-bold select-none border border-orange-200/70",
          fontSize,
          canPreview && "cursor-zoom-in",
          className
        )}
      >
        {showImage ? (
          <img
            src={avatarUrl!}
            alt={name || "Patient"}
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <span>{getInitials(name)}</span>
        )}
      </div>

      {canPreview && anchorRect && (
        <ProfileImageLightbox
          src={avatarUrl!}
          alt={name || "Patient"}
          anchorRect={anchorRect}
          onClose={() => setAnchorRect(null)}
        />
      )}
    </>
  );
}
