import test from "node:test";
import assert from "node:assert/strict";
import {
  patientLanguage,
  patientText,
  patientDate,
  patientLocale,
  patientTime,
  patientAmount,
  publicContent,
} from "./patient-i18n";
import { notificationText } from "./patient-notifications";
import { patientError } from "./patient-feedback";
import { useLanguage } from "../store/use-language";
import { fmtTimestamp, todayIST } from "./ist";

const browser = { location: { pathname: "/portal/dashboard" } };
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: browser,
});

test("patient locale helpers preserve ISO values and IST while translating display labels", () => {
  useLanguage.setState({ lang: "te" });
  const iso = "2026-12-24T18:45:00Z";
  assert.equal(patientLanguage(), "te");
  assert.equal(patientLocale(), "te-IN");
  assert.match(
    patientDate(new Date("2026-12-24T12:00:00Z"), "MMMM"),
    /డిసెంబర్/,
  );
  assert.equal(
    patientTime("10:00 AM - 1:30 PM"),
    "ఉదయం 10:00 - మధ్యాహ్నం 1:30",
  );
  assert.ok(patientAmount(1234.5).includes("1,234.50"));
  assert.equal(
    fmtTimestamp(iso, { day: "numeric" }),
    new Date(iso).toLocaleString("te-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
    }),
  );
  assert.match(todayIST(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(iso, "2026-12-24T18:45:00Z");
});

test("excluded portals keep the original English locale despite a Telugu preference", () => {
  for (const route of [
    "/admin",
    "/inhouseadmin",
    "/doctor/appointments",
    "/queue-display",
  ]) {
    browser.location.pathname = route;
    assert.equal(patientLanguage(), "en");
    assert.equal(patientText("Dashboard"), "Dashboard");
    assert.equal(patientLocale("en-US"), "en-US");
    assert.equal(patientTime("10:00 AM"), "10:00 AM");
  }
  browser.location.pathname = "/portal/dashboard";
});

test("visible feedback updates when the shared language changes without remounting", () => {
  const visible = patientText("Dashboard");
  assert.equal(visible, "ప్రధాన పేజీ");
  useLanguage.setState({ lang: "en" });
  assert.equal(patientText(visible), "Dashboard");
  useLanguage.setState({ lang: "te" });
});

test("public content requires an explicit Telugu version and otherwise keeps the English original", () => {
  assert.equal(
    publicContent(
      {
        content: "An approved public paragraph",
        contentTe: "అనుమతించిన తెలుగు పాఠ్యం",
      },
      "content",
    ),
    "అనుమతించిన తెలుగు పాఠ్యం",
  );
  assert.equal(
    publicContent({ content: "Original testimonial" }, "content"),
    "Original testimonial",
  );
  assert.equal(
    publicContent(
      { content: "Original testimonial", contentTe: " " },
      "content",
    ),
    "Original testimonial",
  );
});

test("notification templates translate dates and times without changing source records or document names", () => {
  const notification = {
    notificationType: "APPOINTMENT_CONFIRMED",
    title: "Appointment Confirmed",
    message:
      "Your offline consultation on 24 December 2026 (10:00 AM) is confirmed.",
  };
  const copy = JSON.stringify(notification);
  assert.equal(
    notificationText(notification, "title"),
    "అపాయింట్‌మెంట్ నిర్ధారించబడింది",
  );
  assert.match(notificationText(notification, "message"), /డిసెంబర్/);
  assert.match(notificationText(notification, "message"), /ఉదయం 10:00/);
  assert.equal(JSON.stringify(notification), copy);
  const document = {
    notificationType: "CONSULTATION_DOCUMENTS_AVAILABLE",
    title: "Consultation Documents Available",
    message:
      'Document "Download" has been uploaded for your online consultation on 24 December 2026.',
  };
  assert.match(notificationText(document, "message"), /"Download"/);
  const unknown = {
    notificationType: "CUSTOM_MESSAGE",
    title: "Home",
    message: "A staff-authored message with 10:00 AM and patient notes.",
  };
  assert.equal(notificationText(unknown, "title"), unknown.title);
  assert.equal(notificationText(unknown, "message"), unknown.message);
});

test("known API codes and validation templates translate only feedback; unknown errors are preserved", () => {
  assert.match(
    patientError({ error: "email_verification_required" }),
    /ఇమెయిల్/,
  );
  assert.match(
    patientError("Please enter your phone number (10 digits after +91)."),
    /10 అంకెలు/,
  );
  assert.equal(
    patientError({
      error: "unknown_code",
      message: "An unrecognized server message.",
    }),
    "An unrecognized server message.",
  );
  assert.equal(patientText("Test Patient"), "Test Patient");
});

test("mobile OTP feedback preserves cooldowns and remaining attempts in both languages", () => {
  const messages = [
    "Please wait 27 seconds before requesting another OTP.",
    "Incorrect OTP. 3 attempts remaining.",
    "Incorrect OTP. 1 attempt remaining.",
  ];
  useLanguage.setState({ lang: "te" });
  for (const [index, message] of messages.entries()) {
    const translated = patientError({ error: "invalid_otp", message });
    assert.notEqual(translated, message);
    assert.match(translated, new RegExp(["27", "3", "1"][index]));
    assert.match(translated, /[\u0C00-\u0C7F]/);
  }
  useLanguage.setState({ lang: "en" });
  for (const message of messages)
    assert.equal(patientError({ error: "invalid_otp", message }), message);
  useLanguage.setState({ lang: "te" });
});

test("schedule update, timing update, booking, and reminder notifications translate titles and descriptions", () => {
  useLanguage.setState({ lang: "te" });
  const cases = [
    {
      notificationType: "CONSULTATION_TIMING_UPDATED",
      title: "Consultation Timing Updated",
      message:
        "Susruta Hospital has updated its consultation timings for 24 December 2026 (Previous: 10:00 AM - 1:30 PM; Updated: 11:00 AM - 2:00 PM). Please check the latest available consultation schedule before booking your appointment.",
    },
    {
      notificationType: "APPOINTMENT_DATE_BLOCKED",
      title: "Appointment Schedule Update",
      message:
        "Susruta Hospital has blocked appointments for 24 December 2026, 25 December 2026 due to a schedule update. Please check the available appointment dates before booking your consultation.",
    },
    {
      notificationType: "APPOINTMENT_SESSION_BLOCKED",
      title: "Consultation Session Blocked",
      message:
        "Susruta Hospital has blocked the Morning consultation session (10:00 AM - 1:30 PM) on 24 December 2026. Please check the Patient Portal for available sessions.",
    },
    {
      notificationType: "APPOINTMENT_REMINDER_24H",
      title: "Appointment Reminder – Tomorrow",
      message:
        "Your online consultation is scheduled for tomorrow, 10:00 AM - 10:30 AM. Log in to your Patient Portal before the scheduled time.",
    },
    {
      notificationType: "APPOINTMENT_BOOKED",
      title: "Offline Appointment Booked",
      message:
        "Your offline consultation on 2026-12-24 (10:00 AM - 1:30 PM) has been booked.",
    },
  ];

  for (const item of cases) {
    const titleTe = notificationText(item, "title");
    const msgTe = notificationText(item, "message");
    assert.notEqual(titleTe, item.title);
    assert.notEqual(msgTe, item.message);
    assert.match(titleTe, /[\u0C00-\u0C7F]/);
    assert.match(msgTe, /[\u0C00-\u0C7F]/);
  }

  useLanguage.setState({ lang: "en" });
  for (const item of cases) {
    assert.equal(notificationText(item, "title"), item.title);
    assert.equal(notificationText(item, "message"), item.message);
  }
  useLanguage.setState({ lang: "te" });
});
