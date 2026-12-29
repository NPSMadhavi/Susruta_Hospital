export type Language = "en" | "te";
export const LANGUAGE_KEY = "susruta_language";

export function readLanguage(storage?: Pick<Storage, "getItem">): Language {
  try {
    return (storage ?? window.localStorage).getItem(LANGUAGE_KEY) === "te"
      ? "te"
      : "en";
  } catch {
    return "en";
  }
}

export function saveLanguage(
  lang: Language,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    (storage ?? window.localStorage).setItem(LANGUAGE_KEY, lang);
  } catch {
    /* The current tab still works when browser storage is unavailable. */
  }
}

export function isPatientRoute(pathname: string, basePath = "/"): boolean {
  const base = basePath.replace(/\/$/, "");
  const route =
    base && (pathname === base || pathname.startsWith(base + "/"))
      ? pathname.slice(base.length) || "/"
      : pathname;
  return !/^\/(admin|inhouseadmin|doctor|queue-display|pharmacy)(\/|$)/.test(
    route,
  );
}

export type TranslationValues = Record<
  string,
  string | number | null | undefined
>;
export function interpolate(
  text: string,
  values: TranslationValues = {},
): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    !(key in values) ? match : String(values[key] ?? ""),
  );
}
