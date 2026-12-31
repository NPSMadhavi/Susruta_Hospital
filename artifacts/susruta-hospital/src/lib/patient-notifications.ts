import { en } from "../locales";
import { interpolate } from "./language-preference";
import { patientLanguage, patientTime, pt } from "./patient-i18n";
import sourceKeys from "../locales/source-keys.json";

/** Match only exact, application-generated templates. Free-text notices stay verbatim. */
const templates = Object.entries(en)
  .filter(
    ([, text]) =>
      /^(Your (offline|online|prescription|appointment|\{\{v0\}\} )|Document "|Payment received|Susruta Hospital has )/.test(
        text,
      ) && text.includes("{{"),
  )
  .map(([key, text]) => {
    const names: string[] = [];
    const parts = text.split(/(\{\{\w+\}\})/g).map((part) => {
      if (/^\{\{\w+\}\}$/.test(part)) {
        names.push(part.slice(2, -2));
        return "(.*?)";
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    });
    const dateNames = [
      ...text.matchAll(/(?:on|for|from|to) \{\{(\w+)\}\}/g),
    ].map((match) => match[1]);
    const timeNames = [
      ...text.matchAll(/(?:\(|\bPrevious: |\bUpdated: |\btomorrow, |\{\{v1\}\}, )\{\{(\w+)\}\}(?: – \{\{(\w+)\}\})?/g),
    ].flatMap((match) => [match[1], match[2]].filter(Boolean));
    return {
      key,
      names,
      dateNames: Array.from(new Set(dateNames)),
      timeNames: Array.from(new Set(timeNames)),
      specificity: text.replace(/\{\{\w+\}\}/g, "").length,
      pattern: new RegExp("^" + parts.join("") + "$", "s"),
    };
  })
  .sort((a, b) => b.specificity - a.specificity);

const nounTranslations: Record<string, string> = {
  "online consultation": "ఆన్‌లైన్ కన్సల్టేషన్",
  "offline consultation": "హాస్పిటల్ కన్సల్టేషన్",
  "offline consultation session": "హాస్పిటల్ కన్సల్టేషన్ సెషన్",
  "Morning": "ఉదయం",
  "Evening": "సాయంత్రం",
  "Consultation": "కన్సల్టేషన్",
  "online": "ఆన్‌లైన్",
  "offline": "హాస్పిటల్",
};

const supportedTypes = new Set([
  "APPOINTMENT_BOOKED",
  "APPOINTMENT_CONFIRMED",
  "APPOINTMENT_CANCELLED",
  "APPOINTMENT_REJECTED",
  "APPOINTMENT_RESCHEDULED",
  "APPOINTMENT_DATE_BLOCKED",
  "APPOINTMENT_SESSION_BLOCKED",
  "CONSULTATION_TIMING_UPDATED",
  "APPOINTMENT_REMINDER",
  "APPOINTMENT_NEXT_NOTIFY",
  "CONSULTATION_STARTED",
  "CONSULTATION_COMPLETED",
  "QUEUE_UPDATED",
  "PAYMENT_SUCCESS",
  "PAYMENT_FAILED",
  "PRESCRIPTION_UPLOADED",
  "CONSULTATION_DOCUMENTS_AVAILABLE",
]);

function isSupportedNotificationType(type: string): boolean {
  const upper = (type || "").toUpperCase();
  return supportedTypes.has(upper) || upper.startsWith("APPOINTMENT_REMINDER");
}

export function notificationText(
  item: { notificationType: string; title: string; message: string },
  field: "title" | "message",
): string {
  const original = item[field];
  if (
    patientLanguage() !== "te" ||
    !isSupportedNotificationType(item.notificationType)
  )
    return original;
  const key = (sourceKeys as Record<string, string>)[original];
  if (key) return pt(key);
  if (field === "message") {
    for (const template of templates) {
      const match = template.pattern.exec(original);
      if (match) {
        const values = Object.fromEntries(
          template.names.map((name, index) => [name, match[index + 1]]),
        );
        for (const name of template.dateNames)
          values[name] = notificationDate(values[name]);
        for (const name of template.timeNames)
          values[name] = patientTime(values[name]);
        for (const [k, v] of Object.entries(values)) {
          if (nounTranslations[v]) values[k] = nounTranslations[v];
        }
        return interpolate(pt(template.key), values);
      }
    }
  }
  return original;
}

function formatSingleDateTe(value: string): string {
  const trimmed = value.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    return new Intl.DateTimeFormat("te-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]), 12)));
  }
  const match = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(trimmed);
  if (!match) return value;
  const months = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
  ];
  const month = months.indexOf(match[2].slice(0, 3).toLowerCase());
  if (month < 0) return value;
  return new Intl.DateTimeFormat("te-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(Number(match[3]), month, Number(match[1]), 12)));
}

function notificationDate(value: string): string {
  if (value.includes(",")) {
    return value
      .split(",")
      .map((part) => formatSingleDateTe(part))
      .join(", ");
  }
  return formatSingleDateTe(value);
}
