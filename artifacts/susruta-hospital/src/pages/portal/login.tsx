import React, { useState, useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { Leaf, Mail, Lock, Eye, EyeOff, User, ArrowRight, Sparkles, Globe, CheckCircle2, KeyRound, ChevronDown, MapPin, Loader2 } from "lucide-react";
import logoImg from "@assets/logo_1773840200056.png";
import { patientApi } from "@/lib/patient-api";
import { COUNTRIES, normalizePatientEmail, validatePatientPhone, checkPasswordRequirements, validatePatientPassword } from "@workspace/patient-contact";
import { executeRecaptcha, RecaptchaLegalNotice } from "@/lib/recaptcha";

type Mode = "login" | "register" | "forgot" | "reset";
type LoginMethod = "email" | "mobile";

const defaultForm = { name: "", dateOfBirth: "", gender: "", address: "", email: "", phone: "", countryCode: "IN", confirmPassword: "", password: "" };

async function detectCountryCode(): Promise<string> {
  try {
    const res = await fetch("https://ipapi.co/json/", { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error();
    const data = await res.json();
    return data.country_code ?? "IN";
  } catch {
    return "IN";
  }
}

function PasswordRequirementsGuide({ password }: { password?: string }) {
  const status = checkPasswordRequirements(password || "");

  const isValid =
    status.firstCapital &&
    status.lowercase &&
    status.number &&
    status.symbol &&
    status.minLength;

  if (!password || isValid) {
    return null;
  }

  return (
    <p className="mt-2 text-xs text-red-600">
      Password must start with a capital letter and contain small letters, numbers,
      symbols, and at least 6 characters.
    </p>
  );
}

export default function PortalLogin() {
  const [, navigate] = useLocation();
  const search = useSearch();
  const params = new URLSearchParams(search);
  const nextUrl = params.get("next") || "/portal/dashboard";

  const resetToken = params.get("reset_token");

  const [mode, setMode] = useState<Mode>(resetToken ? "reset" : "login");
  const [loginMethod, setLoginMethod] = useState<LoginMethod>("email");
  const [mobileCountryCode, setMobileCountryCode] = useState<string>("IN");
  const [mobilePhone, setMobilePhone] = useState<string>("");
  const [otpSent, setOtpSent] = useState<boolean>(false);
  const [maskedMobile, setMaskedMobile] = useState<string>("");
  const [otpDigits, setOtpDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [resendCooldown, setResendCooldown] = useState<number>(0);
  const [otpSending, setOtpSending] = useState<boolean>(false);
  const otpInputRefs = React.useRef<Array<HTMLInputElement | null>>([]);
  const [showPw, setShowPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [canReactivate, setCanReactivate] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [form, setForm] = useState(defaultForm);
  const [agreeDisclaimer, setAgreeDisclaimer] = useState(false);
  const [agreeTerms, setAgreeTerms] = useState(false);

  const selectedCountry = COUNTRIES.find(c => c.code === form.countryCode) ?? COUNTRIES[0];
  const selectedMobileCountry = COUNTRIES.find(c => c.code === mobileCountryCode) ?? COUNTRIES[0];

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (!resetToken) {
      patientApi.me().then(p => {
        if (p && p.id) navigate(nextUrl, { replace: true });
      }).catch(() => {});
    }
    detectCountryCode().then(code => {
      const match = COUNTRIES.find(c => c.code === code);
      if (match) setForm(f => ({ ...f, countryCode: match.code }));
    });
  }, []);

  useEffect(() => {
    const err = params.get("error");
    if (err === "expired_token") setError("This verification link has expired. Please sign in and request a new one.");
    else if (err === "invalid_token") setError("This verification link is invalid.");
    const deact = params.get("deactivated");
    if (deact === "true" || deact === "1") setSuccess("Your account has been deactivated. You can sign in and reactivate it anytime.");
  }, [search]);

  async function submitForgot(e: React.FormEvent) {
    e.preventDefault();
    if (!forgotEmail.trim()) { setError("Please enter your email address."); return; }
    setLoading(true); setError("");
    try {
      const recaptchaToken = await executeRecaptcha("patient_forgot_password");
      await patientApi.forgotPassword(forgotEmail.trim(), recaptchaToken);
      setSuccess("If an account exists for that email, a reset link has been sent. Please check your inbox.");
    } catch {
      setSuccess("If an account exists for that email, a reset link has been sent. Please check your inbox.");
    } finally { setLoading(false); }
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    const passwordValidation = validatePatientPassword(newPassword);
    if (!passwordValidation.valid) { setError(passwordValidation.message); return; }
    if (newPassword !== confirmNewPassword) { setError("Passwords do not match."); return; }
    setLoading(true); setError("");
    try {
      const recaptchaToken = await executeRecaptcha("patient_reset_password");
      await patientApi.resetPassword(resetToken!, newPassword, recaptchaToken);
      setSuccess("Your password has been reset successfully. Please sign in with your new password.");
      setMode("login");
      setNewPassword("");
      setConfirmNewPassword("");
      if (typeof window !== "undefined" && window.history?.replaceState) {
        const u = new URL(window.location.href);
        u.searchParams.delete("reset_token");
        window.history.replaceState({}, document.title, u.pathname + (u.search ? u.search : ""));
      }
    } catch (err: any) {
      setError(err?.message || "This reset link is invalid or has expired. Please request a new one.");
    } finally { setLoading(false); }
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm(f => ({ ...f, [k]: e.target.value }));

  const handleCountryChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextCode = e.target.value;
    const country = COUNTRIES.find(c => c.code === nextCode);
    const maxLen = country?.maxLength ?? 15;
    setForm(f => ({
      ...f,
      countryCode: nextCode,
      phone: f.phone.slice(0, maxLen),
    }));
  };

  const handleMobileCountryChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextCode = e.target.value;
    const country = COUNTRIES.find(c => c.code === nextCode);
    const maxLen = country?.maxLength ?? 15;
    setMobileCountryCode(nextCode);
    setMobilePhone(p => p.slice(0, maxLen));
    setError("");
  };

  const handleSwitchLoginMethod = (method: LoginMethod) => {
    if (method === loginMethod) return;
    setLoginMethod(method);
    setError("");
    setSuccess("");
    setCanReactivate(false);
  };

  const formatCountdown = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${String(secs).padStart(2, "0")}`;
  };

  const handleSendOtp = async (isResend = false) => {
    if (otpSending || loading) return;
    if (isResend && resendCooldown > 0) return;

    setError("");
    setSuccess("");
    setCanReactivate(false);

    const phoneValidation = validatePatientPhone(mobilePhone, selectedMobileCountry.code);
    if (!phoneValidation.valid) {
      setError(phoneValidation.message);
      return;
    }

    setOtpSending(true);
    try {
      const recaptchaToken = await executeRecaptcha("patient_mobile_send_otp");
      const res = await patientApi.sendMobileLoginOtp(
        { phone: phoneValidation.e164, countryCode: selectedMobileCountry.code },
        recaptchaToken
      );
      setOtpSent(true);
      setMaskedMobile(res?.maskedPhone || `${selectedMobileCountry.dial} ${mobilePhone}`);
      setOtpDigits(["", "", "", "", "", ""]);
      setResendCooldown(typeof res?.cooldownSeconds === "number" ? res.cooldownSeconds : 30);
      setTimeout(() => {
        otpInputRefs.current[0]?.focus();
      }, 50);
    } catch (err: any) {
      if (err?.error === "cooldown" && typeof err?.cooldownSeconds === "number") {
        setResendCooldown(err.cooldownSeconds);
      }
      setError(err?.message || "Failed to send OTP. Please try again.");
    } finally {
      setOtpSending(false);
    }
  };

  const handleVerifyOtp = async () => {
    if (loading || otpSending) return;
    setError("");
    setSuccess("");

    const otpCode = otpDigits.join("").trim();
    if (!/^\d{6}$/.test(otpCode)) {
      setError("Please enter the 6-digit OTP sent to your mobile number.");
      return;
    }

    const phoneValidation = validatePatientPhone(mobilePhone, selectedMobileCountry.code);
    if (!phoneValidation.valid) {
      setError(phoneValidation.message);
      return;
    }

    setLoading(true);
    try {
      const recaptchaToken = await executeRecaptcha("patient_mobile_verify_otp");
      await patientApi.verifyMobileLoginOtp(
        { phone: phoneValidation.e164, countryCode: selectedMobileCountry.code, otp: otpCode },
        recaptchaToken
      );
      navigate(nextUrl, { replace: true });
    } catch (err: any) {
      setError(err?.message || "Invalid or expired OTP. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleOtpChange = (index: number, rawValue: string) => {
    const digits = rawValue.replace(/\D/g, "");
    if (!digits) {
      setOtpDigits(prev => {
        const next = [...prev];
        next[index] = "";
        return next;
      });
      return;
    }

    if (digits.length > 1) {
      const chars = digits.slice(0, 6).split("");
      setOtpDigits(prev => {
        const next = [...prev];
        const start = chars.length === 6 ? 0 : index;
        chars.forEach((ch, offset) => {
          if (start + offset < 6) next[start + offset] = ch;
        });
        return next;
      });
      const focusIdx = Math.min(5, (digits.length >= 6 ? 0 : index) + chars.length - 1);
      otpInputRefs.current[focusIdx]?.focus();
      return;
    }

    setOtpDigits(prev => {
      const next = [...prev];
      next[index] = digits;
      return next;
    });
    if (index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      if (!otpDigits[index] && index > 0) {
        setOtpDigits(prev => {
          const next = [...prev];
          next[index - 1] = "";
          return next;
        });
        otpInputRefs.current[index - 1]?.focus();
      }
    } else if (e.key === "ArrowLeft" && index > 0) {
      e.preventDefault();
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === "ArrowRight" && index < 5) {
      e.preventDefault();
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;
    const next = ["", "", "", "", "", ""];
    pasted.split("").forEach((ch, idx) => {
      next[idx] = ch;
    });
    setOtpDigits(next);
    const focusIdx = Math.min(5, Math.max(0, pasted.length - 1));
    otpInputRefs.current[focusIdx]?.focus();
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (mode === "register") {
      if (!form.dateOfBirth) {
        setError("Please select your date of birth.");
        return;
      }
      const dobDate = new Date(form.dateOfBirth);
      const today = new Date();
      if (isNaN(dobDate.getTime()) || dobDate > today) {
        setError("Please enter a valid date of birth.");
        return;
      }
      if (!form.gender) {
        setError("Please select your gender.");
        return;
      }
      if (!form.address || !form.address.trim()) {
        setError("Please enter your address.");
        return;
      }
      const passwordValidation = validatePatientPassword(form.password);
      if (!passwordValidation.valid) { setError(passwordValidation.message); return; }
      if (form.password !== form.confirmPassword) { setError("Passwords do not match."); return; }
      if (!agreeDisclaimer) { setError("Please read and accept the Privacy & Medical Data Disclaimer to continue."); return; }
      if (!agreeTerms) { setError("Please accept the Terms & Conditions and Privacy Policy to continue."); return; }

      const normalizedEmail = normalizePatientEmail(form.email);
      if (!normalizedEmail) { setError("Please enter a valid email address."); return; }
      const phoneValidation = validatePatientPhone(form.phone, selectedCountry.code);
      if (!phoneValidation.valid) { setError(phoneValidation.message); return; }

      setLoading(true);
      try {
        const recaptchaToken = await executeRecaptcha("patient_register");
        await patientApi.register({
          name: form.name.trim(),
          dateOfBirth: form.dateOfBirth,
          gender: form.gender,
          address: form.address.trim(),
          email: normalizedEmail,
          phone: phoneValidation.e164,
          countryCode: selectedCountry.code,
          password: form.password,
        }, recaptchaToken);
        navigate(nextUrl, { replace: true });
      } catch (err: any) {
        setError(err?.message || "Something went wrong. Please try again.");
      } finally {
        setLoading(false);
      }
      return;
    }
    if (mode === "login" && loginMethod === "mobile") {
      if (!otpSent) {
        await handleSendOtp(false);
      } else {
        await handleVerifyOtp();
      }
      return;
    }

    setLoading(true);
    setCanReactivate(false);
    try {
      if (mode === "login") {
        const recaptchaToken = await executeRecaptcha("patient_login");
        await patientApi.login({ email: form.email, password: form.password }, recaptchaToken);
      }
      navigate(nextUrl, { replace: true });
    } catch (err: any) {
      if (err?.error === "account_deactivated" && err?.canReactivate) {
        setCanReactivate(true);
      }
      setError(err?.message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  async function handleReactivate() {
    setLoading(true);
    setError("");
    setSuccess("");
    try {
      const recaptchaToken = await executeRecaptcha("patient_login");
      await patientApi.reactivate({ email: form.email, password: form.password }, recaptchaToken);
      navigate(nextUrl, { replace: true });
    } catch (err: any) {
      setError(err?.message || "Failed to reactivate account. Please verify your credentials.");
    } finally {
      setLoading(false);
    }
  }

  const inputCls = "w-full pl-9 pr-4 py-3 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all" ;
  const inputStyle = { background: "#F0F4F299" } as React.CSSProperties;
  const selectCls = "w-full pl-9 pr-4 py-3 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all appearance-none";

  return (
    <div className="min-h-screen flex flex-col lg:flex-row lg:h-screen lg:overflow-hidden font-sans font-['DM_Sans',sans-serif]">
      {/* Left panel — desktop only */}
      <div className="hidden lg:flex lg:w-1/2 lg:h-screen shrink-0 relative overflow-hidden flex-col items-center justify-center p-14 text-white"
        style={{
          backgroundImage: "url('/portal_login.png')",
          backgroundSize: "cover",
          backgroundPosition: "center",
        }}
      >
        {/* Dark overlay */}
        <div className="absolute inset-0" style={{ background: "#0A2B21CC" }} />
        <div className="relative z-10 max-w-lg text-center">
          <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}>
            <div className="w-20 h-20 rounded-full bg-white/10 flex items-center justify-center mx-auto mb-8 border border-white/20">
              <Leaf size={36} className="text-green-300" />
            </div>
            <h2 className="text-[20px] md:text-[32px] font-serif font-bold mb-4">Your Health, Your Journey</h2>
            <p className="text-white/75 text-base leading-6 mb-10">
              Access your Ayurvedic care records, track appointments, and stay connected with Dr. P. Murali Krishna's expert guidance.
            </p>
           <div className="grid grid-cols-2 gap-4 text-left">
  {[
    {
      icon: "/calender.png",
      title: "Book Appointments",
      desc: "Choose your preferred date & time",
    },
    {
      icon: "/clipboard.png",
      title: "Track Visits",
      desc: "View upcoming & past appointments",
    },
    {
      icon: "/bell.png",
      title: "Follow-up Alerts",
      desc: "Never miss a follow-up visit",
    },
    {
      icon: "/sprout.png",
      title: "Holistic Care",
      desc: "30+ years of Ayurvedic expertise",
    },
  ].map((f) => (
    <div
      key={f.title}
      className="rounded-2xl p-4"
      style={{
        background: "#FFFFFF33",
        border: "0.83px solid #FFFFFF33",
      }}
    >
      <div className="mb-3">
        <img
          src={f.icon}
          alt=""
          className="w-6 h-6 object-contain"
        />
      </div>

      <div className="font-semibold text-sm text-white">
        {f.title}
      </div>

      <div className="text-white/60 text-xs mt-0.5">
        {f.desc}
      </div>
    </div>
  ))}
</div>
          </motion.div>
        </div>
      </div>

      {/* Right panel */}
      <div className="flex-1 lg:w-1/2 flex flex-col min-h-screen lg:min-h-0 lg:h-screen lg:overflow-y-auto lg:overflow-x-hidden bg-gradient-to-br from-white via-green-50/20 to-white">
        <div className="lg:hidden bg-[#D95B2F] py-4 px-5 flex items-center gap-2.5">
          <Leaf size={18} className="text-white" />
          <span className="text-white font-semibold text-sm">Patient Portal</span>
        </div>

        <div className="flex-1 flex flex-col items-center min-h-full p-6 py-8 lg:py-10">
          <div className="w-full max-w-[440px] my-auto">
            <div className="text-center mb-7">
              <img src={logoImg} alt="Susruta Hospital" className="h-10 w-auto object-contain mx-auto mb-4" />
              <p className="text-muted-foreground text-sm mb-10">Patient Portal</p>
            </div>

            <AnimatePresence mode="wait">
              <motion.div key="form" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
                {/* Tab switcher — hidden in forgot/reset modes */}
                {(mode === "login" || mode === "register") && (
                  <div className="bg-muted/60 rounded-2xl p-1 flex mb-6">
                    {(["login", "register"] as Mode[]).map((m) => (
                      <button key={m} onClick={() => { setMode(m); setError(""); setSuccess(""); setCanReactivate(false); setShowPw(false); setShowConfirmPw(false); }}
                        className={`flex-1 py-2.5 text-sm font-semibold rounded-xl transition-all ${mode === m ? "bg-white shadow-sm" : "hover:opacity-80"}`}
                        style={{ color: "#628474" }}
                      >
                        {m === "login" ? "Sign In" : "Create Account"}
                      </button>
                    ))}
                  </div>
                )}

                {/* Forgot/Reset header */}
                {(mode === "forgot" || mode === "reset") && (
                  <div className="mb-6 flex flex-col items-center text-center font-['DM_Sans',sans-serif]">
                    <div className="w-11 h-11 rounded-2xl bg-[#D95B2F]/10 flex items-center justify-center mb-4">
                      <KeyRound size={20} className="text-[#D95B2F]" />
                    </div>

                    <h2 className="text-xl font-bold text-foreground font-['DM_Sans',sans-serif]">
                      {mode === "forgot" ? "Forgot your password?" : "Set a new password"}
                    </h2>

                    <p className="text-sm text-muted-foreground mt-1 font-['DM_Sans',sans-serif]">
                      {mode === "forgot"
                        ? "Enter your registered email and we'll send you a reset link."
                        : "Choose a strong password for your account."}
                    </p>
                  </div>
                )}

                {error && (
                  <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
                    className="mb-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">
                    {error}
                  </motion.div>
                )}

                {canReactivate && (
                  <div className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2.5">
                    <p className="text-xs text-amber-900 font-medium">
                      This account is currently deactivated. Would you like to reactivate it now and sign in?
                    </p>
                    <button
                      type="button"
                      onClick={handleReactivate}
                      disabled={loading}
                      className="w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg transition-colors shadow-sm disabled:opacity-50 flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                    >
                      {loading ? <Loader2 size={13} className="animate-spin" /> : null}
                      Reactivate &amp; Sign In
                    </button>
                  </div>
                )}

                {success && (
                  <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
                    className="mb-4 bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm rounded-xl px-4 py-3 flex items-start gap-2">
                    <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                    <span>{success}</span>
                  </motion.div>
                )}

                {/* ── Forgot password form ── */}
                {mode === "forgot" && !success && (
                  <form onSubmit={submitForgot} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground/80 mb-1.5">Email Address *</label>
                      <div className="relative">
                        <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <input type="email" required value={forgotEmail} onChange={e => setForgotEmail(e.target.value)}
                          placeholder="you@example.com" autoComplete="email" className={inputCls} style={inputStyle} />
                      </div>
                    </div>
                    <button type="submit" disabled={loading}
                      className="w-full py-3 rounded-xl bg-[#D95B2F] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#D95B2F]/90 disabled:opacity-60 transition-all shadow-sm shadow-[#D95B2F]/20">
                      {loading ? "Sending..." : "Send Reset Link"}
                      {!loading && <ArrowRight size={15} />}
                    </button>
                    <button type="button" onClick={() => { setMode("login"); setError(""); setSuccess(""); }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors">
                      ← Back to Sign In
                    </button>
                  </form>
                )}

                {mode === "forgot" && success && (
                  <button onClick={() => { setMode("login"); setSuccess(""); setForgotEmail(""); }}
                    className="w-full py-3 rounded-xl border border-border text-sm font-semibold text-foreground hover:bg-muted/40 transition-all">
                    ← Back to Sign In
                  </button>
                )}

                {/* ── Reset password form ── */}
                {mode === "reset" && (
                  <form onSubmit={submitReset} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground/80 mb-1.5">New Password *</label>
                      <div className="relative">
                        <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <input type={showPw ? "text" : "password"} required value={newPassword}
                          onChange={e => setNewPassword(e.target.value)}
                          placeholder="At least 6 characters" autoComplete="new-password"
                          className={`${inputCls} pr-10`} style={inputStyle} />
                        <button type="button" onClick={() => setShowPw(v => !v)}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors">
                          {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                      <PasswordRequirementsGuide password={newPassword} />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-foreground/80 mb-1.5">Confirm Password *</label>
                      <div className="relative">
                        <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <input type={showConfirmPw ? "text" : "password"} required value={confirmNewPassword}
                          onChange={e => setConfirmNewPassword(e.target.value)}
                          placeholder="Re-enter your new password" autoComplete="new-password"
                          className={`${inputCls} pr-10`} style={inputStyle} />
                        <button type="button" onClick={() => setShowConfirmPw(v => !v)}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors">
                          {showConfirmPw ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                    <button type="submit" disabled={loading}
                      className="w-full py-3 rounded-xl bg-[#D95B2F] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#c44e25] disabled:opacity-60 transition-all shadow-sm shadow-[#D95B2F]/20">
                      {loading ? "Updating..." : "Set New Password"}
                      {!loading && <ArrowRight size={15} />}
                    </button>
                  </form>
                )}

                {/* ── Main login / register form ── */}
                {(mode === "login" || mode === "register") && (
                <form onSubmit={submit} className="space-y-4">
                  {/* Auth method selector — login mode only */}
                  {mode === "login" && (
                    <div className="flex items-center gap-6 mb-1" role="radiogroup" aria-label="Sign in method">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={loginMethod === "email"}
                        onClick={() => handleSwitchLoginMethod("email")}
                        className="flex items-center gap-2 text-sm font-medium text-foreground cursor-pointer select-none focus:outline-none"
                      >
                        <span
                          className={`w-4 h-4 rounded-full flex items-center justify-center border transition-colors ${
                            loginMethod === "email"
                              ? "border-[#D95B2F]"
                              : "border-muted-foreground/50"
                          }`}
                        >
                          {loginMethod === "email" && (
                            <span className="w-2 h-2 rounded-full bg-[#D95B2F]" />
                          )}
                        </span>
                        <span>Email</span>
                      </button>

                      <button
                        type="button"
                        role="radio"
                        aria-checked={loginMethod === "mobile"}
                        onClick={() => handleSwitchLoginMethod("mobile")}
                        className="flex items-center gap-2 text-sm font-medium text-foreground cursor-pointer select-none focus:outline-none"
                      >
                        <span
                          className={`w-4 h-4 rounded-full flex items-center justify-center border transition-colors ${
                            loginMethod === "mobile"
                              ? "border-[#D95B2F]"
                              : "border-muted-foreground/50"
                          }`}
                        >
                          {loginMethod === "mobile" && (
                            <span className="w-2 h-2 rounded-full bg-[#D95B2F]" />
                          )}
                        </span>
                        <span>Mobile Number</span>
                      </button>
                    </div>
                  )}

                  <AnimatePresence initial={false}>
                    {mode === "register" && (
                      <motion.div key="reg"
                        initial={{ opacity: 0, height: 0, overflow: "hidden" }}
                        animate={{ opacity: 1, height: "auto", transitionEnd: { overflow: "visible" } }}
                        exit={{ opacity: 0, height: 0, overflow: "hidden" }}
                        className="space-y-4"
                      >
                        {/* Full Name */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">Full Name *</label>
                          <div className="relative">
                            <User size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                            <input type="text" required value={form.name ?? ""} onChange={set("name")}
                              placeholder="Your full name" autoComplete="name" className={inputCls} style={inputStyle} />
                          </div>
                        </div>

                        {/* Date of Birth & Gender */}
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-sm font-medium text-foreground/80 mb-1.5">Date of Birth *</label>
                            <input
                              type="date"
                              required
                              max={new Date().toISOString().split("T")[0]}
                              value={form.dateOfBirth ?? ""}
                              onChange={(e) => setForm(f => ({ ...f, dateOfBirth: e.target.value }))}
                              className="w-full px-3.5 py-3 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all"
                              style={inputStyle}
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-foreground/80 mb-1.5">Gender *</label>
                            <div className="relative">
                              <select
                                value={form.gender ?? ""}
                                onChange={set("gender")}
                                required
                                className="w-full pl-3.5 pr-10 py-3 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all appearance-none cursor-pointer"
                                style={inputStyle}
                              >
                                <option value="" disabled>Select the Gender</option>
                                <option value="Male">Male</option>
                                <option value="Female">Female</option>
                                <option value="Other">Other</option>
                              </select>
                              <ChevronDown size={15} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" />
                            </div>
                          </div>
                        </div>

                        {/* Address */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">Address *</label>
                          <div className="relative">
                            <MapPin size={15} className="absolute left-3.5 top-3.5 text-muted-foreground pointer-events-none z-10" />
                            <textarea
                              rows={2}
                              required
                              value={form.address ?? ""}
                              onChange={(e) => setForm(f => ({ ...f, address: e.target.value }))}
                              placeholder="Enter your full address"
                              className="w-full pl-9 pr-4 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all resize-none"
                              style={inputStyle}
                            />
                          </div>
                        </div>

                        {/* Country */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">Country *</label>
                          <div className="relative">
                            <Globe size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" />
                            <select value={form.countryCode ?? "IN"} onChange={handleCountryChange} className={selectCls} required style={inputStyle}>
                              {COUNTRIES.map(c => (
                                <option key={c.code} value={c.code}>
                                  {c.flag} {c.name} ({c.dial})
                                </option>
                              ))}
                            </select>
                            <ChevronDown size={15} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" />
                          </div>
                        </div>

                        {/* Phone with dial code */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">Phone Number *</label>
                          <div className="flex border border-border rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-primary/30 focus-within:border-primary transition-all" style={inputStyle}>
                            <div className="flex items-center gap-1.5 px-3 bg-muted/40 border-r border-border shrink-0 text-sm font-medium text-foreground/70 select-none">
                              <span>{selectedCountry.flag}</span>
                              <span>{selectedCountry.dial}</span>
                            </div>
                            <input
                              type="tel"
                              required
                              value={form.phone ?? ""}
                              onChange={(e) => {
                                const val = e.target.value.replace(/\D/g, "").slice(0, selectedCountry.maxLength);
                                setForm(f => ({ ...f, phone: val }));
                              }}
                              maxLength={selectedCountry.maxLength}
                              placeholder={selectedCountry.placeholder}
                              autoComplete="tel"
                              inputMode="numeric"
                              className="flex-1 px-3 py-3 bg-transparent text-sm focus:outline-none tracking-wider"
                            />
                          </div>
                          <p className="mt-1.5 text-xs text-muted-foreground">
                            Enter {selectedCountry.localFormat} after {selectedCountry.dial} ({(form.phone ?? "").length}/{selectedCountry.maxLength} numbers).
                          </p>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Mobile Number Login fields */}
                  {mode === "login" && loginMethod === "mobile" && (
                    <>
                      {!otpSent ? (
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">Mobile Number *</label>
                          <div className="flex border border-border rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-primary/30 focus-within:border-primary transition-all" style={inputStyle}>
                            <div className="relative flex items-center gap-1.5 px-3 bg-muted/40 border-r border-border shrink-0 text-sm font-medium text-foreground/80 select-none">
                              <span>{selectedMobileCountry.flag}</span>
                              <span>{selectedMobileCountry.dial}</span>
                              <ChevronDown size={13} className="text-muted-foreground" />
                              <select
                                aria-label="Country code"
                                value={mobileCountryCode}
                                onChange={handleMobileCountryChange}
                                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                              >
                                {COUNTRIES.map(c => (
                                  <option key={c.code} value={c.code}>
                                    {c.flag} {c.name} ({c.dial})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <input
                              type="tel"
                              required
                              value={mobilePhone}
                              onChange={(e) => {
                                const val = e.target.value.replace(/\D/g, "").slice(0, selectedMobileCountry.maxLength);
                                setMobilePhone(val);
                                if (error) setError("");
                              }}
                              maxLength={selectedMobileCountry.maxLength}
                              placeholder={selectedMobileCountry.code === "IN" ? "10-digit mobile number" : selectedMobileCountry.placeholder}
                              autoComplete="tel-national"
                              inputMode="numeric"
                              className="flex-1 min-w-0 px-3 py-3 bg-transparent text-sm focus:outline-none tracking-wider"
                            />
                          </div>
                        </div>
                      ) : (
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-2">Enter OTP *</label>
                          <div className="grid grid-cols-6 gap-2 sm:gap-2.5">
                            {otpDigits.map((digit, idx) => (
                              <input
                                key={idx}
                                ref={(el) => { otpInputRefs.current[idx] = el; }}
                                type="text"
                                inputMode="numeric"
                                autoComplete={idx === 0 ? "one-time-code" : "off"}
                                maxLength={6}
                                aria-label={`OTP digit ${idx + 1}`}
                                value={digit}
                                onChange={(e) => handleOtpChange(idx, e.target.value)}
                                onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                                onPaste={handleOtpPaste}
                                className="w-full h-12 text-center text-base font-semibold border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all"
                                style={inputStyle}
                              />
                            ))}
                          </div>
                          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                            <span>OTP sent to {maskedMobile}</span>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => {
                                  setOtpSent(false);
                                  setOtpDigits(["", "", "", "", "", ""]);
                                  setError("");
                                  setSuccess("");
                                }}
                                className="text-foreground/80 hover:text-foreground underline underline-offset-2 font-medium transition-colors"
                              >
                                Change number
                              </button>
                              {resendCooldown > 0 ? (
                                <span className="tabular-nums">
                                  Resend OTP in {formatCountdown(resendCooldown)}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={otpSending}
                                  onClick={() => handleSendOtp(true)}
                                  className="text-[#D95B2F] hover:text-[#D95B2F]/80 font-semibold underline underline-offset-2 disabled:opacity-50 transition-colors"
                                >
                                  {otpSending ? "Sending..." : "Resend OTP"}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {/* Email & Password fields (register or email login) */}
                  {(mode === "register" || (mode === "login" && loginMethod === "email")) && (
                  <>
                  {/* Email */}
                  <div>
                    <label className="block text-sm font-medium text-foreground/80 mb-1.5">Email Address *</label>
                    <div className="relative">
                      <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input type="email" required value={form.email ?? ""} onChange={set("email")}
                        placeholder="you@example.com" autoComplete="email" className={inputCls} style={inputStyle} />
                    </div>
                  </div>

                  {/* Password */}
                  <div>
                    <label className="block text-sm font-medium text-foreground/80 mb-1.5">Password *</label>
                    <div className="relative">
                      <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input
                        type={showPw ? "text" : "password"} required value={form.password ?? ""} onChange={set("password")}
                        placeholder={mode === "register" ? "Create a password (min 6 chars)" : "Your password"}
                        autoComplete={mode === "login" ? "current-password" : "new-password"}
                        className={`${inputCls} pr-10`}
                        style={inputStyle}
                      />
                      <button type="button" onClick={() => setShowPw(v => !v)}
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    {mode === "register" && <PasswordRequirementsGuide password={form.password} />}
                  </div>
                  </>
                  )}

                  {/* Confirm Password — register only */}
                  <AnimatePresence initial={false}>
                    {mode === "register" && (
                      <motion.div key="confirm-pw"
                        initial={{ opacity: 0, height: 0, overflow: "hidden" }}
                        animate={{ opacity: 1, height: "auto", transitionEnd: { overflow: "visible" } }}
                        exit={{ opacity: 0, height: 0, overflow: "hidden" }}
                      >
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">Confirm Password *</label>
                          <div className="relative">
                            <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                            <input
                              type={showConfirmPw ? "text" : "password"} required value={form.confirmPassword ?? ""} onChange={set("confirmPassword")}
                              placeholder="Re-enter your password"
                              autoComplete="new-password"
                              className={`${inputCls} pr-10`}
                              style={inputStyle}
                            />
                            <button type="button" onClick={() => setShowConfirmPw(v => !v)}
                              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                            >
                              {showConfirmPw ? <EyeOff size={15} /> : <Eye size={15} />}
                            </button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Consent checkboxes — register only */}
                  <AnimatePresence initial={false}>
                    {mode === "register" && (
                      <motion.div key="consent"
                        initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden space-y-3"
                      >
                        {/* Medical Disclaimer */}
                        <label className="flex items-start gap-3 cursor-pointer group">
                          <div className="mt-0.5 shrink-0">
                            <input
                              type="checkbox"
                              checked={agreeDisclaimer}
                              onChange={e => setAgreeDisclaimer(e.target.checked)}
                              className="w-4 h-4 rounded border-gray-300 accent-[#1a3d2b] cursor-pointer"
                            />
                          </div>
                          <span className="text-xs text-gray-600 leading-relaxed">
                            I have read and agree to the{" "}
                            <a href="/medical-disclaimer" target="_blank" rel="noopener noreferrer"
                              className="text-[#1a3d2b] font-semibold underline underline-offset-2 hover:text-[#1a3d2b]/80"
                              onClick={e => e.stopPropagation()}>
                              Privacy & Medical Data Disclaimer
                            </a>
                          </span>
                        </label>

                        {/* Terms & Privacy Policy */}
                        <label className="flex items-start gap-3 cursor-pointer group">
                          <div className="mt-0.5 shrink-0">
                            <input
                              type="checkbox"
                              checked={agreeTerms}
                              onChange={e => setAgreeTerms(e.target.checked)}
                              className="w-4 h-4 rounded border-gray-300 accent-[#1a3d2b] cursor-pointer"
                            />
                          </div>
                          <span className="text-xs text-gray-600 leading-relaxed">
                            I agree to the{" "}
                            <a href="/terms" target="_blank" rel="noopener noreferrer"
                              className="text-[#1a3d2b] font-semibold underline underline-offset-2 hover:text-[#1a3d2b]/80"
                              onClick={e => e.stopPropagation()}>
                              Terms & Conditions
                            </a>
                            {" "}and{" "}
                            <a href="/privacy-policy" target="_blank" rel="noopener noreferrer"
                              className="text-[#1a3d2b] font-semibold underline underline-offset-2 hover:text-[#1a3d2b]/80"
                              onClick={e => e.stopPropagation()}>
                              Privacy Policy
                            </a>
                          </span>
                        </label>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Forgot password link — email login mode only */}
                  {mode === "login" && loginMethod === "email" && (
                    <div className="text-right -mt-1">
                      <button type="button"
                        onClick={() => { setMode("forgot"); setError(""); setSuccess(""); setForgotEmail(form.email); }}
                        className="text-xs text-primary/80 hover:text-primary font-medium underline underline-offset-2 transition-colors">
                        Forgot password?
                      </button>
                    </div>
                  )}

                  <button type="submit" disabled={loading || otpSending}
                    className="w-full text-white py-3.5 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-60 shadow-lg cursor-pointer"
                    style={{ background: "#D95B2F" }}
                  >
                    {(loading || otpSending)
                      ? <span className="w-5 h-5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                      : <>
                          <span>
                            {mode === "register"
                              ? "Create Account"
                              : loginMethod === "mobile"
                                ? (otpSent ? "Verify OTP" : "Send OTP")
                                : "Sign In to Portal"}
                          </span>
                          <ArrowRight size={15} />
                        </>
                    }
                  </button>
                </form>
                )}
              </motion.div>
            </AnimatePresence>

            <RecaptchaLegalNotice className="mt-6 text-center" />

            <div className="mt-6 text-center">
              <a href="/" className="text-sm text-muted-foreground hover:text-primary transition-colors inline-flex items-center gap-1.5">
                <Sparkles size={13} /> Back to Susruta Hospital Website
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}