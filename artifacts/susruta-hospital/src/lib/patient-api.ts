const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const API = `${BASE}/api/patient`;
import { apiFetch } from "./api-fetch";

async function req(path: string, opts: RequestInit = {}, recaptchaToken?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(opts.headers as any) };
  if (recaptchaToken) {
    headers["x-recaptcha-token"] = recaptchaToken;
  }
  const res = await apiFetch(`${API}${path}`, {
    credentials: "include",
    headers,
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw { status: res.status, ...data };
  return data;
}

export const patientApi = {
  register: (
    body: {
      name: string;
      dateOfBirth: string;
      gender: string;
      country: string;
      state: string;
      city: string;
      postalCode?: string;
      address?: string;
      email: string;
      phone: string;
      countryCode: string;
      password: string;
      recaptchaToken?: string;
    },
    recaptchaToken?: string
  ) =>
    req(
      "/auth/register",
      { method: "POST", body: JSON.stringify({ ...body, recaptchaToken: recaptchaToken || body.recaptchaToken }) },
      recaptchaToken || body.recaptchaToken
    ),

  login: (
    body: { email: string; password: string; recaptchaToken?: string },
    recaptchaToken?: string
  ) =>
    req(
      "/auth/login",
      { method: "POST", body: JSON.stringify({ ...body, recaptchaToken: recaptchaToken || body.recaptchaToken }) },
      recaptchaToken || body.recaptchaToken
    ),

  sendMobileLoginOtp: (
    body: { phone: string; countryCode?: string; recaptchaToken?: string },
    recaptchaToken?: string
  ) =>
    req(
      "/auth/mobile/send-otp",
      { method: "POST", body: JSON.stringify({ ...body, recaptchaToken: recaptchaToken || body.recaptchaToken }) },
      recaptchaToken || body.recaptchaToken
    ),

  verifyMobileLoginOtp: (
    body: { phone: string; countryCode?: string; otp: string; recaptchaToken?: string },
    recaptchaToken?: string
  ) =>
    req(
      "/auth/mobile/verify-otp",
      { method: "POST", body: JSON.stringify({ ...body, recaptchaToken: recaptchaToken || body.recaptchaToken }) },
      recaptchaToken || body.recaptchaToken
    ),

  reactivate: (
    body: { email: string; password: string; recaptchaToken?: string },
    recaptchaToken?: string
  ) =>
    req(
      "/auth/reactivate",
      { method: "POST", body: JSON.stringify({ ...body, recaptchaToken: recaptchaToken || body.recaptchaToken }) },
      recaptchaToken || body.recaptchaToken
    ),

  postalLookup: (postalCode: string, countryCode?: string): Promise<{
    found: boolean;
    suggestions: Array<{ countryCode: string; country: string; state: string; city: string; label: string }>;
  }> => {
    const params = new URLSearchParams({ postalCode });
    if (countryCode) params.set("countryCode", countryCode);
    return req(`/location/postal-lookup?${params.toString()}`, { method: "GET" });
  },

  logout: () => req("/logout", { method: "POST" }),

  forgotPassword: (email: string, recaptchaToken?: string) =>
    req(
      "/auth/forgot-password",
      { method: "POST", body: JSON.stringify({ email, recaptchaToken }) },
      recaptchaToken
    ),

  resetPassword: (token: string, password: string, recaptchaToken?: string) =>
    req(
      "/auth/reset-password",
      { method: "POST", body: JSON.stringify({ token, password, recaptchaToken }) },
      recaptchaToken
    ),

  resendVerification: () => req("/auth/resend-verification", { method: "POST" }),

  me: () => req("/me"),

  getAppointments: () => req("/appointments"),

  bookAppointment: (body: { date: string; timeSlot: string; reason?: string; patientName: string; patientPhone: string }) =>
    req("/appointments", { method: "POST", body: JSON.stringify(body) }),

  confirmFollowup: (id: number) =>
    req(`/appointments/${id}/confirm-followup`, { method: "PATCH" }),

  chooseReschedule: (id: number, chosenDate: string, chosenTime?: string, slotId?: number, type?: string) =>
    req(`/appointments/${id}/choose-reschedule`, { method: "PATCH", body: JSON.stringify({ chosenDate, chosenTime, slotId, type }) }),

  selfReschedule: (
    id: number,
    body: { type: "physical" | "online"; date?: string; timeSlot?: string; sessionName?: "MORNING" | "EVENING"; slotId?: number }
  ) =>
    req(`/appointments/${id}/self-reschedule`, { method: "PATCH", body: JSON.stringify(body) }),

  updateName: (name: string) =>
    req("/profile/name", { method: "PATCH", body: JSON.stringify({ name }) }),

  updateDetails: (body: { dateOfBirth?: string; gender?: string; postalCode?: string | null; country?: string; state?: string; city?: string; address?: string | null }) =>
    req("/profile/details", { method: "PATCH", body: JSON.stringify(body) }),

  updateAddress: (address: string | null) =>
    req("/profile/address", { method: "PATCH", body: JSON.stringify({ address }) }),

  updateAvatar: (avatarUrl: string | null) =>
    req("/profile/avatar", { method: "PATCH", body: JSON.stringify({ avatarUrl }) }),

  requestEmailOtp: (newEmail: string) =>
    req("/profile/request-email-otp", { method: "POST", body: JSON.stringify({ newEmail }) }),

  verifyEmailOtp: (newEmail: string, otp: string) =>
    req("/profile/verify-email-otp", { method: "POST", body: JSON.stringify({ newEmail, otp }) }),

  requestPhoneOtp: (newPhone: string, countryCode?: string) =>
    req("/profile/request-phone-otp", { method: "POST", body: JSON.stringify({ newPhone, countryCode }) }),

  verifyPhoneOtp: (newPhone: string, otp: string, countryCode?: string) =>
    req("/profile/verify-phone-otp", { method: "POST", body: JSON.stringify({ newPhone, otp, countryCode }) }),

  deactivateAccount: () => req("/account/deactivate", { method: "POST" }),

  requestAccountDeletion: (reason?: string) =>
    req("/account/delete-request", { method: "POST", body: JSON.stringify({ reason }) }),

  getAccountDeletionRequest: () => req("/account/delete-request"),

  cancelAccountDeletion: () => req("/account/delete-request/cancel", { method: "POST" }),
};
