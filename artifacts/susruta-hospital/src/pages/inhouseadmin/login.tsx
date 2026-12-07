
import React, { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { motion } from "framer-motion";
import {
  Lock,
  Eye,
  EyeOff,
  ArrowRight,
} from "lucide-react";

import logoImg from "@assets/logo_1773840200056.png";
import {
  executeRecaptcha,
  RecaptchaLegalNotice,
} from "@/lib/recaptcha";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// Existing hospital login background image from public folder
const LOGIN_BACKGROUND = "/inhouseadmin%20login%20image.png";

// In-House Admin API
async function inhouseFetch(
  path: string,
  opts: RequestInit = {}
) {
  const { headers: customHeaders, ...restOpts } = opts;

  const r = await fetch(`${BASE}/api/inhouse-admin${path}`, {
    credentials: "include",
    ...restOpts,
    headers: {
      "Content-Type": "application/json",
      ...((customHeaders as Record<string, string>) || {}),
    },
  });

  const data = await r.json().catch(() => ({}));

  if (!r.ok) throw data;
  if (data && data.ok === false) throw data;

  return data;
}

export default function InHouseAdminLogin() {
  const [, navigate] = useLocation();

  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Check existing session
  useEffect(() => {
    let active = true;

    inhouseFetch("/me")
      .then((user) => {
        if (active && user?.role === "inhouse_admin") {
          navigate("/inhouseadmin/dashboard");
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [navigate]);

  // Login submission
  async function submit(e: React.FormEvent) {
    e.preventDefault();

    setError("");
    setLoading(true);

    try {
      const recaptchaToken = await executeRecaptcha(
        "inhouse_admin_login"
      );

      await inhouseFetch("/login", {
        method: "POST",
        headers: recaptchaToken
          ? { "x-recaptcha-token": recaptchaToken }
          : {},
        body: JSON.stringify({
          password,
          recaptchaToken,
        }),
      });

      navigate("/inhouseadmin/dashboard");
    } catch (err: any) {
      if (err?.error === "not_configured") {
        setError(
          "In-House Admin portal is not yet configured. Please ask the admin to set the password in Settings."
        );
      } else if (err?.error === "invalid_password") {
        setError("Incorrect password. Please try again.");
      } else if (err?.error === "password_required") {
        setError(
          "Please enter the In-House Admin portal password."
        );
      } else if (err?.error === "too_many_requests") {
        setError(
          err?.message ||
            "Too many login attempts. Please try again later."
        );
      } else if (
        err?.error === "recaptcha_failed" ||
        err?.error === "recaptcha_error"
      ) {
        setError(
          err?.message ||
            "Security verification failed. Please try again."
        );
      } else if (err?.error === "login_error" || err?.error === "internal_server_error") {
        setError("Unable to sign in right now. Please try again later.");
      } else {
        const rawMsg = typeof err?.message === "string" ? err.message : "";
        const looksInternal = /failed query:|select\s+["\w]|from\s+"|\bpostgres|\berror:/i.test(rawMsg);
        setError(
          !looksInternal && rawMsg
            ? rawMsg
            : "Something went wrong. Please try again."
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen min-h-[100svh] w-full items-center justify-center overflow-hidden bg-[#063d2d] px-5 py-8 font-['DM_Sans',sans-serif]">

      {/* Hospital Background Image */}
      <div
        className="absolute inset-0 scale-105"
        style={{
          backgroundImage: `url("${LOGIN_BACKGROUND}")`,
          backgroundPosition: "center center",
          backgroundSize: "cover",
          backgroundRepeat: "no-repeat",
          filter: "blur(5px)",
        }}
      />

      {/* Dark Green Background Overlay */}
      <div className="absolute inset-0 bg-[#062d1d]/55" />

      {/* Login Card */}
      <motion.div
        initial={{ opacity: 0, y: 15 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45 }}
        className="relative z-10 w-full max-w-[626px] rounded-[24px] bg-white px-7 py-10 shadow-[0_20px_70px_rgba(0,0,0,0.18)] sm:px-[30px] sm:py-[42px]"
      >

        {/* Hospital Logo and Heading */}
        <div className="mb-[42px] text-center">
          <img
            src={logoImg}
            alt="Susruta Hospital"
            className="mx-auto mb-2 block h-[65px] w-full max-w-[490px] object-contain"
          />

          <h1 className="font-['DM_Serif_Display',Georgia,serif] text-[27px] font-bold leading-[36px] text-[#222222]">
            In-House Admin portal
          </h1>
        </div>

        {/* Error Message */}
        {error && (
          <motion.div
            initial={{ opacity: 0, y: -5 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {error}
          </motion.div>
        )}

        {/* Login Form */}
        <form onSubmit={submit}>

          {/* Password Label */}
          <label
            htmlFor="inhouse-admin-password"
            className="mb-[9px] block text-[15px] font-medium text-[#263244]"
          >
            Portal Password
          </label>

          {/* Password Input */}
          <div className="relative">
            <Lock
              size={16}
              className="absolute left-[20px] top-1/2 -translate-y-1/2 text-[#606060]"
            />

            <input
              id="inhouse-admin-password"
              type={showPw ? "text" : "password"}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your portal password"
              autoComplete="current-password"
              className="h-[56px] w-full rounded-[14px] border border-[#aeb0b2] bg-white py-0 pl-[52px] pr-[55px] text-[15px] text-[#263244] outline-none transition-all placeholder:text-[#777777] focus:border-[#da592b] focus:ring-[3px] focus:ring-[#da592b]/10"
            />

            {/* Show / Hide Password */}
            <button
              type="button"
              aria-label={
                showPw ? "Hide password" : "Show password"
              }
              onClick={() => setShowPw((v) => !v)}
              className="absolute right-[20px] top-1/2 -translate-y-1/2 text-[#626262] transition-colors hover:text-[#da592b]"
            >
              {showPw ? (
                <EyeOff size={18} />
              ) : (
                <Eye size={18} />
              )}
            </button>
          </div>

          {/* Sign In Button */}
          <button
            type="submit"
            disabled={loading}
            className="mt-[42px] flex h-[57px] w-full items-center justify-center gap-2 rounded-[13px] bg-[#da592b] text-[15px] font-semibold text-white shadow-[0_8px_20px_rgba(218,89,43,0.18)] transition-all duration-200 hover:bg-[#c84d23] active:scale-[0.99] disabled:cursor-wait disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#da592b]"
          >
            {loading ? (
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
            ) : (
              <>
                <span>Sign In to Portal</span>
                <ArrowRight size={16} />
              </>
            )}
          </button>

          {/* reCAPTCHA Notice */}
          <RecaptchaLegalNotice className="mt-[53px] text-center" />

        </form>
      </motion.div>
    </div>
  );
}
