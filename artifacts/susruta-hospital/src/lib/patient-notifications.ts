import en from "../locales/en.json";
import { interpolate } from "./language-preference";
import { patientLanguage, patientTime, pt } from "./patient-i18n";
import sourceKeys from "../locales/source-keys.json";

/** Match only exact, application-generated templates. Free-text notices stay verbatim. */
const templates = Object.entries(en)
  .filter(
    ([, text]) =>
      /^(Your (offline|online|prescription)|Document "|Payment received)/.test(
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
      ...text.matchAll(/\(\{\{(\w+)\}\}(?: – \{\{(\w+)\}\})?\)/g),
    ].flatMap((match) => [match[1], match[2]].filter(Boolean));
    return {
      key,
      names,
      dateNames,
      timeNames,
      specificity: text.replace(/\{\{\w+\}\}/g, "").length,
      pattern: new RegExp("^" + parts.join("") + "$", "s"),
    };
  })
  .sort((a, b) => b.specificity - a.specificity);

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

export function notificationText(
  item: { notificationType: string; title: string; message: string },
  field: "title" | "message",
): string {
  const original = item[field];
  if (
    patientLanguage() !== "te" ||
    !supportedTypes.has(item.notificationType.toUpperCase())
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
        return interpolate(pt(template.key), values);
      }
    }
  }
  return original;
}

function notificationDate(value: string): string {
  const match = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(value);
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
