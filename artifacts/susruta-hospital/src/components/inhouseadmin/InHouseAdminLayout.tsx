import React, { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { LogOut, Loader2, ChevronLeft, Shield } from "lucide-react";
import logoImg from "@assets/logo_1773840200056.png";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export function InHouseAdminLayout({ children }: { children: React.ReactNode }) {
  const [, setLocation] = useLocation();
  const [checking, setChecking] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const verifySession = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`${BASE}/api/inhouse-admin/me`, {
        credentials: "include",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("Unauthorized");
      const user = await res.json();
      if (!user || user.role !== "inhouse_admin") {
        setAuthenticated(false);
        setLocation("/inhouseadmin");
        return;
      }
      setAuthenticated(true);
    } catch {
      setAuthenticated(false);
      setLocation("/inhouseadmin");
    } finally {
      clearTimeout(timeoutId);
      setChecking(false);
    }
  };

  useEffect(() => {
    verifySession();
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) verifySession();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const handleLogout = async () => {
    await fetch(`${BASE}/api/inhouse-admin/logout`, {
      method: "POST",
      credentials: "include",
    }).catch(() => {});
    setLocation("/inhouseadmin");
  };

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAF9F6]">
        <Loader2 className="w-8 h-8 animate-spin text-[#D95B2F]" />
      </div>
    );
  }

  if (!authenticated) {
    return null;
  }

  return (
    <div className="admin-panel min-h-screen flex flex-col bg-[#FAF9F6] text-[#1E293B]">
      {/* Top Header */}
      <header className="bg-white border-b border-[#EFECE6] sticky top-0 z-30">
        <div className="max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">

          {/* Hospital Logo */}
          <Link href="/inhouseadmin/dashboard" className="flex items-center gap-3">
            <img src={logoImg} alt="Susruta Hospital" className="h-9 object-contain" />
          </Link>

          {/* Admin Header Actions */}
          <div className="flex items-center gap-3">

            {/* In-House Admin Label */}
            <div className="flex items-center gap-1.5">
              <Shield size={15} className="text-[#16382B]" />
              <span className="text-sm font-semibold text-[#1E293B]">
                In-House Admin
              </span>
            </div>

            {/* Admin Avatar & Dropdown */}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="In-House Admin Menu"
                className="w-10 h-10 rounded-full bg-[#FDF2EE] border border-[#F5D0C3] text-[#D95B2F] text-xs font-bold flex items-center justify-center hover:bg-[#FAE4DC] transition-colors"
              >
                AD
              </button>
            </div>

            {/* Logout Icon */}
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Logout"
              title="Logout"
              className="w-10 h-10 rounded-full bg-[#FDF2EE] text-[#D95B2F] flex items-center justify-center hover:bg-[#FAE4DC] transition-colors cursor-pointer"
            >
              <LogOut size={18} />
            </button>

          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {children}
      </main>
    </div>
  );
}
