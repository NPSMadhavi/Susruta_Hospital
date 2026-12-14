
import React, { useState, useEffect } from "react";
import { useLocation } from "wouter";
import {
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
    <div className="relative min-h-svh font-['DM_Sans',sans-serif] flex items-center justify-center px-5 bg-[#063d2d] text-[#1d1d1d] overflow-hidden">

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
      <div
        className="
          relative
          z-10
          w-[637px]
          px-[65px]
          py-[55px]
          rounded-[24px]
          bg-[#fafafa]
          text-center

          max-[640px]:w-full
          max-[640px]:px-7
          max-[640px]:py-[45px]
        "
      >
        {/* Logo */}
        <img
          src={logoImg}
          alt="Susruta Hospital"
          className="
            block
            w-full
            h-[57px]
            object-contain
            mx-auto
            max-[640px]:h-auto
          "
        />

        {/* Heading */}
        <h1
          className="
            mt-[10px]
            mb-[18px]
            font-['DM_Sans']
            text-[30px]
            font-semibold
            leading-[46px]
            tracking-[-1px]
            max-[640px]:text-[30px]
          "
        >
          In-House Admin portal
        </h1>

        {/* Login Form */}
        <form
          onSubmit={submit}
          className="text-left [&>div+div]:mt-[18px]"
        >
          {/* Error Message */}
          {error && (
            <div className="p-3 bg-destructive/10 text-destructive text-sm rounded-lg">
              {error}
            </div>
          )}

          {/* Portal Password */}
          <div>
            <label
              htmlFor="inhouse-admin-password"
              className="block mb-[7px] text-[14px] leading-5 font-normal"
            >
              Portal Password
            </label>

            <div className="relative">
              <input
                id="inhouse-admin-password"
                type={showPw ? "text" : "password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your portal password"
                autoComplete="current-password"
                className="
                  w-full
                  h-[46px]
                  py-0
                  border
                  border-[#dce4ef]
                  rounded-[12px]
                  bg-[#e8f0fe]
                  text-[14px]
                  outline-none
                  focus:border-[#93a5bf]
                  focus:shadow-[0_0_0_3px_#93a5bf26]
                  pl-3.5
                  pr-12
                "
              />

              {/* Show / Hide Password */}
              <button
                type="button"
                aria-label={
                  showPw ? "Hide password" : "Show password"
                }
                aria-pressed={showPw}
                onClick={() => setShowPw((v) => !v)}
                className="
                  absolute
                  right-3.5
                  top-1/2
                  -translate-y-1/2
                  text-[#93a5bf]
                  hover:text-foreground
                "
              >
                {showPw ? (
                  <EyeOff size={18} />
                ) : (
                  <Eye size={18} />
                )}
              </button>
            </div>
          </div>

          {/* Sign In Button */}
          <button
            type="submit"
            disabled={loading}
            className="
              w-full
              h-[49px]
              flex
              items-center
              justify-center
              gap-2
              rounded-[12px]
              bg-[#da592b]
              text-white
              text-[14px]
              font-semibold
              cursor-pointer
              transition-[background]
              duration-200
              hover:bg-[#c84d23]
              disabled:opacity-60
              disabled:cursor-wait
              focus-visible:outline-[3px]
              focus-visible:outline-[#93a5bf]
              focus-visible:outline-offset-[3px]
              mt-[30px]
            "
          >
            {loading ? "Logging in..." : "Sign In to Portal"}

            {!loading && (
              <ArrowRight
                size={15}
                aria-hidden="true"
              />
            )}
          </button>

          {/* reCAPTCHA Notice */}
          <RecaptchaLegalNotice className="mt-4 text-center" />
        </form>
      </div>
    </div>
  );
}
