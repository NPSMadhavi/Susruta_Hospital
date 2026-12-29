import { patientLanguage, patientText, pt } from "./patient-i18n";
import en from "../locales/en.json";
import { interpolate } from "./language-preference";

const templates = Object.entries(en)
  .filter(
    ([, text]) =>
      /^(Please enter your phone number|Enter a valid|Please wait|Incorrect OTP\.)/.test(text) &&
      text.includes("{{"),
  )
  .map(([key, text]) => {
    const names: string[] = [];
    const source = text
      .split(/(\{\{\w+\}\})/g)
      .map((part) => {
        if (part.startsWith("{{")) {
          names.push(part.slice(2, -2));
          return "(.*?)";
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("");
    return { key, names, pattern: new RegExp("^" + source + "$") };
  });

const errorKeys: Record<string, string> = {
  email_not_verified: "errors.email_verification_required",
  email_verification_required: "errors.email_verification_required",
  unauthorized: "errors.unauthorized",
  not_authenticated: "errors.unauthorized",
  expired_otp: "errors.otp_expired",
  invalid_otp: "errors.invalid_otp",
  slot_unavailable: "errors.slot_unavailable",
  slot_not_found: "errors.slot_unavailable",
};

/** Resolve known API codes for display without mutating the response or its values. */
export function patientError(error: unknown, codeSource?: unknown): string {
  const value = (codeSource ?? error) as {
    message?: string;
    error?: string;
    code?: string;
  } | null;
  const message =
    typeof error === "string"
      ? error
      : value?.message || "An error occurred. Please try again.";
  const translated = patientText(message);
  if (patientLanguage() === "en") return translated;
  const key = errorKeys[value?.error || value?.code || ""];
  if (key && !value?.message) return pt(key);
  if (translated !== message) return translated;
  for (const template of templates) {
    const match = template.pattern.exec(message);
    if (match)
      return interpolate(
        pt(template.key),
        Object.fromEntries(
          template.names.map((name, index) => [
            name,
            patientText(match[index + 1]),
          ]),
        ),
      );
  }
  return key ? pt(key) : message;
}
