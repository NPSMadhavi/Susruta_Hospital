import { patientError } from '@/lib/patient-feedback';
import { pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";
import { t } from "@/lib/i18n";

import React, { useState, useEffect, useMemo } from "react";
import { useLocation, useSearch } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { Leaf, Mail, Lock, Eye, EyeOff, User, ArrowRight, Sparkles, Globe, CheckCircle2, KeyRound, ChevronDown, MapPin, Loader2 } from "lucide-react";
import { Country, State, City } from "country-state-city";
import { SearchableCombobox } from "@/components/SearchableCombobox";
import logoImg from "@assets/logo_1773840200056.png";
import { patientApi } from "@/lib/patient-api";
import { COUNTRIES, normalizePatientEmail, validatePatientPhone, checkPasswordRequirements, validatePatientPassword } from "@workspace/patient-contact";
import { executeRecaptcha, RecaptchaLegalNotice } from "@/lib/recaptcha";

type Mode = "login" | "register" | "forgot" | "reset";
type LoginMethod = "email" | "mobile";

const defaultForm = {
  name: "",
  dateOfBirth: "",
  gender: "",
  country: "India",
  state: "",
  city: "",
  postalCode: "",
  address: "",
  email: "",
  phone: "",
  countryCode: "IN",
  confirmPassword: "",
  password: "",
};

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
  usePatientLanguage();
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
    <p className="mt-2 text-xs text-red-600">{pt("auth.password_must_start_with_a_capital_letter_and_contain_small_letters_numbers_symbols_a")}</p>
  );
}

export default function PortalLogin() {
  usePatientLanguage();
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

  const selectedMobileCountry = COUNTRIES.find(c => c.code === mobileCountryCode) ?? COUNTRIES[0];

  const [postalLookupLoading, setPostalLookupLoading] = useState(false);
  const [postalSuggestions, setPostalSuggestions] = useState<Array<{ countryCode: string; country: string; state: string; city: string; label: string }>>([]);
  const [postalStatusMsg, setPostalStatusMsg] = useState("");
  const [postalDropdownOpen, setPostalDropdownOpen] = useState(false);
  const postalContainerRef = React.useRef<HTMLDivElement>(null);
  const postalDebounceRef = React.useRef<number | null>(null);
  const [passwordError, setPasswordError] = useState("");
  const [confirmPasswordError, setConfirmPasswordError] = useState("");

  const allCountries = useMemo(() => Country.getAllCountries(), []);
  const countryOptions = useMemo(
    () => allCountries.map((c) => ({ value: c.name, label: c.name })),
    [allCountries],
  );
  const selectedLocationCountryObj = useMemo(
    () => allCountries.find((c) => c.name.toLowerCase() === (form.country || "").trim().toLowerCase()) || null,
    [allCountries, form.country],
  );
  const activeCountryIso = selectedLocationCountryObj?.isoCode || form.countryCode || "IN";
  const selectedCountry = COUNTRIES.find(c => c.code === activeCountryIso) ?? null;
  const phoneDialPrefix =
    selectedCountry?.dial ||
    (selectedLocationCountryObj?.phonecode ? `+${selectedLocationCountryObj.phonecode.replace(/^\+/, "")}` : "+91");
  const phoneFlag = selectedCountry?.flag || selectedLocationCountryObj?.flag || "🌐";
  const phoneMaxLength = selectedCountry?.maxLength ?? 15;
  const phonePlaceholder = selectedCountry?.placeholder ?? "Enter phone number";
  const statesForSelectedCountry = useMemo(
    () => (selectedLocationCountryObj ? State.getStatesOfCountry(selectedLocationCountryObj.isoCode) : []),
    [selectedLocationCountryObj],
  );
  const stateOptions = useMemo(
    () => statesForSelectedCountry.map((s) => ({ value: s.name, label: s.name })),
    [statesForSelectedCountry],
  );
  const selectedStateObj = useMemo(
    () => statesForSelectedCountry.find((s) => s.name.toLowerCase() === (form.state || "").trim().toLowerCase()) || null,
    [statesForSelectedCountry, form.state],
  );
  const cityOptions = useMemo(() => {
    if (!selectedLocationCountryObj || !selectedStateObj) return [];
    return City.getCitiesOfState(selectedLocationCountryObj.isoCode, selectedStateObj.isoCode).map((ci) => ({
      value: ci.name,
      label: ci.name,
    }));
  }, [selectedLocationCountryObj, selectedStateObj]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (postalContainerRef.current && !postalContainerRef.current.contains(e.target as Node)) {
        setPostalDropdownOpen(false);
      }
    }
    if (postalDropdownOpen) {
      document.addEventListener("mousedown", handleOutsideClick);
      return () => document.removeEventListener("mousedown", handleOutsideClick);
    }
    return undefined;
  }, [postalDropdownOpen]);

  useEffect(() => {
    return () => {
      if (postalDebounceRef.current) window.clearTimeout(postalDebounceRef.current);
    };
  }, []);

  async function runPostalLookup(rawCode: string, explicitIso?: string) {
    const code = rawCode.trim();
    if (!/^\d{6}$/.test(code)) {
      setPostalSuggestions([]);
      setPostalStatusMsg("");
      setPostalDropdownOpen(false);
      return;
    }
    setPostalLookupLoading(true);
    setPostalStatusMsg("");
    try {
      const iso = explicitIso || selectedLocationCountryObj?.isoCode || "IN";
      const res = await patientApi.postalLookup(code, iso);
      if (res.found && res.suggestions.length > 0) {
        setPostalSuggestions(res.suggestions);
        if (res.suggestions.length === 1) {
          const first = res.suggestions[0];
          setForm((f) => ({
            ...f,
            country: first.country || f.country,
            countryCode: first.countryCode || f.countryCode,
            state: first.state || f.state,
            city: first.city || f.city,
          }));
          setPostalDropdownOpen(false);
          setPostalStatusMsg(pt("auth.postal_autofilled"));
        } else {
          const first = res.suggestions[0];
          setForm((f) => ({
            ...f,
            country: first.country || f.country,
            countryCode: first.countryCode || f.countryCode,
            state: first.state || f.state,
          }));
          setPostalDropdownOpen(true);
          setPostalStatusMsg(pt("auth.postal_multiple_cities"));
        }
      } else {
        setPostalSuggestions([]);
        setPostalDropdownOpen(false);
        setPostalStatusMsg(pt("auth.postal_no_match"));
      }
    } catch {
      setPostalSuggestions([]);
      setPostalDropdownOpen(false);
      setPostalStatusMsg(pt("auth.postal_lookup_unavailable"));
    } finally {
      setPostalLookupLoading(false);
    }
  }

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
      const cscMatch = allCountries.find(c => c.isoCode === code);
      const match = COUNTRIES.find(c => c.code === code);
      if (match || cscMatch) {
        setForm(f => ({
          ...f,
          countryCode: cscMatch?.isoCode || match?.code || f.countryCode,
          country: cscMatch?.name || match?.name || f.country,
        }));
      }
    });
  }, []);

  useEffect(() => {
    const err = params.get("error");
    if (err === "expired_token") setError(pt("auth.this_verification_link_has_expired_please_sign_in_and_request_a_new_one"));
    else if (err === "invalid_token") setError(pt("auth.this_verification_link_is_invalid"));
    else if (err === "already_used_token") setError("This verification link has already been used. Please sign in or request a new verification email.");
    const deact = params.get("deactivated");
    if (deact === "true" || deact === "1") setSuccess(pt("auth.your_account_has_been_deactivated_you_can_sign_in_and_reactivate_it_anytime"));
  }, [search]);

  async function submitForgot(e: React.FormEvent) {
    e.preventDefault();
    if (!forgotEmail.trim()) { setError(pt("auth.please_enter_your_email_address")); return; }
    setLoading(true); setError("");
    try {
      const recaptchaToken = await executeRecaptcha("patient_forgot_password");
      await patientApi.forgotPassword(forgotEmail.trim(), recaptchaToken);
      setSuccess(pt("auth.if_an_account_exists_for_that_email_a_reset_link_has_been_sent_please_check_your_inbo"));
    } catch {
      setSuccess(pt("auth.if_an_account_exists_for_that_email_a_reset_link_has_been_sent_please_check_your_inbo"));
    } finally { setLoading(false); }
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    const passwordValidation = validatePatientPassword(newPassword);
    if (!passwordValidation.valid) { setError(passwordValidation.message); return; }
    if (newPassword !== confirmNewPassword) { setError(pt("auth.passwords_do_not_match")); return; }
    setLoading(true); setError("");
    try {
      const recaptchaToken = await executeRecaptcha("patient_reset_password");
      await patientApi.resetPassword(resetToken!, newPassword, recaptchaToken);
      setSuccess(pt("auth.your_password_has_been_reset_successfully_please_sign_in_with_your_new_password"));
      setMode("login");
      setNewPassword("");
      setConfirmNewPassword("");
      if (typeof window !== "undefined" && window.history?.replaceState) {
        const u = new URL(window.location.href);
        u.searchParams.delete("reset_token");
        window.history.replaceState({}, document.title, u.pathname + (u.search ? u.search : ""));
      }
    } catch (err: any) {
      setError(patientError(err?.message || "This reset link is invalid or has expired. Please request a new one.", err));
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
      setError(patientError(phoneValidation.message));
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
      setError(patientError(err?.message || "Failed to send OTP. Please try again.", err));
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
      setError(pt("auth.mobile_enter_complete_otp"));
      return;
    }

    const phoneValidation = validatePatientPhone(mobilePhone, selectedMobileCountry.code);
    if (!phoneValidation.valid) {
      setError(patientError(phoneValidation.message));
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
      setError(patientError(err?.message || "Invalid or expired OTP. Please try again.", err));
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
    setPasswordError("");
    setConfirmPasswordError("");
    if (mode === "register") {
      if (!form.dateOfBirth) {
        setError(pt("auth.please_select_your_date_of_birth"));
        return;
      }
      const dobDate = new Date(form.dateOfBirth);
      const today = new Date();
      if (isNaN(dobDate.getTime()) || dobDate > today) {
        setError(pt("auth.please_enter_a_valid_date_of_birth"));
        return;
      }
      if (!form.gender) {
        setError(pt("auth.please_select_your_gender"));
        return;
      }
      if (!form.country || !form.country.trim()) {
        setError(pt("public.please_select_your_country"));
        return;
      }
      if (!form.state || !form.state.trim()) {
        setError(pt("public.please_select_or_enter_your_state_province"));
        return;
      }
      if (!form.city || !form.city.trim()) {
        setError(pt("public.please_select_or_enter_your_city"));
        return;
      }
      const passwordValidation = validatePatientPassword(form.password);
      if (!passwordValidation.valid) {
        setPasswordError(passwordValidation.message);
        return;
      }
      if (form.password !== form.confirmPassword) {
        setConfirmPasswordError(pt("auth.passwords_do_not_match"));
        return;
      }
      if (!agreeDisclaimer) { setError(pt("auth.please_read_and_accept_the_privacy_medical_data_disclaimer_to_continue")); return; }
      if (!agreeTerms) { setError(pt("auth.please_accept_the_terms_conditions_and_privacy_policy_to_continue")); return; }

      const normalizedEmail = normalizePatientEmail(form.email);
      if (!normalizedEmail) { setError(pt("auth.please_enter_a_valid_email_address")); return; }
      const phoneValidation = validatePatientPhone(form.phone, activeCountryIso);
      if (!phoneValidation.valid) { setError(phoneValidation.message); return; }

      setLoading(true);
      try {
        const recaptchaToken = await executeRecaptcha("patient_register");
        await patientApi.register({
          name: form.name.trim(),
          dateOfBirth: form.dateOfBirth,
          gender: form.gender,
          country: form.country.trim(),
          state: form.state.trim(),
          city: form.city.trim(),
          postalCode: form.postalCode.trim() || undefined,
          address: form.address.trim() || undefined,
          email: normalizedEmail,
          phone: phoneValidation.e164,
          countryCode: activeCountryIso,
          password: form.password,
        }, recaptchaToken);
        navigate(nextUrl, { replace: true });
      } catch (err: any) {
        setError(patientError(err?.message || "Something went wrong. Please try again.", err));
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
      setError(patientError(err?.message || "Something went wrong. Please try again.", err));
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
      setError(patientError(err?.message || "Failed to reactivate account. Please verify your credentials.", err));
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
            <h2 className="text-[20px] md:text-[32px] font-serif font-bold mb-4">{pt("auth.your_health_your_journey")}</h2>
            <p className="text-white/75 text-base leading-6 mb-10">{pt("auth.access_your_ayurvedic_care_records_track_appointments_and_stay_connected_with_dr_p_mu")}</p>
           <div className="grid grid-cols-2 gap-4 text-left">
  {[
    {
      icon: "/calendar-no-date.png",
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
        {patientText(f.title)}
      </div>

      <div className="text-white/60 text-xs mt-0.5">
        {patientText(f.desc)}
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
          <span className="text-white font-semibold text-sm">{pt("auth.patient_portal")}</span>
        </div>

        <div className="flex-1 flex flex-col items-center min-h-full p-6 py-8 lg:py-10">
          <div className="w-full max-w-[440px] my-auto">
            <div className="text-center mb-7">
              <img src={logoImg} alt={pt("hospital.name")} className="h-10 w-auto object-contain mx-auto mb-4" />
              <p className="text-muted-foreground text-sm mb-10">{pt("auth.patient_portal")}</p>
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
                        {m === "login" ? pt("auth.sign_in") : pt("auth.create_account")}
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
                      {mode === "forgot" ? pt("auth.forgot_your_password") : pt("auth.set_a_new_password")}
                    </h2>

                    <p className="text-sm text-muted-foreground mt-1 font-['DM_Sans',sans-serif]">
                      {mode === "forgot"
                        ? pt("auth.enter_your_registered_email_and_we_ll_send_you_a_reset_link")
                        : pt("auth.choose_a_strong_password_for_your_account")}
                    </p>
                  </div>
                )}

                {error && (
                  <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
                    className="mb-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">
                    {patientText(error)}
                  </motion.div>
                )}

                {canReactivate && (
                  <div className="mb-4 p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-2.5">
                    <p className="text-xs text-amber-900 font-medium">{pt("auth.this_account_is_currently_deactivated_would_you_like_to_reactivate_it_now_and_sign_in")}</p>
                    <button
                      type="button"
                      onClick={handleReactivate}
                      disabled={loading}
                      className="w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg transition-colors shadow-sm disabled:opacity-50 flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer"
                    >
                      {loading ? <Loader2 size={13} className="animate-spin" /> : null}{pt("auth.reactivate_sign_in")}</button>
                  </div>
                )}

                {success && (
                  <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
                    className="mb-4 bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm rounded-xl px-4 py-3 flex items-start gap-2">
                    <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                    <span>{patientText(success)}</span>
                  </motion.div>
                )}

                {/* ── Forgot password form ── */}
                {mode === "forgot" && !success && (
                  <form onSubmit={submitForgot} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.email_address")}</label>
                      <div className="relative">
                        <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <input type="email" required value={forgotEmail} onChange={e => setForgotEmail(e.target.value)}
                          placeholder="you@example.com" autoComplete="email" className={inputCls} style={inputStyle} />
                      </div>
                    </div>
                    <button type="submit" disabled={loading}
                      className="w-full py-3 rounded-xl bg-[#D95B2F] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#D95B2F]/90 disabled:opacity-60 transition-all shadow-sm shadow-[#D95B2F]/20">
                      {loading ? pt("auth.sending") : pt("auth.send_reset_link")}
                      {!loading && <ArrowRight size={15} />}
                    </button>
                    <button type="button" onClick={() => { setMode("login"); setError(""); setSuccess(""); }}
                      className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors">{pt("auth.back_to_sign_in")}</button>
                  </form>
                )}

                {mode === "forgot" && success && (
                  <button onClick={() => { setMode("login"); setSuccess(""); setForgotEmail(""); }}
                    className="w-full py-3 rounded-xl border border-border text-sm font-semibold text-foreground hover:bg-muted/40 transition-all">{pt("auth.back_to_sign_in")}</button>
                )}

                {/* ── Reset password form ── */}
                {mode === "reset" && (
                  <form onSubmit={submitReset} className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.new_password")}</label>
                      <div className="relative">
                        <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <input type={showPw ? "text" : "password"} required value={newPassword}
                          onChange={e => setNewPassword(e.target.value)}
                          placeholder={pt("auth.at_least_6_characters")} autoComplete="new-password"
                          className={`${inputCls} pr-10`} style={inputStyle} />
                        <button type="button" onClick={() => setShowPw(v => !v)}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors" aria-label={patientText(showPw ? 'Hide password' : 'Show password')}>
                          {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                      <PasswordRequirementsGuide password={newPassword} />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.confirm_password")}</label>
                      <div className="relative">
                        <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                        <input type={showConfirmPw ? "text" : "password"} required value={confirmNewPassword}
                          onChange={e => setConfirmNewPassword(e.target.value)}
                          placeholder={pt("auth.re_enter_your_new_password")} autoComplete="new-password"
                          className={`${inputCls} pr-10`} style={inputStyle} />
                        <button type="button" onClick={() => setShowConfirmPw(v => !v)}
                          className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors" aria-label={patientText(showConfirmPw ? 'Hide password' : 'Show password')}>
                          {showConfirmPw ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>
                    <button type="submit" disabled={loading}
                      className="w-full py-3 rounded-xl bg-[#D95B2F] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#c44e25] disabled:opacity-60 transition-all shadow-sm shadow-[#D95B2F]/20">
                      {loading ? pt("auth.updating") : pt("auth.set_new_password")}
                      {!loading && <ArrowRight size={15} />}
                    </button>
                  </form>
                )}

                {/* ── Main login / register form ── */}
                {(mode === "login" || mode === "register") && (
                <form onSubmit={submit} className="space-y-4">
                  {/* Auth method selector — login mode only */}
                  {mode === "login" && (
                    <div className="flex items-center gap-6 mb-1 pb-4" role="radiogroup" aria-label={pt("auth.sign_in_method")}>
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
                        <span>{pt("form.email")}</span>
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
                        <span>{pt("auth.mobile_number_login")}</span>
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
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.full_name")}</label>
                          <div className="relative">
                            <User size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                            <input type="text" required value={form.name ?? ""} onChange={set("name")}
                              placeholder={pt("auth.your_full_name")} autoComplete="name" className={inputCls} style={inputStyle} />
                          </div>
                        </div>

                        {/* Date of Birth & Gender */}
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.date_of_birth")}</label>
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
                            <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.gender")}</label>
                            <div className="relative">
                              <select
                                value={form.gender ?? ""}
                                onChange={set("gender")}
                                required
                                className="w-full pl-3.5 pr-10 py-3 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all appearance-none cursor-pointer"
                                style={inputStyle}
                              >
                                <option value="" disabled>{pt("auth.select_the_gender")}</option>
                                <option value="Male">{pt("auth.male")}</option>
                                <option value="Female">{pt("auth.female")}</option>
                                <option value="Other">{pt("auth.other")}</option>
                              </select>
                              <ChevronDown size={15} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none z-10" />
                            </div>
                          </div>
                        </div>

                        {/* PIN Code / ZIP Code (Optional — auto-lookup on 6-digit Indian PIN) */}
                        <div ref={postalContainerRef} className="relative">
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">
                            {pt("auth.postal_code")} <span className="text-xs font-normal text-muted-foreground">{pt("auth.postal_code_optional_hint")}</span>
                          </label>
                          <div className="relative">
                            <MapPin size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                            <input
                              type="text"
                              value={form.postalCode ?? ""}
                              onFocus={() => {
                                if (postalSuggestions.length > 1) setPostalDropdownOpen(true);
                              }}
                              onChange={(e) => {
                                const val = e.target.value;
                                setForm((f) => ({ ...f, postalCode: val }));
                                if (postalDebounceRef.current) {
                                  window.clearTimeout(postalDebounceRef.current);
                                  postalDebounceRef.current = null;
                                }
                                const trimmed = val.trim();
                                if (/^\d{6}$/.test(trimmed)) {
                                  postalDebounceRef.current = window.setTimeout(() => {
                                    runPostalLookup(trimmed, "IN");
                                  }, 350);
                                } else {
                                  setPostalLookupLoading(false);
                                  setPostalSuggestions([]);
                                  setPostalStatusMsg("");
                                  setPostalDropdownOpen(false);
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setPostalDropdownOpen(false);
                              }}
                              placeholder={pt("profile.postal_code_placeholder")}
                              className="w-full pl-9 pr-10 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all"
                              style={inputStyle}
                            />
                            {postalLookupLoading && (
                              <Loader2 size={15} className="animate-spin text-[#D95B2F] absolute right-3.5 top-1/2 -translate-y-1/2" />
                            )}
                          </div>

                          {postalDropdownOpen && postalSuggestions.length > 0 && (
                            <div className="absolute left-0 right-0 z-50 mt-1.5 rounded-xl border border-border bg-white shadow-xl max-h-56 overflow-y-auto py-1">
                              {postalSuggestions.map((s, idx) => (
                                <button
                                  key={`${s.label}-${idx}`}
                                  type="button"
                                  onClick={() => {
                                    setForm((f) => ({
                                      ...f,
                                      country: s.country || f.country,
                                      countryCode: s.countryCode || f.countryCode,
                                      state: s.state || f.state,
                                      city: s.city || f.city,
                                    }));
                                    setPostalDropdownOpen(false);
                                    setPostalStatusMsg(pt("auth.postal_autofilled"));
                                  }}
                                  className="w-full text-left px-3.5 py-2 text-xs font-medium text-foreground hover:bg-[#FFF2EC] hover:text-[#D95B2F] transition-colors cursor-pointer flex items-center gap-2"
                                >
                                  <MapPin size={13} className="text-[#D95B2F] shrink-0" />
                                  <span className="truncate">{s.label}</span>
                                </button>
                              ))}
                            </div>
                          )}

                          {postalStatusMsg && (
                            <p className="mt-1 text-xs text-muted-foreground">{postalStatusMsg}</p>
                          )}
                        </div>

                        {/* Country, State, City */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.country")}</label>
                          <SearchableCombobox
                            value={form.country ?? ""}
                            onChange={(nextCountry) => {
                              const matched = allCountries.find(
                                (c) => c.name.toLowerCase() === nextCountry.trim().toLowerCase(),
                              );
                              const nextIso = matched?.isoCode || form.countryCode;
                              const isSame = nextCountry.toLowerCase() === (form.country || "").toLowerCase();
                              setForm((f) => ({
                                ...f,
                                country: nextCountry,
                                countryCode: nextIso,
                                state: isSame ? f.state : "",
                                city: isSame ? f.city : "",
                                phone: isSame ? f.phone : "",
                              }));
                            }}
                            options={countryOptions}
                            placeholder={pt("profile.select_country")}
                            searchPlaceholder={pt("profile.search_countries")}
                            icon={<Globe size={15} />}
                          />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.state_province")}</label>
                            <SearchableCombobox
                              value={form.state ?? ""}
                              onChange={(nextState) => {
                                setForm((f) => ({
                                  ...f,
                                  state: nextState,
                                  city: nextState.toLowerCase() === (f.state || "").toLowerCase() ? f.city : "",
                                }));
                              }}
                              options={stateOptions}
                              placeholder={pt("profile.select_or_type_state")}
                              searchPlaceholder={pt("profile.search_or_type_state")}
                              creatable
                              disabled={!form.country}
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.city")}</label>
                            <SearchableCombobox
                              value={form.city ?? ""}
                              onChange={(nextCity) => setForm((f) => ({ ...f, city: nextCity }))}
                              options={cityOptions}
                              placeholder={pt("profile.select_or_type_city")}
                              searchPlaceholder={pt("profile.search_or_type_city")}
                              creatable
                              disabled={!form.country || !form.state}
                            />
                          </div>
                        </div>

                        {/* Full Address (Optional) */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">
                            {pt("auth.full_address")} <span className="text-xs font-normal text-muted-foreground">{pt("auth.optional")}</span>
                          </label>
                          <div className="relative">
                            <MapPin size={15} className="absolute left-3.5 top-3.5 text-muted-foreground pointer-events-none z-10" />
                            <textarea
                              rows={2}
                              value={form.address ?? ""}
                              onChange={(e) => setForm(f => ({ ...f, address: e.target.value }))}
                              placeholder={pt("auth.enter_your_full_address")}
                              className="w-full pl-9 pr-4 py-2.5 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-all resize-none"
                              style={inputStyle}
                            />
                          </div>
                        </div>

                        {/* Phone with read-only dial code prefix */}
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.phone_number")}</label>
                          <div className="flex border border-border rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-primary/30 focus-within:border-primary transition-all" style={inputStyle}>
                            <div
                              aria-readonly="true"
                              className="flex items-center gap-1.5 px-3 bg-muted/40 border-r border-border shrink-0 text-sm font-medium text-foreground/70 select-none"
                            >
                              <span>{phoneFlag}</span>
                              <span>{phoneDialPrefix}</span>
                            </div>
                            <input
                              type="tel"
                              required
                              value={form.phone ?? ""}
                              onChange={(e) => {
                                const val = e.target.value.replace(/\D/g, "").slice(0, phoneMaxLength);
                                setForm(f => ({ ...f, phone: val }));
                              }}
                              maxLength={phoneMaxLength}
                              placeholder={phonePlaceholder}
                              autoComplete="tel"
                              inputMode="numeric"
                              className="flex-1 px-3 py-3 bg-transparent text-sm focus:outline-none tracking-wider"
                            />
                          </div>
                          {selectedCountry ? (
                            <p className="mt-1.5 text-xs text-muted-foreground">{pt("auth.enter")}{" "}{patientText(selectedCountry.localFormat)}{" "}{pt("auth.after")}{" "}{phoneDialPrefix} ({(form.phone ?? "").length}/{phoneMaxLength}{" "}{pt("auth.numbers")}</p>
                          ) : (
                            <p className="mt-1.5 text-xs text-muted-foreground">Enter your mobile number after {phoneDialPrefix}</p>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Mobile Number Login fields */}
                  {mode === "login" && loginMethod === "mobile" && (
                    <>
                      {!otpSent ? (
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.mobile_number_required")}</label>
                          <div className="flex border border-border rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-primary/30 focus-within:border-primary transition-all" style={inputStyle}>
                            <div className="relative flex items-center gap-1.5 px-3 bg-muted/40 border-r border-border shrink-0 text-sm font-medium text-foreground/80 select-none">
                              <span>{selectedMobileCountry.flag}</span>
                              <span>{selectedMobileCountry.dial}</span>
                              <ChevronDown size={13} className="text-muted-foreground" />
                              <select
                                aria-label={pt("auth.mobile_country_code")}
                                value={mobileCountryCode}
                                onChange={handleMobileCountryChange}
                                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                              >
                                {COUNTRIES.map(c => (
                                  <option key={c.code} value={c.code}>
                                    {c.flag} {patientText(c.name)} ({c.dial})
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
                              placeholder={selectedMobileCountry.code === "IN" ? pt("auth.mobile_number_placeholder") : selectedMobileCountry.placeholder}
                              autoComplete="tel-national"
                              inputMode="numeric"
                              className="flex-1 min-w-0 px-3 py-3 bg-transparent text-sm focus:outline-none tracking-wider"
                            />
                          </div>
                        </div>
                      ) : (
                        <div>
                          <label className="block text-sm font-medium text-foreground/80 mb-2">{pt("auth.mobile_enter_otp")}</label>
                          <div className="grid grid-cols-6 gap-2 sm:gap-2.5">
                            {otpDigits.map((digit, idx) => (
                              <input
                                key={idx}
                                ref={(el) => { otpInputRefs.current[idx] = el; }}
                                type="text"
                                inputMode="numeric"
                                autoComplete={idx === 0 ? "one-time-code" : "off"}
                                maxLength={6}
                                aria-label={pt("auth.mobile_otp_digit", {v0: idx + 1})}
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
                            <span>{pt("auth.mobile_otp_sent_to", {v0: maskedMobile})}</span>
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
                                {pt("auth.mobile_change_number")}
                              </button>
                              {resendCooldown > 0 ? (
                                <span className="tabular-nums">
                                  {pt("auth.mobile_resend_countdown", {v0: formatCountdown(resendCooldown)})}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={otpSending}
                                  onClick={() => handleSendOtp(true)}
                                  className="text-[#D95B2F] hover:text-[#D95B2F]/80 font-semibold underline underline-offset-2 disabled:opacity-50 transition-colors"
                                >
                                  {otpSending ? pt("auth.sending") : pt("auth.mobile_resend_otp")}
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
                    <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.email_address")}</label>
                    <div className="relative">
                      <Mail size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input type="email" required value={form.email ?? ""} onChange={set("email")}
                        placeholder="you@example.com" autoComplete="email" className={inputCls} style={inputStyle} />
                    </div>
                  </div>

                  {/* Password */}
                  <div>
                    <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.password")}</label>
                    <div className="relative">
                      <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                      <input
                        type={showPw ? "text" : "password"}
                        required
                        value={form.password ?? ""}
                        onChange={(e) => {
                          const nextPw = e.target.value;
                          setForm((f) => ({ ...f, password: nextPw }));
                          if (passwordError && validatePatientPassword(nextPw).valid) {
                            setPasswordError("");
                          }
                          if (confirmPasswordError && nextPw === form.confirmPassword) {
                            setConfirmPasswordError("");
                          }
                        }}
                        placeholder={mode === "register" ? pt("auth.create_a_password_min_6_chars") : pt("auth.your_password")}
                        autoComplete={mode === "login" ? "current-password" : "new-password"}
                        className={`${inputCls} pr-10`}
                        style={inputStyle}
                      />
                      <button type="button" onClick={() => setShowPw(v => !v)}
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                       aria-label={patientText(showPw ? 'Hide password' : 'Show password')}>
                        {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    {mode === "register" && passwordError ? (
                      <p className="mt-2 text-xs text-red-600">{patientText(passwordError)}</p>
                    ) : (
                      mode === "register" && <PasswordRequirementsGuide password={form.password} />
                    )}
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
                          <label className="block text-sm font-medium text-foreground/80 mb-1.5">{pt("auth.confirm_password")}</label>
                          <div className="relative">
                            <Lock size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                            <input
                              type={showConfirmPw ? "text" : "password"}
                              required
                              value={form.confirmPassword ?? ""}
                              onChange={(e) => {
                                const nextConfirm = e.target.value;
                                setForm((f) => ({ ...f, confirmPassword: nextConfirm }));
                                if (confirmPasswordError && nextConfirm === form.password) {
                                  setConfirmPasswordError("");
                                }
                              }}
                              placeholder={pt("auth.re_enter_your_password")}
                              autoComplete="new-password"
                              className={`${inputCls} pr-10`}
                              style={inputStyle}
                            />
                            <button type="button" onClick={() => setShowConfirmPw(v => !v)}
                              className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                             aria-label={patientText(showConfirmPw ? 'Hide password' : 'Show password')}>
                              {showConfirmPw ? <EyeOff size={15} /> : <Eye size={15} />}
                            </button>
                          </div>
                          {confirmPasswordError && (
                            <p className="mt-2 text-xs text-red-600">{patientText(confirmPasswordError)}</p>
                          )}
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
                          <span className="text-xs text-gray-600 leading-relaxed">{pt("auth.i_have_read_and_agree_to_the")}{" "}
                            <a href="/medical-disclaimer" lang="en" target="_blank" rel="noopener noreferrer"
                              className="text-[#1a3d2b] font-semibold underline underline-offset-2 hover:text-[#1a3d2b]/80"
                              onClick={e => e.stopPropagation()}>{t("auth.privacy_medical_data_disclaimer", "en")}</a>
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
                          <span className="text-xs text-gray-600 leading-relaxed">{pt("auth.i_agree_to_the")}{" "}
                            <a href="/terms" lang="en" target="_blank" rel="noopener noreferrer"
                              className="text-[#1a3d2b] font-semibold underline underline-offset-2 hover:text-[#1a3d2b]/80"
                              onClick={e => e.stopPropagation()}>{t("auth.terms_conditions", "en")}</a>
                            {" "}{pt("auth.and")}{" "}
                            <a href="/privacy-policy" lang="en" target="_blank" rel="noopener noreferrer"
                              className="text-[#1a3d2b] font-semibold underline underline-offset-2 hover:text-[#1a3d2b]/80"
                              onClick={e => e.stopPropagation()}>{t("auth.privacy_policy", "en")}</a>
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
                        className="text-xs text-primary/80 hover:text-primary font-medium underline underline-offset-2 transition-colors">{pt("auth.forgot_password")}</button>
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
                              ? pt("auth.create_account")
                              : loginMethod === "mobile"
                                ? (otpSent ? pt("auth.mobile_verify_otp") : pt("auth.mobile_send_otp"))
                                : pt("auth.sign_in_to_portal")}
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
                <Sparkles size={13} />{" "}{pt("auth.back_to_susruta_hospital_website")}</a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
