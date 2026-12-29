import en from "../locales/en.json";
import te from "../locales/te.json";
import { interpolate, type TranslationValues } from "./language-preference";
export function t(
  key: string,
  lang: "en" | "te",
  values: TranslationValues = {},
): string {
  const english = (en as Record<string, string>)[key] ?? "";
  return interpolate(
    (lang === "te" ? (te as Record<string, string>)[key] : english) || english,
    values,
  );
}
export function useTranslation() {
  return t;
}
