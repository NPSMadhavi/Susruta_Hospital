import { useLanguage } from "@/store/use-language";
import { isPatientRoute, interpolate } from "./language-preference";
import type { TranslationValues } from "./language-preference";
import { t } from "./i18n";
import sourceKeys from "../locales/source-keys.json";
import { te as teluguMessages } from "../locales";
import { format, type FormatOptions } from "date-fns";
import { te as teluguLocale } from "date-fns/locale";

const translatedKeys = Object.fromEntries(
  Object.entries(teluguMessages)
    .filter(([, text]) => text && !text.includes("{{"))
    .map(([key, text]) => [text, key]),
);

export function isPatientInterface(): boolean {
  return (
    typeof window !== "undefined" &&
    isPatientRoute(window.location.pathname, import.meta.env?.BASE_URL ?? "/")
  );
}

export function patientLanguage(): "en" | "te" {
  return isPatientInterface() ? useLanguage.getState().lang : "en";
}

/** Subscribe display components without changing their business state or remounting. */
export function usePatientLanguage() {
  return useLanguage((state) => state.lang);
}

export function pt(key: string, values?: TranslationValues): string {
  return t(key, patientLanguage(), values);
}

/** Exact allowlist lookup for application labels. Unknown text is preserved verbatim. */
export function patientText(
  text: string | null | undefined,
  values?: TranslationValues,
): string {
  if (!text) return text ?? "";
  if (!isPatientInterface()) return interpolate(text, values);
  const key =
    (sourceKeys as Record<string, string>)[text.trim()] ||
    translatedKeys[text.trim()];
  if (!key && /\b(?:AM|PM)\b/i.test(text)) return patientTime(text);
  return key
    ? text.slice(0, text.length - text.trimStart().length) +
        pt(key, values) +
        text.slice(text.trimEnd().length)
    : interpolate(text, values);
}

export function patientLocale(englishLocale = "en-IN"): string {
  return patientLanguage() === "te" ? "te-IN" : englishLocale;
}

/** Display-only date-fns formatting; ISO values used by the API stay unchanged. */
export function patientDate(
  date: Date | number | string,
  pattern: string,
  options?: FormatOptions,
): string {
  return format(date, pattern, {
    ...options,
    locale: patientLanguage() === "te" ? teluguLocale : options?.locale,
  });
}

export function patientAmount(amount: number): string {
  return new Intl.NumberFormat(patientLocale(), {
    style: "currency",
    currency: "INR",
  }).format(amount);
}

/** Only use an explicitly supplied Telugu version of public, nonclinical content. */
export function publicContent(record: unknown, field: string): string {
  if (!record || typeof record !== "object") return "";
  const values = record as Record<string, unknown>;
  const approved = values[field + "Te"];
  if (
    patientLanguage() === "te" &&
    typeof approved === "string" &&
    approved.trim()
  )
    return approved;
  return typeof values[field] === "string" ? (values[field] as string) : "";
}

/** Format time labels at the rendering boundary, keeping appointment values intact. */
export function patientTime(text: string): string {
  if (patientLanguage() !== "te") return text;
  return text.replace(
    /(\d{1,2}(?::\d{2})?)\s*(AM|PM)\b/gi,
    (_, time: string, period: string) => {
      const hour = Number(time.split(":")[0]);
      const label =
        period.toUpperCase() === "AM"
          ? hour === 12 || hour < 4
            ? "రాత్రి"
            : "ఉదయం"
          : hour === 12 || hour < 4
            ? "మధ్యాహ్నం"
            : hour < 7
              ? "సాయంత్రం"
              : "రాత్రి";
      return label + " " + time;
    },
  );
}
