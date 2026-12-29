import { patientText, usePatientLanguage } from "@/lib/patient-i18n";

/** For shared UI primitives: excluded routes continue to render English. */
export function LocalizedText({ children }: { children: string }) {
  usePatientLanguage();
  return <>{patientText(children)}</>;
}
