import { patientError } from '@/lib/patient-feedback';
import { patientLocale, patientLanguage, pt, patientText, usePatientLanguage } from "@/lib/patient-i18n";

import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  User, Mail, Phone, Hash, Pencil, CheckCircle2, AlertCircle,
  Loader2, ShieldCheck, X, RotateCcw, KeyRound, MapPin, Download, AlertTriangle, Clock,
  Calendar, Settings, Shield, Trash2, Camera, Globe, Building2
} from "lucide-react";
import { Country, State, City } from "country-state-city";
import { SearchableCombobox } from "@/components/SearchableCombobox";
import { InputOTP, InputOTPGroup, InputOTPSlot, InputOTPSeparator } from "@/components/ui/input-otp";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useScrollLock } from "@/hooks/use-scroll-lock";
import { patientApi } from "@/lib/patient-api";
import { useToast } from "@/hooks/use-toast";
import { ProfileImageLightbox } from "@/components/ProfileImageLightbox";
import { COUNTRIES, validatePatientPhone, detectCountryFromPhone } from "@workspace/patient-contact";
import JSZip from "jszip";
import { generatePrescriptionPdfBlob, type PrintPrescriptionData } from "@/lib/prescription-download";
import { extractDigitalPrescriptionData, parseMedicinesFromNotes } from "@/pages/doctor/appointments";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface PatientProfileData {
  id: number;
  patientCode: string | null;
  name: string;
  dateOfBirth?: string | null;
  age?: number | null;
  gender?: string | null;
  country?: string | null;
  state?: string | null;
  city?: string | null;
  postalCode?: string | null;
  address?: string | null;
  avatarUrl?: string | null;
  email: string;
  phone: string | null;
  emailVerified?: boolean;
}

interface PatientProfileProps {
  patient: PatientProfileData;
  onPatientUpdate: (updated: PatientProfileData) => void;
}

function getDeduplicatedFilename(originalName: string, usedNames: Set<string>): string {
  let cleanName = originalName.replace(/[/\\]/g, "_").replace(/\.\./g, "_").trim();
  if (!cleanName || cleanName === "." || cleanName === "..") {
    cleanName = "attachment";
  }

  const lastDot = cleanName.lastIndexOf(".");
  const baseName = lastDot > 0 ? cleanName.slice(0, lastDot) : cleanName;
  const ext = lastDot > 0 ? cleanName.slice(lastDot) : "";

  let finalName = cleanName;
  let counter = 1;

  while (usedNames.has(finalName.toLowerCase())) {
    finalName = `${baseName}_${counter}${ext}`;
    counter++;
  }

  usedNames.add(finalName.toLowerCase());
  return finalName;
}

function hasAppointmentPrescription(rx: { photoObjectPath?: string | null; notes?: string | null } | null | undefined): boolean {
  if (!rx) return false;
  if (rx.photoObjectPath) return true;
  if (!rx.notes) return false;
  const t = rx.notes.trim();
  if (!t) return false;
  if (t.startsWith("{")) {
    try {
      const parsed = JSON.parse(t);
      if (parsed.token && !parsed.digitalPrescription) return false;
      return !!(parsed.digitalPrescription || (Array.isArray(parsed.formulationRows) && parsed.formulationRows.length > 0) || parsed.diagnosis || (typeof parsed.notes === "string" && parsed.notes.trim().length > 0));
    } catch {
      return false;
    }
  }
  return true;
}

export default function PatientProfile({ patient, onPatientUpdate }: PatientProfileProps) {
  usePatientLanguage();
  const { toast } = useToast();
  // Modal states for editing individual personal info fields
  const [editNameModal, setEditNameModal] = useState(false);
  const [nameInput, setNameInput] = useState(patient.name || "");
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState("");
  const [nameSuccess, setNameSuccess] = useState("");

  // Profile Picture upload / edit / lightbox
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [editAvatarModal, setEditAvatarModal] = useState(false);
  const [previewAnchorRect, setPreviewAnchorRect] = useState<DOMRect | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState("");

  async function handleAvatarFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setAvatarError("Please select a valid image file.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setAvatarError("Image size must be 5 MB or less.");
      return;
    }

    setUploadingAvatar(true);
    setAvatarError("");
    try {
      const base = import.meta.env.BASE_URL.replace(/\/$/, "");
      const urlRes = await fetch(`${base}/api/storage/uploads/request-url`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: file.name,
          size: file.size,
          contentType: file.type,
        }),
      });
      if (!urlRes.ok) {
        const errData = await urlRes.json().catch(() => ({}));
        throw new Error(errData.message || "Failed to request upload URL.");
      }
      const { uploadURL, objectPath } = await urlRes.json();

      const putRes = await fetch(uploadURL, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });
      if (!putRes.ok) {
        throw new Error("Failed to upload image.");
      }

      const avatarUrl = `${base}/api/storage${objectPath}`;
      const res = await patientApi.updateAvatar(avatarUrl);
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.profile_picture_updated") });
        setEditAvatarModal(false);
      }
    } catch (err: any) {
      setAvatarError(patientError(err?.message || "Failed to upload profile picture.", err));
    } finally {
      setUploadingAvatar(false);
      if (avatarInputRef.current) avatarInputRef.current.value = "";
    }
  }

  async function handleRemoveAvatar() {
    setUploadingAvatar(true);
    setAvatarError("");
    try {
      const res = await patientApi.updateAvatar(null);
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.profile_picture_removed") });
        setEditAvatarModal(false);
      }
    } catch (err: any) {
      setAvatarError(patientError(err?.message || "Failed to remove profile picture.", err));
    } finally {
      setUploadingAvatar(false);
    }
  }

  // Edit Date of Birth
  const [editDobModal, setEditDobModal] = useState(false);
  const [dobInput, setDobInput] = useState(patient.dateOfBirth || "");
  const [savingDob, setSavingDob] = useState(false);
  const [dobError, setDobError] = useState("");

  const [editGenderModal, setEditGenderModal] = useState(false);
  const [genderInput, setGenderInput] = useState(patient.gender || "");
  const [savingGender, setSavingGender] = useState(false);
  const [genderError, setGenderError] = useState("");

  const [editPostalCodeModal, setEditPostalCodeModal] = useState(false);
  const [postalCodeInput, setPostalCodeInput] = useState(patient.postalCode || "");
  const [savingPostalCode, setSavingPostalCode] = useState(false);
  const [postalCodeError, setPostalCodeError] = useState("");

  const [editCountryModal, setEditCountryModal] = useState(false);
  const [countryInput, setCountryInput] = useState(patient.country || "");
  const [savingCountry, setSavingCountry] = useState(false);
  const [countryError, setCountryError] = useState("");

  const [editStateModal, setEditStateModal] = useState(false);
  const [stateInput, setStateInput] = useState(patient.state || "");
  const [savingState, setSavingState] = useState(false);
  const [stateError, setStateError] = useState("");

  const [editCityModal, setEditCityModal] = useState(false);
  const [cityInput, setCityInput] = useState(patient.city || "");
  const [savingCity, setSavingCity] = useState(false);
  const [cityError, setCityError] = useState("");

  const [editAddressModal, setEditAddressModal] = useState(false);
  const [addressInput, setAddressInput] = useState(patient.address || "");
  const [savingAddress, setSavingAddress] = useState(false);
  const [addressError, setAddressError] = useState("");
  const [addressSuccess, setAddressSuccess] = useState("");

  const allCountries = useMemo(() => Country.getAllCountries(), []);
  const countryOptions = useMemo(
    () => allCountries.map((c) => ({ value: c.name, label: c.name })),
    [allCountries],
  );
  const matchedCountryObj = useMemo(
    () => allCountries.find((c) => c.name.toLowerCase() === (patient.country || "").trim().toLowerCase()) || null,
    [allCountries, patient.country],
  );
  const statesForPatientCountry = useMemo(
    () => (matchedCountryObj ? State.getStatesOfCountry(matchedCountryObj.isoCode) : []),
    [matchedCountryObj],
  );
  const stateOptions = useMemo(
    () => statesForPatientCountry.map((s) => ({ value: s.name, label: s.name })),
    [statesForPatientCountry],
  );
  const matchedStateObj = useMemo(
    () => statesForPatientCountry.find((s) => s.name.toLowerCase() === (patient.state || "").trim().toLowerCase()) || null,
    [statesForPatientCountry, patient.state],
  );
  const cityOptions = useMemo(() => {
    if (!matchedCountryObj || !matchedStateObj) return [];
    return City.getCitiesOfState(matchedCountryObj.isoCode, matchedStateObj.isoCode).map((ci) => ({
      value: ci.name,
      label: ci.name,
    }));
  }, [matchedCountryObj, matchedStateObj]);

  const [detailsSuccess, setDetailsSuccess] = useState("");

  // Email modal/panel state
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [emailStep, setEmailStep] = useState<"input" | "otp">("input");
  const [newEmail, setNewEmail] = useState("");
  const [emailOtp, setEmailOtp] = useState("");
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [emailSuccess, setEmailSuccess] = useState("");
  const [emailCooldown, setEmailCooldown] = useState(0);

  // Phone modal/panel state
  const [showPhoneModal, setShowPhoneModal] = useState(false);
  const [phoneStep, setPhoneStep] = useState<"input" | "otp">("input");
  const [phoneCountryCode, setPhoneCountryCode] = useState<string>("IN");
  const [newPhone, setNewPhone] = useState("");
  const [phoneOtp, setPhoneOtp] = useState("");
  const [phoneLoading, setPhoneLoading] = useState(false);
  const [phoneError, setPhoneError] = useState("");
  const [phoneSuccess, setPhoneSuccess] = useState("");
  const [phoneCooldown, setPhoneCooldown] = useState(0);

  const phoneCountry = detectCountryFromPhone(patient.phone);
  const selectedPhoneCountry = COUNTRIES.find((c) => c.code === phoneCountryCode) || COUNTRIES[0];

  // Account Settings states
  const [showDeactivateModal, setShowDeactivateModal] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [deactivateError, setDeactivateError] = useState("");

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [submittingDelete, setSubmittingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteSuccess, setDeleteSuccess] = useState(false);

  const [exportLoading, setExportLoading] = useState(false);
  const [exportSuccess, setExportSuccess] = useState("");
  const [exportError, setExportError] = useState("");

  const [pendingDeletionRequest, setPendingDeletionRequest] = useState<{
    id: number;
    createdAt: string;
    cancellationDeadline?: string | null;
    status: string;
    daysRemaining?: number;
    isCancellationActive?: boolean;
  } | null>(null);

  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancellingDeletion, setCancellingDeletion] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const [cancelSuccess, setCancelSuccess] = useState("");

  const isAnyProfileModalOpen =
    editNameModal ||
    editDobModal ||
    editGenderModal ||
    editPostalCodeModal ||
    editCountryModal ||
    editStateModal ||
    editCityModal ||
    editAddressModal ||
    showEmailModal ||
    showPhoneModal ||
    showDeactivateModal ||
    showDeleteModal ||
    showCancelModal;

  useScrollLock(isAnyProfileModalOpen);

  useEffect(() => {
    patientApi.getAccountDeletionRequest()
      .then((res: any) => {
        if (res?.hasPendingRequest && res?.request) {
          setPendingDeletionRequest(res.request);
        } else {
          setPendingDeletionRequest(null);
        }
      })
      .catch(() => {
        setPendingDeletionRequest(null);
      });
  }, []);

  // Sync inputs if patient props change
  useEffect(() => {
    if (!editNameModal) setNameInput(patient.name || "");
  }, [patient.name, editNameModal]);

  useEffect(() => {
    if (!editDobModal) setDobInput(patient.dateOfBirth || "");
  }, [patient.dateOfBirth, editDobModal]);

  useEffect(() => {
    if (!editGenderModal) setGenderInput(patient.gender || "");
  }, [patient.gender, editGenderModal]);

  useEffect(() => {
    if (!editPostalCodeModal) setPostalCodeInput(patient.postalCode || "");
  }, [patient.postalCode, editPostalCodeModal]);

  useEffect(() => {
    if (!editCountryModal) setCountryInput(patient.country || "");
  }, [patient.country, editCountryModal]);

  useEffect(() => {
    if (!editStateModal) setStateInput(patient.state || "");
  }, [patient.state, editStateModal]);

  useEffect(() => {
    if (!editCityModal) setCityInput(patient.city || "");
  }, [patient.city, editCityModal]);

  useEffect(() => {
    if (!editAddressModal) setAddressInput(patient.address || "");
  }, [patient.address, editAddressModal]);

  // Email countdown timer
  useEffect(() => {
    if (emailCooldown <= 0) return;
    const timer = setInterval(() => {
      setEmailCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [emailCooldown]);

  // Phone countdown timer
  useEffect(() => {
    if (phoneCooldown <= 0) return;
    const timer = setInterval(() => {
      setPhoneCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [phoneCooldown]);

  // Save Full Name
  async function handleSaveName() {
    setNameError("");
    setNameSuccess("");
    const trimmed = nameInput.trim();
    if (!trimmed || trimmed.length < 2) {
      setNameError("Please enter your full name (at least 2 characters).");
      return;
    }
    setSavingName(true);
    try {
      const res = await patientApi.updateName(trimmed);
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.full_name_updated_successfully") });
        setEditNameModal(false);
      }
    } catch (err: any) {
      setNameError(patientError(err?.message || "Failed to update name. Please try again.", err));
    } finally {
      setSavingName(false);
    }
  }

  function calculateAgeFromDob(dob?: string | null): number | null {
    if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
    const [y, m, d] = dob.split("-").map(Number);
    const birth = new Date(y, m - 1, d);
    const today = new Date();
    if (isNaN(birth.getTime()) || birth > today) return null;
    let age = today.getFullYear() - y;
    const monthDiff = today.getMonth() - (m - 1);
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < d)) {
      age--;
    }
    return age >= 0 && age <= 120 ? age : null;
  }

  function formatDobDisplay(dob?: string | null): string | null {
    if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
    const [y, m, d] = dob.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (isNaN(dt.getTime())) return dob;
    return dt.toLocaleDateString(patientLocale("en-IN"), {
      day: "2-digit",
      month: patientLanguage() === "te" ? "long" : "short",
      year: "numeric",
    });
  }

  const computedAge = patient.dateOfBirth ? calculateAgeFromDob(patient.dateOfBirth) : (patient.age ?? null);

  // Save Date of Birth
  async function handleSaveDob() {
    setDobError("");
    if (!dobInput || !/^\d{4}-\d{2}-\d{2}$/.test(dobInput)) {
      setDobError("Please select a valid date of birth.");
      return;
    }
    if (calculateAgeFromDob(dobInput) === null) {
      setDobError("Date of birth must be a valid past date.");
      return;
    }
    setSavingDob(true);
    try {
      const res = await patientApi.updateDetails({ dateOfBirth: dobInput });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.date_of_birth_updated_successfully") });
        setEditDobModal(false);
      }
    } catch (err: any) {
      setDobError(patientError(err?.message || "Failed to update date of birth. Please try again.", err));
    } finally {
      setSavingDob(false);
    }
  }

  // Save Gender
  async function handleSaveGender() {
    setGenderError("");
    if (!genderInput || !["Male", "Female", "Other"].includes(genderInput)) {
      setGenderError("Please select a valid gender.");
      return;
    }
    setSavingGender(true);
    try {
      const res = await patientApi.updateDetails({ gender: genderInput });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.gender_updated_successfully") });
        setEditGenderModal(false);
      }
    } catch (err: any) {
      setGenderError(patientError(err?.message || "Failed to update gender. Please try again.", err));
    } finally {
      setSavingGender(false);
    }
  }

  // Save PIN Code / ZIP Code
  async function handleSavePostalCode() {
    setPostalCodeError("");
    const trimmed = postalCodeInput.trim();
    if (trimmed.length > 20) {
      setPostalCodeError(pt("public.postal_code_must_be_20_characters_or_less"));
      return;
    }
    setSavingPostalCode(true);
    try {
      const res = await patientApi.updateDetails({ postalCode: trimmed || null });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.postal_code_updated_successfully") });
        setEditPostalCodeModal(false);
      }
    } catch (err: any) {
      setPostalCodeError(patientError(err?.message || pt("public.failed_to_update_postal_code_please_try_again"), err));
    } finally {
      setSavingPostalCode(false);
    }
  }

  // Save Country
  async function handleSaveCountry() {
    setCountryError("");
    const trimmed = countryInput.trim();
    if (!trimmed) {
      setCountryError(pt("public.please_select_your_country"));
      return;
    }
    setSavingCountry(true);
    try {
      const res = await patientApi.updateDetails({ country: trimmed });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.country_updated_successfully") });
        setEditCountryModal(false);
      }
    } catch (err: any) {
      setCountryError(patientError(err?.message || pt("public.failed_to_update_country_please_try_again"), err));
    } finally {
      setSavingCountry(false);
    }
  }

  // Save State / Province
  async function handleSaveState() {
    setStateError("");
    const trimmed = stateInput.trim();
    if (!trimmed) {
      setStateError(pt("public.please_select_or_enter_your_state_province"));
      return;
    }
    setSavingState(true);
    try {
      const res = await patientApi.updateDetails({ state: trimmed });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.state_province_updated_successfully") });
        setEditStateModal(false);
      }
    } catch (err: any) {
      setStateError(patientError(err?.message || pt("public.failed_to_update_state_province_please_try_again"), err));
    } finally {
      setSavingState(false);
    }
  }

  // Save City
  async function handleSaveCity() {
    setCityError("");
    const trimmed = cityInput.trim();
    if (!trimmed) {
      setCityError(pt("public.please_select_or_enter_your_city"));
      return;
    }
    setSavingCity(true);
    try {
      const res = await patientApi.updateDetails({ city: trimmed });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.city_updated_successfully") });
        setEditCityModal(false);
      }
    } catch (err: any) {
      setCityError(patientError(err?.message || pt("public.failed_to_update_city_please_try_again"), err));
    } finally {
      setSavingCity(false);
    }
  }

  // Save Address
  async function handleSaveAddress() {
    setAddressError("");
    setAddressSuccess("");
    const trimmed = addressInput.trim();
    if (trimmed.length > 500) {
      setAddressError("Full address must be 500 characters or less.");
      return;
    }
    setSavingAddress(true);
    try {
      const res = await patientApi.updateDetails({ address: trimmed || null });
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.address_updated_successfully") });
        setEditAddressModal(false);
      }
    } catch (err: any) {
      setAddressError(patientError(err?.message || "Failed to update address. Please try again.", err));
    } finally {
      setSavingAddress(false);
    }
  }

  // Request Email OTP
  async function handleRequestEmailOtp() {
    setEmailError("");
    setEmailSuccess("");
    const trimmed = newEmail.trim().toLowerCase();
    if (!trimmed || !trimmed.includes("@")) {
      setEmailError("Please enter a valid email address.");
      return;
    }
    if (trimmed === patient.email.toLowerCase()) {
      setEmailError("This is already your registered email address.");
      return;
    }
    setEmailLoading(true);
    try {
      await patientApi.requestEmailOtp(trimmed);
      setEmailStep("otp");
      setEmailCooldown(60);
      setEmailOtp("");
    } catch (err: any) {
      setEmailError(patientError(err?.message || "Failed to send verification code. Please try again.", err));
    } finally {
      setEmailLoading(false);
    }
  }

  // Verify Email OTP
  async function handleVerifyEmailOtp() {
    setEmailError("");
    setEmailSuccess("");
    if (emailOtp.length !== 6) {
      setEmailError("Please enter the complete 6-digit verification code.");
      return;
    }
    setEmailLoading(true);
    try {
      const res = await patientApi.verifyEmailOtp(newEmail.trim().toLowerCase(), emailOtp);
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.email_updated_and_verified_successfully") });
        setShowEmailModal(false);
        setEmailStep("input");
        setNewEmail("");
        setEmailOtp("");
      }
    } catch (err: any) {
      setEmailError(patientError(err?.message || "Invalid verification code. Please try again.", err));
    } finally {
      setEmailLoading(false);
    }
  }

  // Request Phone OTP
  async function handleRequestPhoneOtp() {
    setPhoneError("");
    setPhoneSuccess("");
    const validation = validatePatientPhone(newPhone, phoneCountryCode);
    if (!validation.valid) {
      setPhoneError(validation.message);
      return;
    }
    const formatted = validation.e164;
    if (formatted === patient.phone) {
      setPhoneError("This is already your registered phone number.");
      return;
    }
    setPhoneLoading(true);
    try {
      await patientApi.requestPhoneOtp(formatted, phoneCountryCode);
      setPhoneStep("otp");
      setPhoneCooldown(60);
      setPhoneOtp("");
    } catch (err: any) {
      setPhoneError(patientError(err?.message || "Failed to send verification code. Please try again.", err));
    } finally {
      setPhoneLoading(false);
    }
  }

  // Verify Phone OTP
  async function handleVerifyPhoneOtp() {
    setPhoneError("");
    setPhoneSuccess("");
    if (phoneOtp.length !== 6) {
      setPhoneError("Please enter the complete 6-digit verification code.");
      return;
    }
    const validation = validatePatientPhone(newPhone, phoneCountryCode);
    if (!validation.valid) {
      setPhoneError(validation.message);
      return;
    }
    const formatted = validation.e164;
    setPhoneLoading(true);
    try {
      const res = await patientApi.verifyPhoneOtp(formatted, phoneOtp, phoneCountryCode);
      if (res.patient) {
        onPatientUpdate(res.patient);
        toast({ title: pt("profile.phone_number_updated_successfully") });
        setShowPhoneModal(false);
        setPhoneStep("input");
        setNewPhone("");
        setPhoneOtp("");
      }
    } catch (err: any) {
      setPhoneError(patientError(err?.message || "Invalid verification code. Please try again.", err));
    } finally {
      setPhoneLoading(false);
    }
  }

  // Deactivate Account
  async function handleDeactivateAccount() {
    setDeactivateError("");
    setDeactivating(true);
    try {
      await patientApi.deactivateAccount();
      window.location.href = `${BASE}/portal/login?deactivated=1`;
    } catch (err: any) {
      setDeactivateError(patientError(err?.message || "Failed to deactivate account. Please try again.", err));
      setDeactivating(false);
    }
  }

  // Download All Patient Data (ZIP)
  async function handleDownloadAllData() {
    setExportError("");
    setExportSuccess("");
    setExportLoading(true);
    try {
      const [myOnline, myPhysical, docs] = await Promise.all([
        fetch(`${BASE}/api/online-appointments/mine`, { credentials: "include" })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
        patientApi.getAppointments().catch(() => []),
        fetch(`${BASE}/api/patient/documents`, { credentials: "include" })
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
      ]);

      const zip = new JSZip();
      zip.folder("Prescriptions");
      zip.folder("Medical_Documents");

      const rxUsedNames = new Set<string>();
      const allApptsForRx = [
        ...(Array.isArray(myOnline) ? myOnline : []).map((a: any) => ({
          id: a.id,
          type: "online" as const,
          slot: a.slot,
          apptDate: a.slot?.date || a.apptDate || a.date || "",
          timeLabel: a.slot?.startTime ? `${a.slot.startTime} - ${a.slot.endTime}` : (a.timeLabel || ""),
          prescription: a.prescription,
        })),
        ...(Array.isArray(myPhysical) ? myPhysical : []).map((a: any) => ({
          id: a.id,
          type: "offline" as const,
          slot: { id: 0, date: a.date || a.apptDate || "", startTime: "", endTime: "" },
          apptDate: a.date || a.apptDate || "",
          timeLabel: a.timeSlot || a.timeLabel || "",
          prescription: a.prescription,
        })),
      ];

      const apptsWithRx = allApptsForRx.filter((a: any) => hasAppointmentPrescription(a.prescription));

      for (const item of apptsWithRx) {
        const rx = item.prescription;
        if (!rx) continue;

        if (rx.photoObjectPath) {
          try {
            const url = rx.photoObjectPath.startsWith("http")
              ? rx.photoObjectPath
              : `${BASE}/api/storage${rx.photoObjectPath.startsWith("/") ? "" : "/"}${rx.photoObjectPath}?download=1`;
            const fileRes = await fetch(url, { credentials: "include" });
            if (fileRes.ok) {
              const fileBlob = await fileRes.blob();
              let originalName = rx.photoObjectPath.split("/").pop() || "Prescription.pdf";
              const disp = fileRes.headers.get("content-disposition");
              if (disp && disp.includes("filename=")) {
                const m = disp.match(/filename=["']?([^"';]+)["']?/);
                if (m && m[1]) originalName = decodeURIComponent(m[1].trim());
              }
              const safeName = getDeduplicatedFilename(originalName, rxUsedNames);
              zip.folder("Prescriptions")?.file(safeName, fileBlob);
            }
          } catch (fileErr) {
            console.warn("Could not download prescription file, attempting server fallback:", fileErr);
            try {
              const fallbackRes = await fetch(`${BASE}/api/patient/prescriptions/appointment/${item.type}/${item.id}/download`, { credentials: "include" });
              if (fallbackRes.ok) {
                const fallbackBlob = await fallbackRes.blob();
                const safeName = getDeduplicatedFilename(`Prescription_${item.apptDate || "document"}.pdf`, rxUsedNames);
                zip.folder("Prescriptions")?.file(safeName, fallbackBlob);
              }
            } catch {}
          }
        } else {
          try {
            const rawNotes = rx.notes;
            if (rawNotes) {
              const digitalData = extractDigitalPrescriptionData(rawNotes);
              const parsedMeds = parseMedicinesFromNotes(rawNotes);

              const rawDate = item.apptDate || "";
              const cleanDate = typeof rawDate === "string" && rawDate.includes("T") ? rawDate.split("T")[0] : rawDate;
              const dateObj = typeof cleanDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(cleanDate)
                ? new Date(cleanDate + "T00:00:00+05:30")
                : new Date(rawDate);

              const dateStr = !isNaN(dateObj.getTime())
                ? dateObj.toLocaleDateString(patientLocale("en-IN"), { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })
                : "Prescription";
              const dateStrShort = !isNaN(dateObj.getTime())
                ? dateObj.toLocaleDateString(patientLocale("en-GB"), { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })
                : "Prescription";

              const timeStr = item.timeLabel
                ? (item.timeLabel.includes("IST") ? ` • ${item.timeLabel}` : ` • ${item.timeLabel} IST`)
                : "";
              const consultDate = `${dateStr}${timeStr}`;

              const printData: PrintPrescriptionData = {
                patientName: patient?.name || "Patient",
                patientCode: patient?.patientCode || (patient?.id ? `A${String(patient.id).padStart(3, "0")}` : "A001"),
                age: patient?.age ? String(patient.age) : "",
                gender: patient?.gender || "",
                consultDate,
                diagnosis: digitalData?.diagnosis || "",
                formulationRows: digitalData?.formulationRows || [],
                medicines: parsedMeds,
                doctorNotes: digitalData?.notes || "",
                signedAt: rx.updatedAt || undefined,
              };

              const pdfBlob = await generatePrescriptionPdfBlob(printData);
              const fileName = getDeduplicatedFilename(`Prescription_${dateStrShort.replace(/ /g, "_")}.pdf`, rxUsedNames);
              zip.folder("Prescriptions")?.file(fileName, pdfBlob);
            }
          } catch (pdfErr) {
            console.warn("Could not render digital prescription PDF, attempting server fallback:", pdfErr);
            try {
              const fallbackRes = await fetch(`${BASE}/api/patient/prescriptions/appointment/${item.type}/${item.id}/download`, { credentials: "include" });
              if (fallbackRes.ok) {
                const fallbackBlob = await fallbackRes.blob();
                const safeName = getDeduplicatedFilename(`Prescription_${item.apptDate || "digital"}.pdf`, rxUsedNames);
                zip.folder("Prescriptions")?.file(safeName, fallbackBlob);
              }
            } catch {}
          }
        }
      }

      const docUsedNames = new Set<string>();
      const realDocs = Array.isArray(docs) ? docs.filter((d: any) => d.deleteColumn !== 1) : [];

      for (const doc of realDocs) {
        if (!doc.objectPath) continue;
        try {
          const url = doc.objectPath.startsWith("http")
            ? doc.objectPath
            : `${BASE}/api/storage${doc.objectPath.startsWith("/") ? "" : "/"}${doc.objectPath}?download=1`;
          const fileRes = await fetch(url, { credentials: "include" });
          if (fileRes.ok) {
            const fileBlob = await fileRes.blob();
            const safeName = getDeduplicatedFilename(doc.name || "Document.pdf", docUsedNames);
            zip.folder("Medical_Documents")?.file(safeName, fileBlob);
          }
        } catch (docErr) {
          console.warn("Could not download medical document file:", docErr);
        }
      }

      const finalZipBlob = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
      });

      const patientCode = (patient.patientCode && patient.patientCode.trim())
        ? patient.patientCode.trim()
        : (patient.id ? `A${String(patient.id).padStart(3, "0")}` : "A001");
      const filename = `Susruta_Hospital_Patient_Data_${patientCode}.zip`;

      const url = window.URL.createObjectURL(finalZipBlob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      setExportSuccess("Your prescription and medical document files are ready to download.");
    } catch (err: any) {
      setExportError(patientError(err?.message || "Unable to download your files. Please try again.", err));
    } finally {
      setExportLoading(false);
    }
  }

  // Send Deletion Request
  async function handleSendDeletionRequest() {
    setDeleteError("");
    setSubmittingDelete(true);
    try {
      const res = await patientApi.requestAccountDeletion();
      if (res?.success) {
        setDeleteSuccess(true);
        if (res.request) {
          setPendingDeletionRequest(res.request);
        }
        setTimeout(() => {
          setShowDeleteModal(false);
          setDeleteSuccess(false);
        }, 3000);
      }
    } catch (err: any) {
      if (err?.status === 409 || err?.error === "already_submitted") {
        setDeleteError("Account deletion request already submitted.");
        if (err.request) {
          setPendingDeletionRequest(err.request);
        }
      } else {
        setDeleteError(patientError(err?.message || "Failed to submit deletion request. Please try again.", err));
      }
    } finally {
      setSubmittingDelete(false);
    }
  }

  // Cancel Deletion Request
  async function handleCancelDeletionRequest() {
    setCancelError("");
    setCancellingDeletion(true);
    try {
      const res = await patientApi.cancelAccountDeletion();
      if (res?.success) {
        setCancelSuccess("Your account deletion request has been cancelled successfully.");
        setPendingDeletionRequest(null);
        setShowCancelModal(false);
        setTimeout(() => {
          setCancelSuccess("");
        }, 6000);
      }
    } catch (err: any) {
      if (err?.error === "cancellation_period_expired") {
        setCancelError("The 15-day cancellation period has expired. This request can no longer be cancelled.");
        patientApi.getAccountDeletionRequest().then((refreshRes: any) => {
          if (refreshRes?.hasPendingRequest && refreshRes?.request) {
            setPendingDeletionRequest(refreshRes.request);
          }
        }).catch(() => {});
      } else if (err?.error === "already_cancelled") {
        setCancelError("This deletion request has already been cancelled.");
        setPendingDeletionRequest(null);
      } else if (err?.error === "already_processed") {
        setCancelError("This deletion request can no longer be cancelled.");
      } else {
        setCancelError(patientError(err?.message || "Failed to cancel deletion request. Please try again.", err));
      }
    } finally {
      setCancellingDeletion(false);
    }
  }

  function fmtFullDate(d: string | null | undefined): string {
    if (!d) return "—";
    try {
      return new Date(d).toLocaleDateString(patientLocale("en-US"), {
        month: "long",
        day: "numeric",
        year: "numeric",
      });
    } catch {
      return String(d);
    }
  }

  // Initials for avatar
  const initials = (patient.name || "P")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

  return (
    <div className="w-full space-y-6 pb-12 animate-in fade-in duration-200 font-sans">
      {/* ── Page Header ── */}
      <div className="space-y-1">
        <h1 className="text-2xl sm:text-3xl font-black text-gray-900 tracking-tight font-sans">{pt("portal.profile")}</h1>
        <p className="text-xs sm:text-sm text-gray-500 font-medium font-sans">{pt("profile.manage_your_personal_details_and_securely_update_your_registered_email_or_phone_numbe")}</p>
      </div>

      {/* Global Success Banners */}
      {/* ── Orange Hero Banner Card ── */}
      <div className="bg-[#D95B2F] text-white rounded-2xl sm:rounded-3xl p-6 sm:p-7 shadow-sm flex items-center justify-between gap-4">
        <div className="flex items-center gap-5 min-w-0">
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={(e) => {
                if (patient.avatarUrl) {
                  setPreviewAnchorRect(e.currentTarget.getBoundingClientRect());
                } else {
                  setAvatarError("");
                  setEditAvatarModal(true);
                }
              }}
              title={patient.avatarUrl ? pt("profile.view_profile_picture") : pt("profile.upload_profile_picture")}
              className={`w-16 h-16 sm:w-18 sm:h-18 rounded-full bg-white/20 flex items-center justify-center overflow-hidden border-2 border-white/40 hover:border-white transition group relative ${
                patient.avatarUrl ? "cursor-zoom-in" : "cursor-pointer"
              }`}
            >
              {patient.avatarUrl ? (
                <img
                  src={patient.avatarUrl}
                  alt={patient.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-2xl font-black text-white tracking-wider font-sans">{initials}</span>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                setAvatarError("");
                setEditAvatarModal(true);
              }}
              aria-label={pt("profile.edit_profile_picture")}
              className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-white text-[#D95B2F] shadow flex items-center justify-center hover:bg-orange-50 transition cursor-pointer"
            >
              <Camera size={12} />
            </button>
          </div>
          <div className="min-w-0">
            <h2 className="text-2xl sm:text-3xl font-black text-white leading-tight truncate font-sans">
              {patient.name}
            </h2>
            <div className="flex flex-wrap items-center gap-2.5 mt-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full border border-white/40 bg-white/10 text-xs font-bold text-white font-mono">
                <Hash size={12} className="text-white" />
                {patient.patientCode || "—"}
              </span>
              {(patient.age || patient.gender) && (
                <span className="inline-flex items-center px-3 py-0.5 rounded-full border border-white/40 bg-white/10 text-xs font-semibold text-white">
                  {[patient.age ? patientText('{{v0}} Yrs', { v0: patient.age }) : null, patientText(patient.gender)].filter(Boolean).join(" • ")}
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full border border-white/40 bg-white/10 text-xs font-semibold text-white">
                <CheckCircle2 size={13} className="text-emerald-300" />{pt("profile.verified")}</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Two-Column Grid: Personal Information & Account Information ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Left Column: Personal Information Card */}
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm p-6 sm:p-7 space-y-6 h-full">
          <div className="flex items-center gap-3">
            <User size={20} className="text-gray-700" />
            <div>
              <h3 className="text-base font-bold text-gray-900 font-sans">{pt("profile.personal_information")}</h3>
              <p className="text-xs text-gray-400 font-medium font-sans">{pt("profile.your_basic_personal_details")}</p>
            </div>
          </div>

          <div className="divide-y divide-gray-100">
            {/* 1. Full Name */}
            <div className="py-3.5 first:pt-0">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <User size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.full_name")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setNameInput(patient.name || "");
                        setNameError("");
                        setEditNameModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900 break-words">
                      {patient.name}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 2. Date of Birth */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <Calendar size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.date_of_birth")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setDobInput(patient.dateOfBirth || "");
                        setDobError("");
                        setEditDobModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900">
                      {patient.dateOfBirth ? (
                        formatDobDisplay(patient.dateOfBirth)
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 3. Age (auto-calculated from Date of Birth, read-only) */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <Calendar size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.age")}</span>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900">
                      {computedAge !== null ? (
                        pt("profile.v0_years", {v0: computedAge})
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 3. Gender */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <User size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.gender")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setGenderInput(patient.gender || "");
                        setGenderError("");
                        setEditGenderModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900">
                      {patientText(patient.gender) || (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 5. PIN Code / ZIP Code */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <MapPin size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.postal_code")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setPostalCodeInput(patient.postalCode || "");
                        setPostalCodeError("");
                        setEditPostalCodeModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900 break-words">
                      {patient.postalCode && patient.postalCode.trim() ? (
                        patient.postalCode.trim()
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 6. Country */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <Globe size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.country")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setCountryInput(patient.country || "");
                        setCountryError("");
                        setEditCountryModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900 break-words">
                      {patient.country && patient.country.trim() ? (
                        patient.country.trim()
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 7. State / Province */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <MapPin size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.state_province")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setStateInput(patient.state || "");
                        setStateError("");
                        setEditStateModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900 break-words">
                      {patient.state && patient.state.trim() ? (
                        patient.state.trim()
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 8. City */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <Building2 size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.city")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setCityInput(patient.city || "");
                        setCityError("");
                        setEditCityModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900 break-words">
                      {patient.city && patient.city.trim() ? (
                        patient.city.trim()
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 9. Full Address */}
            <div className="py-3.5 last:pb-0">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-500 shrink-0 mt-0.5">
                  <MapPin size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.full_address")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setAddressInput(patient.address || "");
                        setAddressError("");
                        setEditAddressModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <p className="mt-1">
                    <span className="font-bold text-sm text-gray-900 whitespace-pre-line leading-relaxed break-words">
                      {patient.address && patient.address.trim() ? (
                        patient.address.trim()
                      ) : (
                        <span className="text-gray-400 font-normal italic">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Account Information Card */}
        <div className="bg-white rounded-2xl sm:rounded-3xl border border-gray-100 shadow-sm p-6 sm:p-7 space-y-6 h-full">
          <div className="flex items-center gap-3">
            <Settings size={20} className="text-gray-700" />

            <div>
              <h3 className="text-base font-bold text-gray-900 font-sans">{pt("profile.account_information")}</h3>

              <p className="text-xs text-gray-400 font-medium font-sans">{pt("profile.details_used_for_login_communication_and_identification")}</p>
            </div>
          </div>

          <div className="divide-y divide-gray-100">
            {/* 1. Patient Code */}
            <div className="py-3.5 first:pt-0">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600 shrink-0 mt-0.5 font-bold text-sm">
                  <Hash size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.patient_code")}</span>
                  </div>

                  <p className="text-xs text-gray-400 mt-1 leading-normal font-sans">
                    <span className="font-mono font-black text-sm sm:text-base text-gray-900">
                      {patient.patientCode || "—"}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 2. Registered Email */}
            <div className="py-3.5">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600 shrink-0 mt-0.5">
                  <Mail size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("profile.registered_email")}</span>

                    <button
                      type="button"
                      onClick={() => {
                        setNewEmail("");
                        setEmailOtp("");
                        setEmailError("");
                        setEmailStep("input");
                        setShowEmailModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="font-bold text-sm text-gray-900 truncate">
                      {patient.email}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Phone Number */}
            <div className="py-3.5 last:pb-0">
              <div className="flex items-start gap-3">
                <div className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600 shrink-0 mt-0.5">
                  <Phone size={16} />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-500">{pt("form.phone")}{phoneCountry ? ` (${patientText(phoneCountry.name)})` : ""}
                    </span>

                    <button
                      type="button"
                      onClick={() => {
                        setPhoneCountryCode(phoneCountry?.code || "IN");
                        setNewPhone("");
                        setPhoneOtp("");
                        setPhoneError("");
                        setPhoneStep("input");
                        setShowPhoneModal(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold text-[#D95B2F] bg-[#FFF2EC] border border-[#FCD9C8] hover:bg-[#FEE5D8] transition-colors shrink-0 active:scale-95 cursor-pointer font-sans"
                    >
                      <Pencil size={12} />{pt("profile.edit")}</button>
                  </div>

                  <div className="mt-1">
                    <span className="font-bold text-sm text-gray-900 font-mono tracking-wider flex items-center gap-2">
                      {patient.phone ? (
                        <>
                          {phoneCountry?.flag && <span>{phoneCountry.flag}</span>}
                          <span>{patient.phone}</span>
                        </>
                      ) : (
                        <span className="text-gray-400 font-normal italic font-sans">{pt("profile.not_provided")}</span>
                      )}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {previewAnchorRect && patient.avatarUrl && (
        <ProfileImageLightbox
          src={patient.avatarUrl}
          alt={patient.name}
          anchorRect={previewAnchorRect}
          onClose={() => setPreviewAnchorRect(null)}
        />
      )}

      {/* ── EDIT PROFILE PICTURE MODAL ── */}
      <Dialog open={editAvatarModal} onOpenChange={setEditAvatarModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <Camera size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'" }}>
                  {patient.avatarUrl ? pt("profile.edit_profile_picture_2") : pt("profile.upload_profile_picture_2")}
                </DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.choose_an_image_jpg_png_webp_up_to_5_mb")}</DialogDescription>
              </div>
            </div>

            <div className="flex justify-center py-2">
              <div className="w-24 h-24 rounded-full bg-orange-50 border-2 border-orange-200 flex items-center justify-center overflow-hidden">
                {patient.avatarUrl ? (
                  <img src={patient.avatarUrl} alt={patient.name} className="w-full h-full object-cover" />
                ) : (
                  <span className="text-3xl font-black text-[#D95B2F]">{initials}</span>
                )}
              </div>
            </div>

            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              onChange={handleAvatarFileChange}
              className="hidden"
            />

            {avatarError && (
              <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                <AlertCircle size={13} /> {patientText(avatarError)}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
      
              {patient.avatarUrl && (
                <button
                  type="button"
                  onClick={handleRemoveAvatar}
                  disabled={uploadingAvatar}
                  className="px-4 py-2.5 rounded-xl border border-red-200 text-xs font-bold text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                >{pt("profile.remove")}</button>
              )}
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                disabled={uploadingAvatar}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                {uploadingAvatar ? <Loader2 size={13} className="animate-spin" /> : ""}
                {uploadingAvatar ? pt("profile.uploading") : patient.avatarUrl ? pt("profile.change") : pt("profile.upload")}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT FULL NAME MODAL ── */}
      <Dialog open={editNameModal} onOpenChange={setEditNameModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <User size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900"style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_full_name")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.update_your_official_full_name")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.full_name")}</label>
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={pt("profile.enter_full_name")}
                maxLength={100}
                className="w-full px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
              />
              {nameError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(nameError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditNameModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveName}
                disabled={savingName || nameInput.trim().length < 2}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingName ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT DATE OF BIRTH MODAL ── */}
      <Dialog open={editDobModal} onOpenChange={setEditDobModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <Calendar size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_date_of_birth")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.your_age_will_be_automatically_calculated_from_your_date_of_birth")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.date_of_birth")}</label>
              <input
                type="date"
                max={new Date().toISOString().split("T")[0]}
                value={dobInput}
                onChange={(e) => setDobInput(e.target.value)}
                className="w-full px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
              />
              {dobError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(dobError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditDobModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveDob}
                disabled={savingDob || !dobInput}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingDob ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT GENDER MODAL ── */}
      <Dialog open={editGenderModal} onOpenChange={setEditGenderModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <User size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900"style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_gender")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.select_your_gender")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.gender")}</label>
              <select
                value={genderInput}
                onChange={(e) => setGenderInput(e.target.value)}
                className="w-full px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
              >
                <option value="" disabled>{pt("profile.select_gender")}</option>
                <option value="Male">{pt("auth.male")}</option>
                <option value="Female">{pt("auth.female")}</option>
                <option value="Other">{pt("auth.other")}</option>
              </select>
              {genderError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(genderError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditGenderModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveGender}
                disabled={savingGender || !genderInput}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingGender ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT PIN CODE / ZIP CODE MODAL ── */}
      <Dialog open={editPostalCodeModal} onOpenChange={setEditPostalCodeModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <MapPin size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_postal_code")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.update_your_postal_code")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.postal_code")}</label>
              <input
                type="text"
                value={postalCodeInput}
                onChange={(e) => setPostalCodeInput(e.target.value)}
                placeholder={pt("profile.postal_code_placeholder")}
                maxLength={20}
                className="w-full px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
              />
              {postalCodeError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(postalCodeError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditPostalCodeModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSavePostalCode}
                disabled={savingPostalCode}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingPostalCode ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT COUNTRY MODAL ── */}
      <Dialog open={editCountryModal} onOpenChange={setEditCountryModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <Globe size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_country")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.update_your_country")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.country")}</label>
              <SearchableCombobox
                value={countryInput}
                onChange={setCountryInput}
                options={countryOptions}
                placeholder={pt("profile.select_country")}
                searchPlaceholder={pt("profile.search_countries")}
                icon={<Globe size={15} />}
              />
              {countryError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(countryError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditCountryModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveCountry}
                disabled={savingCountry || !countryInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingCountry ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT STATE / PROVINCE MODAL ── */}
      <Dialog open={editStateModal} onOpenChange={setEditStateModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <MapPin size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_state_province")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.update_your_state_province")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.state_province")}</label>
              <SearchableCombobox
                value={stateInput}
                onChange={setStateInput}
                options={stateOptions}
                placeholder={pt("profile.select_or_type_state")}
                searchPlaceholder={pt("profile.search_or_type_state")}
                creatable
              />
              {stateError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(stateError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditStateModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveState}
                disabled={savingState || !stateInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingState ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT CITY MODAL ── */}
      <Dialog open={editCityModal} onOpenChange={setEditCityModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <Building2 size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_city")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.update_your_city")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">{pt("profile.city")}</label>
              <SearchableCombobox
                value={cityInput}
                onChange={setCityInput}
                options={cityOptions}
                placeholder={pt("profile.select_or_type_city")}
                searchPlaceholder={pt("profile.search_or_type_city")}
                creatable
              />
              {cityError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(cityError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditCityModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveCity}
                disabled={savingCity || !cityInput.trim()}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingCity ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── EDIT ADDRESS MODAL ── */}
      <Dialog open={editAddressModal} onOpenChange={setEditAddressModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <MapPin size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans'"}}>{pt("profile.edit_address")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500">{pt("profile.update_your_residential_address")}</DialogDescription>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <label className="text-xs font-bold text-gray-600 block">
                {pt("profile.residential_address")} <span className="font-normal text-gray-400">{pt("auth.optional")}</span>
              </label>
              <textarea
                rows={3}
                value={addressInput}
                onChange={(e) => setAddressInput(e.target.value)}
                maxLength={500}
                placeholder={pt("profile.enter_full_address")}
                className="w-full px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all resize-none"
              />
              {addressError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(addressError)}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setEditAddressModal(false)}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleSaveAddress}
                disabled={savingAddress}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-[#C84F27] text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {savingAddress ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.save")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── CHANGE EMAIL MODAL ── */}
      <Dialog open={showEmailModal} onOpenChange={setShowEmailModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <KeyRound size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900 font-sans">{pt("profile.change_registered_email")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500 font-sans">
                  {emailStep === "input" ? pt("profile.enter_your_new_email_to_receive_a_verification_otp") : pt("profile.verification_code_sent_to_v0", {v0: newEmail})}
                </DialogDescription>
              </div>
            </div>

            {emailStep === "input" ? (
              <div className="space-y-4 pt-2">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-600 block">{pt("profile.new_email_address")}</label>
                  <input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="new.email@example.com"
                    autoFocus
                    className="w-full px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-semibold text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all font-sans"
                  />
                  {emailError && (
                    <p className="text-xs font-medium text-red-600 flex items-center gap-1.5 font-sans">
                      <AlertCircle size={13} /> {patientText(emailError)}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowEmailModal(false)}
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors font-sans"
                  >{pt("btn.cancel")}</button>
                  <button
                    type="button"
                    onClick={handleRequestEmailOtp}
                    disabled={emailLoading || !newEmail.trim()}
                    className="px-5 py-2.5 bg-[#D95B2F] hover:bg-[#C84F27] text-white text-xs font-bold rounded-xl transition-colors shadow-sm disabled:opacity-50 flex items-center gap-1.5 font-sans active:scale-95"
                  >
                    {emailLoading ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.send_verification_code")}</button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 pt-2">
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-800 font-sans">
                  <span className="font-bold">{pt("profile.code_sent")}</span>{" "}{pt("profile.we_have_sent_a_6_digit_verification_code_to")}{" "}
                  <strong className="font-semibold underline">{newEmail}</strong>{pt("profile.it_expires_in_10_minutes")}</div>

                <div className="space-y-2 text-center sm:text-left">
                  <label className="text-xs font-bold text-gray-600 tracking-wider block font-sans">{pt("profile.enter_6_digit_verification_code")}</label>
                  <div className="flex justify-center sm:justify-start">
                    <InputOTP maxLength={6} value={emailOtp} onChange={setEmailOtp}>
                      <InputOTPGroup>
                        <InputOTPSlot index={0} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={1} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={2} className="w-11 h-12 text-lg font-bold font-mono" />
                      </InputOTPGroup>
                      <InputOTPSeparator />
                      <InputOTPGroup>
                        <InputOTPSlot index={3} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={4} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={5} className="w-11 h-12 text-lg font-bold font-mono" />
                      </InputOTPGroup>
                    </InputOTP>
                  </div>
                </div>

                {emailError && (
                  <p className="text-xs font-medium text-red-600 flex items-center gap-1.5 font-sans">
                    <AlertCircle size={13} /> {patientText(emailError)}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handleRequestEmailOtp}
                    disabled={emailCooldown > 0 || emailLoading}
                    className="px-3.5 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-xl transition-colors disabled:opacity-60 flex items-center gap-1.5 font-sans"
                  >
                    <RotateCcw size={13} />
                    {emailCooldown > 0 ? pt("profile.resend_v0_s", {v0: emailCooldown}) : pt("profile.resend_code")}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEmailStep("input")}
                      className="px-3 py-2 text-xs font-semibold text-gray-600 hover:text-gray-900"
                    >{pt("booking.back")}</button>
                    <button
                      type="button"
                      onClick={handleVerifyEmailOtp}
                      disabled={emailLoading || emailOtp.length !== 6}
                      className="px-5 py-2.5 bg-[#D95B2F] hover:bg-[#C84F27] text-white text-xs font-bold rounded-xl transition-colors shadow-sm disabled:opacity-50 flex items-center gap-1.5 font-sans active:scale-95"
                    >
                      {emailLoading ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={14} />}{pt("profile.verify_update")}</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── CHANGE PHONE MODAL ── */}
      <Dialog open={showPhoneModal} onOpenChange={setShowPhoneModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-orange-100 flex items-center justify-center text-[#D95B2F] shrink-0">
                <Phone size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900 font-sans">{pt("profile.change_phone_number")}</DialogTitle>
                <DialogDescription className="text-xs text-gray-500 font-sans">
                  {phoneStep === "input"
                    ? selectedPhoneCountry.code === "IN"
                      ? pt("profile.enter_your_10_digit_indian_mobile_number")
                      : pt("profile.enter_your_v0_mobile_number", {v0: patientText(selectedPhoneCountry.name)})
                    : pt("profile.verification_code_sent_to_your_registered_email_v0", {v0: patient.email})}
                </DialogDescription>
              </div>
            </div>

            {phoneStep === "input" ? (
              <div className="space-y-4 pt-2">
                {/* Mobile Number with country code auto-inherited from account creation */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-600 block">{pt("profile.mobile_number")}{patientText(selectedPhoneCountry.name)})
                  </label>
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1.5 px-3 py-2.5 bg-gray-100 border border-gray-300 rounded-xl text-sm font-bold text-gray-700 select-none shrink-0 font-sans">
                      <span>{selectedPhoneCountry.code}</span>
                      <span>{selectedPhoneCountry.dial}</span>
                    </div>
                    <input
                      type="tel"
                      value={newPhone}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, "").slice(0, selectedPhoneCountry.maxLength);
                        setNewPhone(val);
                        if (phoneError) setPhoneError("");
                      }}
                      placeholder={selectedPhoneCountry.placeholder}
                      autoFocus
                      maxLength={selectedPhoneCountry.maxLength}
                      className="flex-1 px-4 py-2.5 bg-white border border-gray-300 rounded-xl text-sm font-mono font-bold tracking-widest text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#D95B2F]/20 focus:border-[#D95B2F] transition-all"
                    />
                  </div>
                  <p className="text-[11px] text-gray-400 font-sans">
                    {selectedPhoneCountry.code === "IN"
                      ? pt("profile.must_start_with_6_7_8_or_9_v0_10_digits", {v0: newPhone.length})
                      : pt("profile.v0_after_v1_v2_v3_digits", {v0: selectedPhoneCountry.localFormat, v1: selectedPhoneCountry.dial, v2: newPhone.length, v3: selectedPhoneCountry.maxLength})}
                  </p>
                  {phoneError && (
                    <p className="text-xs font-medium text-red-600 flex items-center gap-1.5 font-sans">
                      <AlertCircle size={13} /> {patientText(phoneError)}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowPhoneModal(false)}
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors font-sans cursor-pointer"
                  >{pt("btn.cancel")}</button>
                  <button
                    type="button"
                    onClick={handleRequestPhoneOtp}
                    disabled={phoneLoading || !validatePatientPhone(newPhone, phoneCountryCode).valid}
                    className="px-5 py-2.5 bg-[#D95B2F] hover:bg-[#C84F27] text-white text-xs font-bold rounded-xl transition-colors shadow-sm disabled:opacity-50 flex items-center gap-1.5 font-sans active:scale-95 cursor-pointer"
                  >
                    {phoneLoading ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.send_verification_code")}</button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 pt-2">
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5 text-xs text-emerald-900 space-y-1 font-sans">
                  <p>
                    <span className="font-bold">{pt("profile.email_verification_code_sent")}</span>{" "}{pt("profile.a_6_digit_verification_code_has_been_sent_to_your_registered_email")}{" "}
                    <strong className="font-semibold underline">{patient.email}</strong>{" "}{pt("profile.to_verify_updating_your_phone_number_to")}{" "}
                    <strong className="font-mono font-bold">
                      {validatePatientPhone(newPhone, phoneCountryCode).valid
                        ? (validatePatientPhone(newPhone, phoneCountryCode) as any).e164
                        : `${selectedPhoneCountry.dial} ${newPhone}`}
                    </strong>.
                  </p>
                  <p className="text-[11px] text-emerald-700">{pt("profile.the_verification_code_expires_in_10_minutes")}</p>
                </div>

                <div className="space-y-2 text-center sm:text-left">
                  <label className="text-xs font-bold text-gray-600 uppercase tracking-wider block font-sans">{pt("profile.enter_6_digit_verification_code")}</label>
                  <div className="flex justify-center sm:justify-start">
                    <InputOTP maxLength={6} value={phoneOtp} onChange={setPhoneOtp}>
                      <InputOTPGroup>
                        <InputOTPSlot index={0} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={1} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={2} className="w-11 h-12 text-lg font-bold font-mono" />
                      </InputOTPGroup>
                      <InputOTPSeparator />
                      <InputOTPGroup>
                        <InputOTPSlot index={3} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={4} className="w-11 h-12 text-lg font-bold font-mono" />
                        <InputOTPSlot index={5} className="w-11 h-12 text-lg font-bold font-mono" />
                      </InputOTPGroup>
                    </InputOTP>
                  </div>
                </div>

                {phoneError && (
                  <p className="text-xs font-medium text-red-600 flex items-center gap-1.5 font-sans">
                    <AlertCircle size={13} /> {patientText(phoneError)}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={handleRequestPhoneOtp}
                    disabled={phoneCooldown > 0 || phoneLoading}
                    className="px-3.5 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-xl transition-colors disabled:opacity-60 flex items-center gap-1.5 font-sans"
                  >
                    <RotateCcw size={13} />
                    {phoneCooldown > 0 ? pt("profile.resend_v0_s", {v0: phoneCooldown}) : pt("profile.resend_code")}
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPhoneStep("input")}
                      className="px-3 py-2 text-xs font-semibold text-gray-600 hover:text-gray-900"
                    >{pt("booking.back")}</button>
                    <button
                      type="button"
                      onClick={handleVerifyPhoneOtp}
                      disabled={phoneLoading || phoneOtp.length !== 6}
                      className="px-5 py-2.5 bg-[#D95B2F] hover:bg-[#C84F27] text-white text-xs font-bold rounded-xl transition-colors shadow-sm disabled:opacity-50 flex items-center gap-1.5 font-sans active:scale-95"
                    >
                      {phoneLoading ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={14} />}{pt("profile.verify_update")}</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── DEACTIVATE CONFIRMATION DIALOG ── */}
      <Dialog open={showDeactivateModal} onOpenChange={setShowDeactivateModal}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 font-sans border-0 shadow-2xl">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-amber-100 flex items-center justify-center text-amber-700 shrink-0">
                <AlertCircle size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900" style={{ fontFamily: "'DM Sans', sans-serif" }}>{pt("profile.deactivate_account")}</DialogTitle>
              </div>
            </div>

            <DialogDescription className="text-sm text-gray-600 leading-relaxed">{pt("profile.your_account_will_be_temporarily_deactivated_you_will_not_be_able_to_access_the_patie")}</DialogDescription>

            {deactivateError && (
              <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                <AlertCircle size={13} /> {patientText(deactivateError)}
              </p>
            )}

            <div className="flex items-center justify-end gap-3 pt-3">
              <button
                type="button"
                onClick={() => setShowDeactivateModal(false)}
                disabled={deactivating}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors"
              >{pt("btn.cancel")}</button>
              <button
                type="button"
                onClick={handleDeactivateAccount}
                disabled={deactivating}
                className="px-5 py-2.5 rounded-xl bg-[#D95B2F] hover:bg-amber-700 text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50"
              >
                {deactivating ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.deactivate_account_2")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── REQUEST ACCOUNT DELETION WARNING MODAL ── */}
      <Dialog open={showDeleteModal} onOpenChange={setShowDeleteModal}>
        <DialogContent className="max-w-lg rounded-3xl bg-white p-6 sm:p-7 font-sans border-0 shadow-2xl">
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-red-100 flex items-center justify-center text-red-700 shrink-0">
                <AlertTriangle size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900"style={{ fontFamily: "'DM Sans', sans-serif" }}>{pt("profile.request_account_deletion")}</DialogTitle>
                <p className="text-xs text-gray-500">{pt("profile.permanent_data_removal_request")}</p>
              </div>
            </div>

            <DialogDescription className="text-xs sm:text-sm text-gray-600 leading-relaxed space-y-2">
              <span className="block">{pt("profile.before_requesting_account_deletion_please_download_and_save_any_prescriptions_and_med")}</span>
              <span className="block pt-1 text-red-700 font-medium">{pt("profile.once_submitted_a_15_day_grace_period_will_start_during_this_15_day_period_you_can_can")}</span>
            </DialogDescription>

            {/* Backup Download Button */}
            <div className="bg-[#fafbf9] border border-gray-200/80 rounded-2xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <p className="text-xs font-bold text-gray-900">{pt("profile.backup_medical_attachments")}</p>
                  <p className="text-[11px] text-gray-500">{pt("profile.original_prescription_attachments_uploaded_documents")}</p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadAllData}
                  disabled={exportLoading}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-bold text-white bg-[#2d6a4f] hover:bg-[#245640] transition-colors shadow-sm disabled:opacity-50 shrink-0 active:scale-95"
                >
                  {exportLoading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                  {exportLoading ? pt("profile.preparing_download") : pt("profile.download_all_data_zip")}
                </button>
              </div>

              {exportSuccess && (
                <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                  <CheckCircle2 size={13} /> {patientText(exportSuccess)}
                </p>
              )}
              {exportError && (
                <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                  <AlertCircle size={13} /> {patientText(exportError)}
                </p>
              )}
            </div>

            {deleteSuccess ? (
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-1">
                <p className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 size={14} className="text-emerald-700" />{pt("profile.your_account_deletion_request_has_been_submitted_you_have_15_days_to_cancel_this_requ")}</p>
                <p className="text-[11px] text-emerald-700">{pt("profile.you_can_cancel_this_request_at_any_time_during_the_15_day_grace_period_from_your_pati")}</p>
              </div>
            ) : (
              <>
                {deleteError && (
                  <p className="text-xs font-medium text-red-600 flex items-center gap-1.5">
                    <AlertCircle size={13} /> {patientText(deleteError)}
                  </p>
                )}

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowDeleteModal(false)}
                    disabled={submittingDelete}
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors cursor-pointer"
                  >{pt("btn.cancel")}</button>
                  <button
                    type="button"
                    onClick={handleSendDeletionRequest}
                    disabled={submittingDelete}
                    className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
                  >
                    {submittingDelete ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.send_deletion_request")}</button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* ── CANCEL DELETION REQUEST CONFIRMATION MODAL ── */}
      <Dialog open={showCancelModal} onOpenChange={(open) => { if (!open && !cancellingDeletion) setShowCancelModal(false); }}>
        <DialogContent className="max-w-md rounded-3xl bg-white p-6 sm:p-7 font-sans border-0 shadow-2xl">
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-emerald-100 flex items-center justify-center text-emerald-700 shrink-0">
                <CheckCircle2 size={20} />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-gray-900 font-sans">{pt("profile.cancel_deletion_request")}</DialogTitle>
                <p className="text-xs text-gray-500 font-sans">{pt("profile.keep_your_patient_account_active")}</p>
              </div>
            </div>

            <DialogDescription className="text-xs sm:text-sm text-gray-600 leading-relaxed font-sans">{pt("profile.your_account_deletion_request_will_be_cancelled_and_your_account_will_remain_active")}</DialogDescription>

            {cancelError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs font-medium text-red-700 flex items-center gap-2 font-sans">
                <AlertCircle size={14} className="shrink-0" />
                <span>{patientText(cancelError)}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                disabled={cancellingDeletion}
                className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-100 transition-colors font-sans cursor-pointer"
              >{pt("profile.keep_deletion_request")}</button>
              <button
                type="button"
                onClick={handleCancelDeletionRequest}
                disabled={cancellingDeletion}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white transition-colors flex items-center gap-1.5 shadow-sm active:scale-95 disabled:opacity-50 font-sans cursor-pointer"
              >
                {cancellingDeletion ? <Loader2 size={13} className="animate-spin" /> : null}{pt("profile.cancel_deletion_request_2")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
