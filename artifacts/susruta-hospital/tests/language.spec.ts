import { mkdirSync } from "node:fs";
import { readCatalog } from "../src/locales/catalog-node.js";
import { fileURLToPath } from "node:url";
const screenshotsDir = new URL("../test-results/screenshots/", import.meta.url);
mkdirSync(screenshotsDir, { recursive: true });
const screenshotPath = (name: string) =>
  fileURLToPath(new URL(name, screenshotsDir));
import { test, expect, type Page } from "@playwright/test";
const telugu = readCatalog("te");
const english = readCatalog("en");

for (const language of ["en", "te"] as const) {
  for (const width of [390, 1440]) {
    const text = language === "te" ? telugu : english;
    const label = (key: string, value?: string | number) =>
      text[key].replace("{{v0}}", String(value ?? ""));

    test(`merged mobile OTP login preserves language and API values: ${language}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await fixtures(page);
      await page.addInitScript((lang) => localStorage.setItem("susruta_language", lang), language);
      let authenticated = false;
      let sends = 0;
      let attempts = 0;
      await page.route("**/api/patient/me", route => route.fulfill({
        status: authenticated ? 200 : 401,
        json: authenticated ? patient : { error: "unauthorized" },
      }));
      await page.route("**/api/patient/auth/mobile/send-otp", async route => {
        expect(route.request().postDataJSON()).toMatchObject({
          phone: "+919876543210", countryCode: "IN", recaptchaToken: "test-only-recaptcha",
        });
        sends++;
        await route.fulfill({ json: { maskedPhone: "+91 ******3210", cooldownSeconds: 1 } });
      });
      await page.route("**/api/patient/auth/mobile/verify-otp", async route => {
        expect(route.request().postDataJSON()).toMatchObject({
          phone: "+919876543210", countryCode: "IN", otp: "123456", recaptchaToken: "test-only-recaptcha",
        });
        attempts++;
        if (attempts === 1) return route.fulfill({ status: 400, json: {
          error: "invalid_otp", message: "Incorrect OTP. 3 attempts remaining.",
        } });
        authenticated = true;
        await route.fulfill({ json: patient });
      });
      await page.goto("/portal/login");
      await page.getByRole("radio", { name: label("auth.mobile_number_login"), exact: true }).click();
      await page.getByPlaceholder(label("auth.mobile_number_placeholder")).fill("9876543210");
      await page.getByRole("button", { name: label("auth.mobile_send_otp"), exact: true }).click();
      await expect(page.getByText(label("auth.mobile_otp_sent_to", "+91 ******3210"), { exact: true })).toBeVisible();
      await page.getByRole("button", { name: label("auth.mobile_resend_otp"), exact: true }).click();
      expect(sends).toBe(2);
      await page.getByRole("button", { name: label("auth.mobile_change_number"), exact: true }).click();
      await expect(page.getByPlaceholder(label("auth.mobile_number_placeholder"))).toHaveValue("9876543210");
      await page.getByRole("button", { name: label("auth.mobile_send_otp"), exact: true }).click();
      // Exercise the incoming six-digit paste handler rather than filling state directly.
      await page.getByRole("textbox", { name: label("auth.mobile_otp_digit", 1), exact: true }).evaluate(input => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text", "123456");
        input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }));
      });
      for (let digit = 1; digit <= 6; digit++)
        await expect(page.getByRole("textbox", { name: label("auth.mobile_otp_digit", digit), exact: true })).toHaveValue(String(digit));
      await assertNoOverflow(page);
      await page.getByRole("button", { name: label("auth.mobile_verify_otp"), exact: true }).click();
      await expect(page.getByText(label("auth.mobile_otp_attempts_remaining", 3), { exact: true })).toBeVisible();
      await page.getByRole("button", { name: label("auth.mobile_verify_otp"), exact: true }).click();
      await expect(page).toHaveURL(/\/portal\/dashboard$/);
      expect(attempts).toBe(2);
      expect(await page.evaluate(() => localStorage.getItem("susruta_language"))).toBe(language);
    });

    test(`incoming weekly hours, doctor note and redesigned 404 translate: ${language}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await fixtures(page);
      await page.addInitScript((lang) => localStorage.setItem("susruta_language", lang), language);
      await page.route("**/api/availability/weekly-schedule", route => route.fulfill({ json: { days: [
        { date: "2026-12-28", dayName: "Monday", isToday: true, isOpen: true, isBlocked: false,
          hasCustomTiming: true, timings: ["10:00 AM – 01:30 PM", "05:00 PM – 08:30 PM"], reason: "Staff-authored custom hours" },
        { date: "2026-12-29", dayName: "Tuesday", isToday: false, isOpen: false, isBlocked: true,
          hasCustomTiming: false, timings: [], reason: "Staff-authored closure" },
      ] } }));
      await page.goto("/");
      await expect(page.getByRole("heading", { name: label("doctor_note.heading"), exact: true })).toBeAttached();
      await expect(page.getByText(`“${label("doctor_note.answer_1")}”`, { exact: true })).toBeAttached();
      await page.getByRole("button", { name: label("public.today_open"), exact: true }).or(
        page.getByRole("button", { name: label("public.today_closed"), exact: true }),
      ).click();
      const schedule = page.getByRole("dialog", { name: label("public.weekly_working_hours"), exact: true });
      await expect(schedule).toBeVisible();
      await expect(schedule.getByText(label("public.weekly_open"), { exact: true })).toBeVisible();
      await expect(schedule.getByText(label("booking.closed"), { exact: true })).toBeVisible();
      await expect(schedule.getByText("Staff-authored closure", { exact: true })).toBeVisible();
      const overflow = await schedule.evaluate(el => [...el.querySelectorAll("div")].filter(div =>
        div.scrollWidth > div.clientWidth + 1 && getComputedStyle(div).overflowX === "hidden",
      ).map(div => ({ text: div.textContent, width: div.clientWidth, scroll: div.scrollWidth })));
      expect(overflow).toEqual([]);
      await assertNoOverflow(page);
      await page.keyboard.press("Escape");
      await expect(schedule).toHaveCount(0);
      await page.goto("/missing-merge-regression-page");
      await expect(page.getByRole("heading", { name: label("not_found.title"), exact: true })).toBeVisible();
      await expect(page.getByText(label("not_found.description"), { exact: true })).toBeVisible();
      await assertNoOverflow(page);
      await page.getByRole("button", { name: label("not_found.go_back"), exact: true }).click();
      await expect(page).toHaveURL(/\/$/);
    });
  }
}

async function revealLanguageSwitcher(page: Page) {
  const switcher = page.getByRole("button", { name: /Select language|భాష ఎంచుకోండి/ });
  if (!(await page.evaluate(() => matchMedia("(min-width: 1280px)").matches)) && !(await switcher.isVisible())) {
    const toggle = page.getByRole("button", { name: /Toggle menu|మెనూ తెరవండి లేదా మూసివేయండి/ });
    await expect(toggle).toBeVisible();
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  }
  await expect(switcher).toBeVisible();
}

async function closeMobileNavigation(page: Page) {
  const toggle = page.getByRole("button", { name: /Toggle menu|మెనూ తెరవండి లేదా మూసివేయండి/ });
  if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") === "true")
    await toggle.click();
}

async function chooseLanguage(page: Page, language: "en" | "te") {
  await revealLanguageSwitcher(page);
  await page
    .getByRole("button", { name: /Select language|భాష ఎంచుకోండి/ })
    .click();
  await page
    .getByRole("menuitemradio", {
      name: language === "te" ? "తెలుగు" : "English",
      exact: true,
    })
    .click();
  await closeMobileNavigation(page);
}

for (const width of [320, 640, 768, 1024, 1279]) {
  test(`hamburger contains the language switcher at ${width}px and preserves it on desktop resize`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await fixtures(page);
    await page.goto("/");
    const toggle = page.getByRole("button", { name: /Toggle menu|మెనూ తెరవండి లేదా మూసివేయండి/ });
    const switcher = page.getByRole("button", { name: /Select language|భాష ఎంచుకోండి/ });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(switcher).toHaveCount(0);
    await revealLanguageSwitcher(page);
    await expect(page.locator("#public-mobile-navigation").getByRole("button", { name: "Select language" })).toBeVisible();
    await expect(switcher).toHaveCount(1);
    await switcher.click();
    await page.getByRole("menuitemradio", { name: "తెలుగు", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "te");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await assertNoOverflow(page);
    await toggle.click();
    await expect(switcher).toHaveCount(0);
    await revealLanguageSwitcher(page);
    await expect(switcher).toHaveText("తెలుగు");
    if ([320, 768].includes(width)) await page.screenshot({
      path: screenshotPath(`hamburger-language-te-${width}.png`), animations: "disabled",
    });

    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(toggle).toBeHidden();
    await expect(page.locator("#public-mobile-navigation")).toHaveCount(0);
    await expect(switcher).toBeVisible();
    await expect(switcher).toHaveCount(1);
    await expect(switcher).toHaveText("తెలుగు");
    const triggerBounds = await switcher.boundingBox();
    const bookingBounds = await page.locator("header a[href='/portal']:visible").boundingBox();
    expect(triggerBounds!.x + triggerBounds!.width).toBeLessThanOrEqual(bookingBounds!.x);
    await page.setViewportSize({ width, height: 1000 });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(switcher).toHaveCount(0);
    await chooseLanguage(page, "en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => localStorage.getItem("susruta_language"))).toBe("en");
    await assertNoOverflow(page);
  });
}

const patient = {
  id: 999999,
  name: "Test Patient",
  patientCode: "TEST-ONLY-001",
  email: "patient@example.test",
  phone: "+919876543210",
  countryCode: "IN",
  emailVerified: true,
  dateOfBirth: "1990-01-01",
  gender: "Female",
  address: "Test address",
  createdAt: "2026-01-01T00:00:00Z",
};

async function fixtures(page: Page, initialLogin = false) {
  let loggedIn = initialLogin;
  await page.addInitScript(() => {
    window.grecaptcha = {
      ready: (callback) => callback(),
      execute: async () => "test-only-recaptcha",
    };
  });
  await page.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname))
      return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const pathname = url.pathname;
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, json: data });
    if (pathname.endsWith("/sse"))
      return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (
      pathname === "/api/patient/auth/login" ||
      pathname === "/api/patient/auth/register"
    ) {
      loggedIn = true;
      return json(patient);
    }
    if (pathname === "/api/patient/logout") {
      loggedIn = false;
      return json({ success: true });
    }
    if (pathname === "/api/patient/me")
      return json(
        loggedIn ? patient : { error: "unauthorized" },
        loggedIn ? 200 : 401,
      );
    if (pathname === "/api/patient/notifications")
      return json({
        notifications: [
          {
            id: 1,
            notificationType: "APPOINTMENT_CONFIRMED",
            title: "Appointment Confirmed",
            message:
              "Your offline consultation on 24 December 2026 (10:00 AM) is confirmed.",
            isRead: false,
            createdAt: "2026-12-24T05:00:00Z",
          },
        ],
        unreadCount: 1,
      });
    if (pathname === "/api/appointments/offline/month-status")
      return json({ schedulingType: "TIME_BASED", days: {} });
    if (pathname === "/api/appointments/offline/slots-status")
      return json({ schedulingType: "TIME_BASED" });
    if (
      pathname === "/api/patient/appointments" &&
      route.request().method() === "POST"
    )
      return json({ id: 99999, token: "001" });
    if (
      pathname === "/api/patient/donations" &&
      route.request().method() === "POST"
    )
      return json({ id: 77, patientCode: patient.patientCode, ...route.request().postDataJSON(), status: "pending", createdAt: "2026-12-24T05:30:00Z" });
    if (pathname.includes("/settings"))
      return json({
        hospitalName: "Susruta Hospital",
        onlineBookingEnabled: true,
        phone: "0000000000",
      });
    if (pathname === "/api/direct-calls/patient/active") return json(null);
    if (pathname.endsWith("/delete-request")) return json({ request: null });
    if (pathname.includes("visitor"))
      return json({ success: true, totalUniqueVisitors: 10, todayVisitors: 1 });
    if (/\/auth\/me|\/admin\/me|\/doctor\/me/.test(pathname))
      return json({ error: "unauthorized" }, 401);
    return json([]);
  });
}

test("Telugu booking retains English API values; notifications, donation and legal pages translate", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-24T05:30:00Z"));
  await fixtures(page, true);
  await page.addInitScript(() =>
    localStorage.setItem("susruta_language", "te"),
  );
  await page.goto("/portal/dashboard");
  await page
    .getByRole("button", { name: "నోటిఫికేషన్లు", exact: true })
    .click();
  await expect(
    page.getByText("అపాయింట్‌మెంట్ నిర్ధారించబడింది", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/డిసెంబర్/)).toBeVisible();
  await page
    .getByRole("button", { name: "నోటిఫికేషన్లు", exact: true })
    .click();
  await page
    .getByRole("button", { name: "అపాయింట్‌మెంట్ బుక్ చేయండి", exact: true })
    .click();
  await page.getByRole("button", { name: /ఆసుపత్రిలో కన్సల్టేషన్/ }).click();
  // Select the last day in the current month, which is always later than the test's clock.
  await page.getByRole("button", { name: "31", exact: true }).click();
  await page.getByRole("button", { name: "తర్వాత", exact: true }).click();
  await page.getByRole("button", { name: /ఉదయం కన్సల్టేషన్/ }).click();
  await page.getByRole("button", { name: "తర్వాత", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const confirmation = page.getByText("బుకింగ్ నిర్ధారించండి", { exact: true });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.locator("..")).toHaveCSS("opacity", "1");
  await assertNoOverflow(page);
  await page.screenshot({
    path: screenshotPath("booking-te-mobile.png"),
  });
  const request = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/patient/appointments" &&
      request.method() === "POST",
  );
  await page
    .getByRole("button", { name: "నిర్ధారించండి", exact: true })
    .click();
  const body = (await request).postDataJSON();
  expect(body.timeSlot).toBe("10 AM - 1:30 PM");
  expect(body.patientName).toBe("Test Patient");
  await expect(
    page.getByText("మీ అపాయింట్‌మెంట్ నిర్ధారించబడింది!", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: telugu["booking.go_to_dashboard"], exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: /విరాళం ఇవ్వండి/ })
    .last()
    .click();
  await page
    .getByRole("button", {
      name: "అవును, విరాళం ఇవ్వాలనుకుంటున్నాను",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: telugu["donation.have_donated"], exact: true }).click();
  await expect(
    page.getByText("మీరు ఇచ్చిన విరాళం మొత్తం ఇవ్వండి.", { exact: true }),
  ).toBeVisible();
  await page.locator('input[placeholder="e.g. 500"]').fill("500");
  await page.locator('input[placeholder="e.g. 892341"]').fill("123456");
  const donation = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/patient/donations" &&
      request.method() === "POST",
  );
  await page.getByRole("button", { name: telugu["donation.have_donated"], exact: true }).click();
  expect((await donation).postDataJSON().amount).toBe("500");
  await expect(page.getByText("ధన్యవాదాలు! 🙏", { exact: true })).toBeVisible();
  for (const route of ["/terms", "/privacy-policy", "/medical-disclaimer"]) {
    await page.goto(route);
    await expect(page.locator("html")).toHaveAttribute("lang", "te");
    await expect(page.getByRole("heading", { level: 1 })).not.toContainText(
      /[a-zA-Z]/,
    );
    await expect(
      page.getByRole("button", { name: /language|భాష/ }),
    ).toHaveCount(0);
  }
});

test("documents, prescription preview/download and profile editing preserve patient data", async ({
  page,
}) => {
  await fixtures(page, true);
  await page.addInitScript(() =>
    localStorage.setItem("susruta_language", "te"),
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ZkAAAAASUVORK5CYII=",
    "base64",
  );
  let documents: unknown[] = [];
  await page.route("**/api/patient/documents", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      const document = {
        id: 99999,
        ...body,
        createdAt: "2026-12-24T05:30:00Z",
      };
      documents.push(document);
      return route.fulfill({ json: document });
    }
    return route.fulfill({ json: documents });
  });
  await page.route("**/api/storage/uploads/request-url", (route) =>
    route.fulfill({
      json: {
        uploadURL: "http://localhost:5174/api/test-only-upload",
        objectPath: "/test-only/report.png",
      },
    }),
  );
  await page.route("**/api/test-only-upload", (route) =>
    route.fulfill({ status: 204 }),
  );
  await page.route("**/api/storage/test-only/report.png*", (route) =>
    route.fulfill({ contentType: "image/png", body: png }),
  );
  await page.route("**/api/patient/appointments", (route) =>
    route.fulfill({
      json: [
        {
          id: 99998,
          date: "2026-12-01",
          timeSlot: "10 AM - 1:30 PM",
          status: "completed",
          patientName: patient.name,
          patientPhone: patient.phone,
          documents: [],
          prescription: {
            id: 99997,
            photoObjectPath: "/test-only/report.png",
            notes: null,
          },
        },
      ],
    }),
  );
  await page.route("**/api/patient/documents/99999", (route) => {
    documents = [];
    return route.fulfill({ json: { objectPath: "/test-only/report.png" } });
  });
  await page.route("**/api/patient/profile/name", (route) =>
    route.fulfill({
      json: {
        patient: { ...patient, name: route.request().postDataJSON().name },
      },
    }),
  );
  await page.goto("/portal/dashboard");
  await page
    .getByRole("button", { name: /^మందుల చీటీలు(?: \d+)?$/ })
    .last()
    .click();
  await page.getByRole("button", { name: "చూడండి", exact: true }).click();
  await expect(
    page.getByText("report.png", { exact: true }).first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const prescriptionDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "డౌన్‌లోడ్", exact: true }).click();
  expect((await prescriptionDownload).suggestedFilename()).toBe(
    "Prescription_1_Dec_2026.pdf",
  );
  await page
    .getByRole("button", { name: "వైద్య పత్రాలు", exact: true })
    .last()
    .click();
  await page.locator("input[type=file]").first().setInputFiles({
    name: "Medical Documents.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(
    page.getByText("Medical Documents.png", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "చూడండి", exact: true }).click();
  await expect(
    page.getByText("Medical Documents.png", { exact: true }).first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "డౌన్‌లోడ్", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("Medical Documents.png");
  await page
    .getByRole("button", {
      name: "తొలగించండి Medical Documents.png",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("వైద్య పత్రాన్ని తొలగించాలా?", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "తొలగించండి", exact: true }).click();
  await expect(
    page.getByText("ఇంకా పత్రాలు అప్‌లోడ్ చేయలేదు", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "నా వివరాలు", exact: true })
    .last()
    .click();
  await expect(page.getByText("Test address", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "మార్చండి", exact: true })
    .first()
    .click();
  await page
    .getByPlaceholder("పూర్తి పేరు ఇవ్వండి", { exact: true })
    .fill("Another Test Patient");
  const update = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/patient/profile/name",
  );
  await page.getByRole("button", { name: "సేవ్ చేయండి", exact: true }).click();
  expect((await update).postDataJSON().name).toBe("Another Test Patient");
  await expect(
    page.getByText("Another Test Patient", { exact: true }).first(),
  ).toBeVisible();
});

test("online booking and rescheduling keep slot IDs and session codes unchanged", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-24T05:30:00Z"));
  await fixtures(page, true);
  await page.addInitScript(() =>
    localStorage.setItem("susruta_language", "te"),
  );
  const slot = {
    id: 777,
    date: "2026-12-31",
    startTime: "10:00",
    endTime: "10:15",
    intervalMinutes: 15,
  };
  await page.route("**/api/online-slots/available", (route) =>
    route.fulfill({ json: [{ date: slot.date, slots: [slot] }] }),
  );
  await page.route("**/api/availability/online-config", (route) =>
    route.fulfill({ json: { onlineSchedulingType: "TIME_BASED" } }),
  );
  await page.route("**/api/online-appointments", (route) =>
    route.fulfill({ json: { id: 99999, slot } }),
  );
  await page.goto("/portal/dashboard");
  await page
    .getByRole("button", { name: "అపాయింట్‌మెంట్ బుక్ చేయండి", exact: true })
    .click();
  await page.getByRole("button", { name: /ఆన్‌లైన్ కన్సల్టేషన్/ }).click();
  await page.getByRole("button", { name: /10:00.*10:15/ }).click();
  await page.getByRole("button", { name: "తర్వాత", exact: true }).click();
  await page.getByRole("button", { name: "దాటవేయండి", exact: true }).click();
  const booked = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/api/online-appointments" &&
      request.method() === "POST",
  );
  await page
    .getByRole("button", { name: "నిర్ధారించండి", exact: true })
    .click();
  expect((await booked).postDataJSON()).toMatchObject({
    slotId: 777,
    date: "2026-12-31",
    autoAllocate: true,
    documents: [],
  });
  await expect(
    page.getByText("మీ అపాయింట్‌మెంట్ నిర్ధారించబడింది!", { exact: true }),
  ).toBeVisible();

  await page.route("**/api/patient/appointments", (route) =>
    route.fulfill({
      json: [
        {
          id: 99999,
          date: "2026-12-31",
          timeSlot: "10 AM - 1:30 PM",
          status: "confirmed",
          patientName: "Test Patient",
          patientPhone: "+919876543210",
          notes: null,
          prescription: null,
          documents: [],
          paymentStatus: "paid",
          schedulingType: "TIME_BASED",
        },
      ],
    }),
  );
  await page.route("**/api/appointments/offline/slots-status*", (route) =>
    route.fulfill({
      json: {
        schedulingType: "TIME_BASED",
        morning: {
          label: "10 AM - 1:30 PM",
          total: 14,
          remaining: 14,
          isAvailable: true,
        },
        evening: {
          label: "6 PM - 10 PM",
          total: 16,
          remaining: 16,
          isAvailable: true,
        },
      },
    }),
  );
  await page.route(
    "**/api/patient/appointments/99999/self-reschedule",
    (route) => route.fulfill({ json: { success: true } }),
  );
  await page.goto("/portal/dashboard");
  await page
    .getByRole("button", { name: /నా అపాయింట్‌మెంట్లు/ })
    .last()
    .click();
  await page
    .getByRole("button", { name: "తేదీ లేదా సమయం మార్చండి", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "30", exact: true }).click();
  await dialog.getByRole("button", { name: /10.*1:30/ }).click();
  const rescheduled = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname ===
      "/api/patient/appointments/99999/self-reschedule",
  );
  await dialog
    .getByRole("button", { name: "నిర్ధారించండి", exact: true })
    .click();
  expect((await rescheduled).postDataJSON()).toMatchObject({
    type: "physical",
    date: "2026-12-30",
    timeSlot: "10 AM - 1:30 PM",
    sessionName: "MORNING",
  });
});

test("unverified patients remain unable to book appointments", async ({
  page,
}) => {
  await fixtures(page, true);
  await page.addInitScript(() =>
    localStorage.setItem("susruta_language", "te"),
  );
  await page.route("**/api/patient/me", (route) =>
    route.fulfill({ json: { ...patient, emailVerified: false } }),
  );
  await page.goto("/portal/dashboard");
  await expect(
    page.getByText("మీ ఇమెయిల్ ధృవీకరించండి", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "అపాయింట్‌మెంట్ బుక్ చేయండి",
      exact: true,
    }),
  ).toHaveCount(0);
  await page.route("**/api/patient/auth/resend-verification", (route) =>
    route.fulfill({
      status: 503,
      json: { message: "Failed to send verification email. Please try again." },
    }),
  );
  const failure = page.waitForEvent("dialog").then(async (dialog) => {
    const message = dialog.message();
    await dialog.accept();
    return message;
  });
  await page
    .getByRole("button", { name: "ధృవీకరణ ఇమెయిల్ మళ్లీ పంపండి", exact: true })
    .click();
  expect(await failure).toBe(
    "ధృవీకరణ ఇమెయిల్ పంపలేకపోయాము. దయచేసి మళ్లీ ప్రయత్నించండి.",
  );
});

test("registration, password recovery and reset keep their original request values", async ({
  page,
}) => {
  await fixtures(page);
  await page.addInitScript(() =>
    localStorage.setItem("susruta_language", "te"),
  );
  await page.goto("/portal");
  await page
    .getByRole("button", { name: "పాస్‌వర్డ్ మర్చిపోయారా?", exact: true })
    .click();
  await page.locator("input[type=email]").fill("patient@example.test");
  const forgot = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/auth/forgot-password"),
  );
  await page.locator("button[type=submit]").click();
  expect((await forgot).postDataJSON().email).toBe("patient@example.test");
  await expect(
    page.getByText(
      "ఆ ఇమెయిల్‌తో ఖాతా ఉంటే పాస్‌వర్డ్ మార్చే లింక్ పంపాం. మీ ఇన్‌బాక్స్ చూడండి.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.goto("/portal?reset_token=test-only");
  await page.locator("input[type=password]").nth(0).fill("Test123!");
  await page.locator("input[type=password]").nth(1).fill("Different123!");
  await page.locator("button[type=submit]").click();
  await expect(
    page.getByText("పాస్‌వర్డ్‌లు ఒకేలా లేవు.", { exact: true }),
  ).toBeVisible();
  await page.locator("input[type=password]").nth(1).fill("Test123!");
  const reset = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/auth/reset-password"),
  );
  await page.locator("button[type=submit]").click();
  expect((await reset).postDataJSON()).toMatchObject({
    token: "test-only",
    password: "Test123!",
  });
  await expect(
    page.getByText(
      "మీ పాస్‌వర్డ్ మార్చబడింది. కొత్త పాస్‌వర్డ్‌తో లాగిన్ అవ్వండి.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.goto("/portal");
  await page.getByRole("button", { name: telugu["auth.create_account"], exact: true }).click();
  for (const [href, key] of [
    ["/medical-disclaimer", "auth.privacy_medical_data_disclaimer"],
    ["/terms", "auth.terms_conditions"],
    ["/privacy-policy", "auth.privacy_policy"],
  ]) {
    const legalLink = page.locator(`label a[href="${href}"]`);
    await expect(legalLink).toHaveText(english[key]);
    await expect(legalLink).toHaveAttribute("lang", "en");
    await expect(legalLink).toHaveAttribute("target", "_blank");
  }
  await page
    .getByPlaceholder("మీ పూర్తి పేరు", { exact: true })
    .fill("Registered Test Patient");
  await page.locator("input[type=date]").fill("1990-01-01");
  await page.locator("select").first().selectOption("Female");
  await page
    .getByPlaceholder("మీ పూర్తి చిరునామా ఇవ్వండి", { exact: true })
    .fill("Test address");
  await page.locator("input[type=email]").fill("register@example.test");
  await page.locator("input[type=tel]").fill("9876543210");
  await page.locator("input[type=password]").nth(0).fill("Test123!");
  await page.locator("input[type=password]").nth(1).fill("Test123!");
  for (const checkbox of await page.locator("input[type=checkbox]").all())
    await checkbox.check();
  const registration = page.waitForRequest((request) =>
    new URL(request.url()).pathname.endsWith("/auth/register"),
  );
  await page.locator("button[type=submit]").click();
  expect((await registration).postDataJSON()).toMatchObject({
    name: "Registered Test Patient",
    dateOfBirth: "1990-01-01",
    gender: "Female",
    address: "Test address",
    email: "register@example.test",
    phone: "+919876543210",
    countryCode: "IN",
  });
  await expect(page).toHaveURL(/portal\/dashboard/);
});

test("standalone treatment and condition pages follow the one global preference", async ({
  page,
}) => {
  await fixtures(page);
  await page.goto("/");
  await chooseLanguage(page, "te");
  for (const route of [
    "/treatments/",
    "/treatments/abhyanga/",
    "/treatments/basti/",
    "/treatments/nasya/",
    "/treatments/panchakarma/",
    "/treatments/shirodhara/",
    "/conditions/",
    "/conditions/arthritis/",
    "/conditions/back-pain/",
    "/conditions/diabetes/",
    "/conditions/digestive-disorders/",
    "/conditions/skin-disorders/",
  ]) {
    await page.goto(route);
    await expect(page).toHaveURL(new RegExp("/te" + route + "$"));
    await expect(page.locator("html")).toHaveAttribute("lang", "te");
    await expect(page.getByRole("heading", { level: 1 })).not.toContainText(
      /[a-zA-Z]/,
    );
    await expect(
      page.getByRole("button", { name: /language|భాష/ }),
    ).toHaveCount(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoOverflow(page);
  await page.screenshot({
    path: screenshotPath("article-te-mobile.png"),
    fullPage: true,
  });
  await page.evaluate(() => localStorage.setItem("susruta_language", "en"));
  await page.goto("/te/treatments/panchakarma/");
  await expect(page).toHaveURL(/\/treatments\/panchakarma\/$/);
  expect(new URL(page.url()).pathname).toBe("/treatments/panchakarma/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "Panchakarma Treatment",
  );
});

async function assertNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
}

async function revealLanding(page: Page) {
  // Trigger the site's existing scroll-reveal sections before capturing a full page.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += innerHeight * 0.7) {
      window.scrollTo({ top: y, behavior: "instant" });
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  await page.locator("#about").getByRole("heading").first().waitFor();
}

test("single switcher, full preference lifecycle and isolated staff routes", async ({
  page,
  context,
}) => {
  await fixtures(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  const switcher = page.getByRole("button", { name: "Select language" });
  await expect(switcher).toHaveText("English");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await revealLanding(page);
  await page.screenshot({
    path: screenshotPath("landing-en-desktop.png"),
    fullPage: true,
  });
  await chooseLanguage(page, "te");
  await expect(page.locator("html")).toHaveAttribute("lang", "te");
  await expect(
    page.getByRole("link", { name: "డాక్టర్ గురించి", exact: true }).first(),
  ).toBeVisible();
  await revealLanding(page);
  expect(
    await page.evaluate(() => localStorage.getItem("susruta_language")),
  ).toBe("te");
  await page.screenshot({
    path: screenshotPath("landing-te-desktop.png"),
    fullPage: true,
  });
  await assertNoOverflow(page);

  await page.goto("/portal");
  await expect(
    page.getByRole("button", { name: telugu["auth.create_account"], exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /language|భాష/ })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: telugu["auth.create_account"], exact: true }).click();
  await expect(page.locator("input[type=date]")).toBeVisible();
  await page
    .getByRole("button", { name: "లాగిన్ అవ్వండి", exact: true })
    .click();
  await page.locator("input[type=email]").fill("patient@example.test");
  await page.locator("input[autocomplete=current-password]").fill("Test123!");
  await page.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/portal\/dashboard/);
  await expect(
    page.getByRole("heading", { name: /Test Patient/ }),
  ).toBeVisible();
  await expect(
    page.getByText("రాబోయే అపాయింట్‌మెంట్లు", { exact: true }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: screenshotPath("portal-te-desktop.png"),
    fullPage: true,
  });
  await assertNoOverflow(page);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "te");
  const homeTab = await context.newPage();
  await homeTab.goto("/");
  await chooseLanguage(homeTab, "en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await chooseLanguage(homeTab, "te");
  await expect(page.locator("html")).toHaveAttribute("lang", "te");
  await homeTab.close();
  await expect(page.getByRole("button", { name: /language|భాష/ })).toHaveCount(
    0,
  );
  for (const label of [
    "నా అపాయింట్‌మెంట్లు",
    "మందుల చీటీలు",
    "వైద్య పత్రాలు",
    "నా వివరాలు",
  ]) {
    await page.getByRole("button", { name: label, exact: true }).last().click();
    await expect(page.locator("html")).toHaveAttribute("lang", "te");
    await assertNoOverflow(page);
  }
  await page
    .getByRole("button", { name: "లాగ్ అవుట్", exact: true })
    .last()
    .click();
  await expect(page).toHaveURL(/portal$/);
  expect(
    await page.evaluate(() => localStorage.getItem("susruta_language")),
  ).toBe("te");
  await page.goto("/");
  await chooseLanguage(page, "en");
  await page.goto("/portal");
  await page.locator("input[type=email]").fill("patient@example.test");
  await page.locator("input[autocomplete=current-password]").fill("Test123!");
  await page.locator("button[type=submit]").click();
  await expect(page).toHaveURL(/portal\/dashboard/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("heading", { name: /Welcome back, Test Patient/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /my upcoming appointments/i }),
  ).toBeVisible();
  await page.screenshot({
    path: screenshotPath("portal-en-desktop.png"),
    fullPage: true,
  });
  await page.evaluate(() => localStorage.setItem("susruta_language", "te"));
  for (const route of [
    "/admin/login",
    "/doctor",
    "/inhouseadmin",
    "/queue-display",
  ]) {
    await page.goto(route);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(
      page.getByRole("button", { name: /language|భాష/ }),
    ).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

for (const [name, width] of [
  ["small-mobile", 320],
  ["mobile", 390],
  ["tablet", 768],
  ["small-desktop", 1024],
] as const) {
  test(`${name} Telugu layout and direct portal access preserve preference`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await fixtures(page, true);
    await page.addInitScript(() =>
      localStorage.setItem("susruta_language", "te"),
    );
    await page.goto("/");
    // The existing mobile/tablet design mounts this control inside the hamburger.
    await revealLanguageSwitcher(page);
    await expect(
      page.getByRole("button", { name: "భాష ఎంచుకోండి" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "భాష ఎంచుకోండి" }),
    ).toHaveCount(1);
    await closeMobileNavigation(page);
    await revealLanding(page);
    expect(
      await page
        .locator("#home h1")
        .evaluate(
          (heading) =>
            heading.getBoundingClientRect().bottom <=
            heading.parentElement!.nextElementSibling!.getBoundingClientRect()
              .top +
              1,
        ),
    ).toBe(true);
    await page.screenshot({
      path: screenshotPath(`landing-te-${name}.png`),
      fullPage: true,
    });
    await assertNoOverflow(page);
    await page.goto("/portal/dashboard");
    await expect(
      page.getByRole("heading", { name: /Test Patient/ }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "te");
    await page.screenshot({
      path: screenshotPath(`portal-te-${name}.png`),
      fullPage: true,
    });
    await assertNoOverflow(page);
  });
}

for (const width of [320, 390, 768, 1024, 1280, 1440, 1906]) {
  test(`refined language menu and all Telugu hero slides at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await fixtures(page);
    await page.goto("/");
    const heading = page.locator("#home h1");
    const switcher = page.getByRole("button", {
      name: /Select language|భాష ఎంచుకోండి/,
    });
    await expect(heading).toHaveCSS("opacity", "1");
    const typography = () =>
      heading.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          size: style.fontSize,
          family: style.fontFamily,
          lineHeight: style.lineHeight,
          spacing: style.letterSpacing,
        };
      });
    const englishTypography = await typography();
    expect(englishTypography.size).toBe(
      width >= 1024 ? "64px" : width >= 768 ? "54px" : "36px",
    );
    if (width >= 1280) {
      const trigger = await switcher.boundingBox();
      const booking = await page
        .locator("header a[href='/portal']:visible")
        .boundingBox();
      expect(trigger!.x + trigger!.width).toBeLessThanOrEqual(booking!.x);
    }
    await revealLanguageSwitcher(page);
    await switcher.click();
    const menu = page.getByRole("menu");
    const english = page.getByRole("menuitemradio", {
      name: "English",
      exact: true,
    });
    await expect(english).toHaveAttribute("data-state", "checked");
    await expect(english).toHaveCSS("background-color", "rgb(255, 243, 237)");
    await expect(english.locator("svg")).toHaveCount(1);
    const menuBounds = await menu.boundingBox();
    expect(menuBounds!.x).toBeGreaterThanOrEqual(0);
    expect(menuBounds!.x + menuBounds!.width).toBeLessThanOrEqual(width);
    expect(
      await menu.evaluate((node) =>
        parseFloat(getComputedStyle(node).borderRadius),
      ),
    ).toBeGreaterThanOrEqual(16);
    if (width === 1440) {
      await page.screenshot({
        path: screenshotPath("language-menu-en-desktop.png"),
        animations: "disabled",
      });
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
    } else {
      await page
        .getByRole("menuitemradio", { name: "తెలుగు", exact: true })
        .click();
    }
    await expect(page.locator("html")).toHaveAttribute("lang", "te");
    await closeMobileNavigation(page);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("#about")).toContainText(
      "B.A.M.S. (Gold Medalist) · M.D. · Ph.D.",
    );
    await expect(page.locator("footer")).toContainText(
      "B.A.M.S. (Gold Medalist) · M.D. · Ph.D.",
    );
    const slides = new Set<string>();
    let teluguSize: string | undefined;
    let stableLayout:
      | {
          slotTop: number;
          slotHeight: number;
          descriptionTop: number;
          ctaTop: number;
        }
      | undefined;
    for (let index = 0; index < 4; index++) {
      await expect(heading).toHaveCSS("opacity", "1");
      const text = (await heading.textContent())!.trim();
      expect([
        telugu["hero.slide_0"],
        telugu["hero.slide_1"],
        telugu["hero.slide_2"],
        telugu["hero.slide_3"],
      ]).toContain(text);
      slides.add(text);
      const metrics = await heading.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          font: style.fontSize,
          lines:
            node.getBoundingClientRect().height / parseFloat(style.lineHeight),
          bottom: node.getBoundingClientRect().bottom + scrollY,
          slotTop: node.parentElement!.getBoundingClientRect().top + scrollY,
          slotHeight: node.parentElement!.getBoundingClientRect().height,
          descriptionTop:
            node.parentElement!.nextElementSibling!.getBoundingClientRect()
              .top + scrollY,
          ctaTop:
            node.parentElement!.nextElementSibling!.nextElementSibling!.getBoundingClientRect()
              .top + scrollY,
        };
      });
      teluguSize ??= metrics.font;
      expect(metrics.font).toBe(teluguSize);
      expect(metrics.font).toBe(
        width >= 1024 ? "54px" : width >= 768 ? "44px" : "32px",
      );
      const layout = {
        slotTop: metrics.slotTop,
        slotHeight: metrics.slotHeight,
        descriptionTop: metrics.descriptionTop,
        ctaTop: metrics.ctaTop,
      };
      stableLayout ??= layout;
      expect(layout).toEqual(stableLayout);
      expect(parseFloat(metrics.font)).toBeLessThan(
        parseFloat(englishTypography.size),
      );
      expect(metrics.bottom).toBeLessThanOrEqual(metrics.descriptionTop + 1);
      if (width >= 1024) expect(metrics.lines).toBeLessThanOrEqual(2.02);
      if (
        width === 1440 ||
        (text === telugu["hero.slide_1"] && [390, 768, 1024].includes(width))
      ) {
        const slide = Object.entries(telugu)
          .find(
            ([key, value]) => key.startsWith("hero.slide_") && value === text,
          )![0]
          .split("_")
          .pop();
        await page.locator("#home").screenshot({
          path: screenshotPath(`hero-te-slide-${slide}-${width}.png`),
        });
      }
      await assertNoOverflow(page);
      if (index < 3)
        await expect(heading).not.toHaveText(text, { timeout: 6500 });
    }
    expect(slides.size).toBe(4);
    await revealLanguageSwitcher(page);
    await switcher.click();
    const selectedTelugu = page.getByRole("menuitemradio", {
      name: "తెలుగు",
      exact: true,
    });
    await expect(selectedTelugu).toHaveAttribute("data-state", "checked");
    await expect(selectedTelugu).toHaveCSS(
      "background-color",
      "rgb(255, 243, 237)",
    );
    await expect(selectedTelugu.locator("svg")).toHaveCount(1);
    if ([390, 768, 1440].includes(width))
      await page.screenshot({
        path: screenshotPath(`language-menu-te-${width}.png`),
        animations: "disabled",
      });
    await page.keyboard.press("Escape");
    await expect(switcher).toBeFocused();
    await chooseLanguage(page, "en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(await typography()).toEqual(englishTypography);
  });
}

test.describe("language dropdown scroll stability", () => {
  for (const device of [
    { name: "desktop", viewport: { width: 1440, height: 900 }, touch: false },
    { name: "mobile", viewport: { width: 390, height: 844 }, touch: true },
    { name: "tablet", viewport: { width: 768, height: 1024 }, touch: true },
  ]) {
    test.describe(device.name, () => {
      test.use({
        viewport: device.viewport,
        isMobile: device.touch,
        hasTouch: device.touch,
      });
      for (const language of ["en", "te"] as const) {
        test(`${language}: opening and closing leaves page, scrollbar and navbar unchanged`, async ({
          page,
        }) => {
          await fixtures(page);
          await page.addInitScript(
            (lang) => localStorage.setItem("susruta_language", lang),
            language,
          );
          await page.goto("/");
          await expect(page.locator("html")).toHaveAttribute("lang", language);
          await page.evaluate(() => document.fonts.ready);
          await expect(page.locator("header img")).toHaveJSProperty(
            "complete",
            true,
          );
          await revealLanguageSwitcher(page);
          const trigger = page
            .locator("header")
            .getByLabel(/Select language|భాష ఎంచుకోండి/);
          const panel = page.locator('[role="menu"], [role="listbox"]');
          const measure = () =>
            page.evaluate(() => {
              const root = document.documentElement;
              const body = document.body;
              const rect = (node: Element) => {
                const box = node.getBoundingClientRect();
                return {
                  x: box.x,
                  y: box.y,
                  width: box.width,
                  right: box.right,
                };
              };
              const styles = (node: HTMLElement) => {
                const style = getComputedStyle(node);
                return {
                  overflowX: style.overflowX,
                  overflowY: style.overflowY,
                  paddingLeft: style.paddingLeft,
                  paddingRight: style.paddingRight,
                  marginLeft: style.marginLeft,
                  marginRight: style.marginRight,
                  pointerEvents: style.pointerEvents,
                  inlineStyle: node.getAttribute("style"),
                  scrollLock: node.getAttribute("data-scroll-locked"),
                  modalLock: node.getAttribute("data-modal-scroll-locked"),
                  scrollbarCompensation: style.getPropertyValue(
                    "--removed-body-scroll-bar-size",
                  ),
                };
              };
              const header = document.querySelector("header")!;
              return {
                viewportWidth: innerWidth,
                clientWidth: root.clientWidth,
                scrollbarWidth: innerWidth - root.clientWidth,
                scrollWidth: root.scrollWidth,
                bodyWidth: body.getBoundingClientRect().width,
                scrollX,
                scrollY,
                root: styles(root),
                body: styles(body),
                header: rect(header),
                logo: rect(header.querySelector("img")!),
                trigger: rect(
                  header.querySelector(
                    '[aria-label="Select language"], [aria-label="భాష ఎంచుకోండి"]',
                  )!,
                ),
                booking: Array.from(
                  header.querySelectorAll('a[href="/portal"]'),
                )
                  .filter((node) => node.getClientRects().length)
                  .map(rect),
              };
            });
          const snapshots: unknown[] = [];
          const activate = () =>
            device.touch ? trigger.tap() : trigger.click();
          for (const top of [0, 480]) {
            await page.evaluate(
              (y) => window.scrollTo({ top: y, behavior: "instant" }),
              top,
            );
            await expect.poll(() => page.evaluate(() => scrollY)).toBe(top);
            const baseline = await measure();
            if (!device.touch)
              expect(baseline.scrollbarWidth).toBeGreaterThan(0);
            expect(baseline.body.scrollLock).toBeNull();
            snapshots.push({ phase: `closed-${top}`, ...baseline });
            for (const dismissal of [
              "escape",
              "trigger",
              "outside",
              "selection",
            ]) {
              await activate();
              await expect(panel).toBeVisible();
              const opened = await measure();
              expect(opened).toEqual(baseline);
              snapshots.push({
                phase: `opened-${top}-${dismissal}`,
                ...opened,
              });
              if (top === 0 && dismissal === "escape")
                await page.screenshot({
                  path: screenshotPath(
                    `language-menu-stable-${language}-${device.name}.png`,
                  ),
                  animations: "disabled",
                });
              if (dismissal === "escape") await page.keyboard.press("Escape");
              else if (dismissal === "trigger") await activate();
              else if (dismissal === "outside") {
                if (device.touch) {
                  const bounds = await trigger.boundingBox();
                  await page.mouse.click(8, bounds!.y + 8);
                } else await page.mouse.click(10, 120);
              }
              else
                await panel
                  .getByText(language === "te" ? "తెలుగు" : "English", {
                    exact: true,
                  })
                  .click();
              await expect(panel).toHaveCount(0);
              expect(await measure()).toEqual(baseline);
            }
          }
          // A non-modal menu must also allow real page scrolling behind it.
          if (!device.touch) {
            await activate();
            await expect(panel).toBeVisible();
            await page.mouse.move(20, 700);
            await page.mouse.wheel(0, 160);
            await expect
              .poll(() => page.evaluate(() => scrollY))
              .toBeGreaterThan(480);
            const scrolled = await measure();
            await page.keyboard.press("Escape");
            await expect(panel).toHaveCount(0);
            expect(await measure()).toEqual(scrolled);
          }
          await test.info().attach("layout-snapshots", {
            body: JSON.stringify(snapshots, null, 2),
            contentType: "application/json",
          });
        });
      }
    });
  }
});
