import { useLayoutEffect, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useLanguage } from "@/store/use-language";
import { isPatientRoute } from "@/lib/language-preference";

/** Route boundary also covers dialogs rendered through React portals. */
export function PatientLanguageProvider({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  const lang = useLanguage((state) => state.lang);
  const activeLanguage = isPatientRoute(location) ? lang : "en";
  useLayoutEffect(() => {
    document.documentElement.lang = activeLanguage;
    document.documentElement.dataset.patientLanguage = activeLanguage;
  }, [activeLanguage]);
  return <>{children}</>;
}
