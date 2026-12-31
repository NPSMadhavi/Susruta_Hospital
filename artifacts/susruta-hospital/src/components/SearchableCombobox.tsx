import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";

export interface ComboboxOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface SearchableComboboxProps {
  value: string;
  onChange: (value: string) => void;
  options: ComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  creatable?: boolean;
  allowClear?: boolean;
  icon?: React.ReactNode;
  className?: string;
}

export function SearchableCombobox({
  value,
  onChange,
  options,
  placeholder = "Select option",
  searchPlaceholder = "Search...",
  emptyText = "No matching options",
  disabled = false,
  creatable = false,
  allowClear = false,
  icon,
  className = "",
}: SearchableComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleOutsideClick);
      return () => document.removeEventListener("mousedown", handleOutsideClick);
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 20);
    } else {
      setQuery("");
    }
  }, [open]);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value.toLowerCase() === value.trim().toLowerCase()),
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, 150);
    return options
      .filter(
        (opt) =>
          opt.label.toLowerCase().includes(q) ||
          opt.value.toLowerCase().includes(q) ||
          (opt.sublabel && opt.sublabel.toLowerCase().includes(q)),
      )
      .slice(0, 150);
  }, [options, query]);

  const trimmedQuery = query.trim();
  const exactMatch = useMemo(
    () => options.some((opt) => opt.label.toLowerCase() === trimmedQuery.toLowerCase() || opt.value.toLowerCase() === trimmedQuery.toLowerCase()),
    [options, trimmedQuery],
  );

  const displayLabel = selectedOption?.label || value || placeholder;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`w-full flex items-center justify-between gap-2 rounded-xl border border-border bg-white px-3.5 py-2.5 text-left text-sm transition-all focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-blue-500 ${
          disabled ? "opacity-55 cursor-not-allowed bg-gray-50" : "cursor-pointer hover:border-blue-300"
        }`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {icon && <span className="text-muted-foreground shrink-0">{icon}</span>}
          <span className={`truncate ${value ? "text-foreground font-medium" : "text-muted-foreground"}`}>
            {displayLabel}
          </span>
        </span>
        <span className="flex items-center gap-1 shrink-0">
          {allowClear && value && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                onChange("");
                setOpen(false);
              }}
              className="p-0.5 rounded hover:bg-gray-100 text-muted-foreground hover:text-foreground"
            >
              <X size={13} />
            </span>
          )}
          <ChevronDown size={15} className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-50 mt-1.5 rounded-xl border border-blue-100 bg-white shadow-xl overflow-hidden">
          <div className="p-2 border-b border-gray-100 bg-gray-50/70">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && creatable && trimmedQuery && !exactMatch) {
                    e.preventDefault();
                    onChange(trimmedQuery);
                    setOpen(false);
                  } else if (e.key === "Escape") {
                    setOpen(false);
                  }
                }}
                placeholder={searchPlaceholder}
                className="w-full rounded-lg border border-gray-200 bg-white pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>
          </div>

          <div className="max-h-56 overflow-y-auto py-1">
            {creatable && trimmedQuery && !exactMatch && (
              <button
                type="button"
                onClick={() => {
                  onChange(trimmedQuery);
                  setOpen(false);
                }}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-blue-700 bg-blue-50/80 hover:bg-blue-100/80 border-b border-blue-100 cursor-pointer"
              >
                <Plus size={13} />
                <span>Use &ldquo;{trimmedQuery}&rdquo;</span>
              </button>
            )}

            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                {creatable && trimmedQuery ? "Press Enter or click above to use this value." : emptyText}
              </div>
            ) : (
              filtered.map((opt) => {
                const isSelected = opt.value.toLowerCase() === value.trim().toLowerCase();
                return (
                  <button
                    key={`${opt.value}-${opt.label}`}
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-blue-50 text-blue-800 font-semibold"
                        : "text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    <span className="min-w-0 truncate">
                      <span>{opt.label}</span>
                      {opt.sublabel && <span className="ml-1.5 text-[11px] text-gray-400">{opt.sublabel}</span>}
                    </span>
                    {isSelected && <Check size={13} className="text-blue-600 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
