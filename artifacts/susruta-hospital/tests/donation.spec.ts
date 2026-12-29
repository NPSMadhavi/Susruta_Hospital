import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const dictionaries = {
  en: JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8")),
  te: JSON.parse(readFileSync(new URL("../src/locales/te.json", import.meta.url), "utf8")),
};
const patient = { id: 4242, patientCode: "PT042", name: "Donation Test Patient", email: "donor@example.test",
  phone: "+919876543210", emailVerified: true, createdAt: "2026-01-01T00:00:00Z" };
const createdAt = "2026-10-21T08:25:00Z";

async function setup(page: Page, lang: "en" | "te", qr = false, code: string | null = patient.patientCode) {
  await page.addInitScript(language => localStorage.setItem("susruta_language", language), lang);
  await page.context().route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const json = (data: unknown, status = 200) => route.fulfill({ status, json: data });
    if (url.pathname.endsWith("/sse")) return route.fulfill({ contentType: "text/event-stream", body: "" });
    if (url.pathname === "/api/patient/me") return json({ ...patient, patientCode: code });
    if (url.pathname === "/api/patient/notifications") return json({ notifications: [], unreadCount: 0 });
    if (url.pathname === "/api/direct-calls/patient/active") return json(null);
    if (url.pathname.endsWith("/delete-request")) return json({ request: null });
    if (url.pathname.includes("visitor")) return json({ totalUniqueVisitors: 10, todayVisitors: 1 });
    if (url.pathname.includes("/settings")) return json({ phonepeQrObjectPath: qr ? "/test-qr.png" : null });
    if (url.pathname === "/api/storage/test-qr.png") {
      const { default: QRCode } = await import("qrcode");
      return route.fulfill({ contentType: "image/png", body: await QRCode.toBuffer("TEST-ONLY-NO-PAYMENT", { width: 160 }) });
    }
    return json([]);
  });
  await page.goto("/portal/dashboard");
  const t = (key: string) => dictionaries[lang][key] as string;
  const open = async () => {
    if ((page.viewportSize()?.width ?? 1440) < 768) {
      await page.getByRole("button", { name: t("portal.toggle_menu"), exact: true }).click();
      await page.getByRole("button", { name: t("portal.donate"), exact: true }).click();
    } else await page.getByRole("button", { name: t("portal.donate_support"), exact: true }).last().click();
    await expect(page.getByRole("dialog")).toBeVisible();
  };
  await open();
  return { t, open, dialog: page.getByRole("dialog") };
}

async function noOverflow(page: Page) {
  const dimensions = await page.getByRole("dialog").evaluate(dialog => {
    const box = dialog.getBoundingClientRect();
    return { left: box.left, right: box.right, bottom: box.bottom, top: box.top,
      viewport: innerWidth, height: innerHeight, overflow: dialog.scrollWidth > dialog.clientWidth + 1,
      bodyOverflow: [...dialog.querySelectorAll(".donation-body")].some(body => body.scrollWidth > body.clientWidth + 1) };
  });
  expect(dimensions.left).toBeGreaterThanOrEqual(0);
  expect(dimensions.right).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.top).toBeGreaterThanOrEqual(0);
  expect(dimensions.bottom).toBeLessThanOrEqual(dimensions.height);
  expect(dimensions.overflow || dimensions.bodyOverflow).toBe(false);
}

for (const lang of ["en", "te"] as const) {
  for (const width of [320, 390, 768, 1440]) {
    test(`three donation screens validate, prevent duplicate submits and show pending status: ${lang}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 900 });
      const { t, open, dialog } = await setup(page, lang);
      await expect(dialog.getByRole("heading")).toContainText(t("donation.appeal_title"));
      await expect(dialog.locator(".donation-benefits li")).toHaveCount(3);
      await noOverflow(page);
      await dialog.getByRole("button", { name: t("portal.maybe_next_time"), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await open();
      await dialog.getByRole("button", { name: t("booking.close"), exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await open();
      if (width === 1440) await dialog.screenshot({ path: `test-results/screenshots/donation-invitation-${lang}.png` });
      await dialog.getByRole("button", { name: t("portal.yes_i_want_to_donate"), exact: true }).click();
      await expect(dialog.getByRole("heading")).toHaveText(t("portal.scan_confirm_your_donation"));
      await expect(dialog.locator(".donation-patient-code")).toHaveText(patient.patientCode);
      await expect(dialog.getByText(t("portal.qr_will_be_available_soon_ask_us_for_upi_id_directly"), { exact: true })).toBeVisible();
      const submit = dialog.getByRole("button", { name: t("donation.have_donated"), exact: true });
      const amount = dialog.getByLabel(t("portal.how_much_are_you_donating"), { exact: false });
      const transaction = dialog.getByLabel(t("portal.transaction_id_last_6_digits"), { exact: false });
      await submit.click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await amount.fill("100000.01");
      await submit.click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await amount.fill("2735.50");
      await transaction.fill("1234");
      await submit.click();
      await expect(dialog.getByRole("alert")).toHaveText(t("donation.valid_transaction"));
      await transaction.fill("012345");
      const message = "With gratitude for your care. <b>Thank you</b>";
      await dialog.getByLabel(t("donation.message_label"), { exact: true }).fill(message);
      await noOverflow(page);
      if (width === 1440) await dialog.screenshot({ path: `test-results/screenshots/donation-form-${lang}.png` });
      let requests = 0;
      let release!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      await page.route("**/api/patient/donations", async route => {
        requests++;
        const body = route.request().postDataJSON();
        expect(body).toMatchObject({ amount: "2735.50", lastSixDigits: "012345", message, appointmentId: null });
        expect(route.request().headers()["idempotency-key"]).toMatch(/^[\w-]{16,64}$/);
        expect(route.request().headers().cookie ?? "").not.toContain("undefined");
        await wait;
        await route.fulfill({ json: { id: 825, ...body, patientCode: patient.patientCode, createdAt, status: "pending" } });
      });
      await submit.click();
      await expect(dialog.locator("button[type='submit']")).toBeDisabled();
      await expect(amount).toBeDisabled();
      await expect(dialog.getByRole("button", { name: t("booking.close"), exact: true })).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await dialog.locator("form").evaluate(form => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      await expect.poll(() => requests).toBe(1);
      release();
      await expect(dialog.getByRole("heading", { level: 2 })).toHaveText(t("portal.thank_you"));
      expect(requests).toBe(1);
      await expect(dialog.locator(".donation-status-badge")).toHaveText(t("donation.pending"));
      await expect(dialog.getByRole("status")).toHaveText(t("donation.pending_help"));
      await expect(dialog.getByText(t("donation.receipt"), { exact: true })).toHaveCount(0);
      await expect(dialog.locator(".donation-id-tag")).toHaveText(patient.patientCode);
      await expect(dialog.locator(".donation-amount-row dd")).toContainText("2,735.50");
      await expect(dialog.locator("dl")).toContainText("012345");
      await expect(dialog.locator("dl")).toContainText(new Intl.DateTimeFormat(lang === "te" ? "te-IN" : "en-IN", {
        day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata",
      }).format(new Date(createdAt)));
      await expect(dialog.locator(".donation-message p")).toHaveText(message);
      await expect(dialog.locator(".donation-message b")).toHaveCount(0);
      await noOverflow(page);
      await dialog.screenshot({ path: `test-results/screenshots/donation-pending-${lang}-${width}.png` });
      await dialog.locator(".donation-primary").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator("body")).not.toHaveAttribute("data-modal-scroll-locked");
    });
  }

  test(`verified API record alone enables receipt; QR and optional empty message: ${lang}`, async ({ page }) => {
    const { t, dialog } = await setup(page, lang, true);
    await dialog.getByRole("button", { name: t("portal.yes_i_want_to_donate"), exact: true }).click();
    await expect(dialog.getByRole("img", { name: "UPI QR" })).toBeVisible();
    await expect.poll(() => dialog.locator(".donation-qr img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await dialog.getByLabel(t("portal.how_much_are_you_donating"), { exact: false }).fill("987");
    await dialog.getByLabel(t("portal.transaction_id_last_6_digits"), { exact: false }).fill("987654");
    await page.route("**/api/patient/donations", route => route.fulfill({ json: {
      id: 826, ...route.request().postDataJSON(), patientCode: patient.patientCode, createdAt, status: "verified",
    } }));
    await dialog.getByRole("button", { name: t("donation.have_donated"), exact: true }).click();
    await expect(dialog.locator(".donation-status-badge")).toHaveText(t("donation.receipt"));
    await expect(dialog.getByRole("status")).toHaveText(t("donation.verified_help"));
    await expect(dialog.locator(".donation-message")).toHaveCount(0);
    await expect(dialog.locator(".donation-amount-row dd")).toContainText("987");
    await noOverflow(page);
    await dialog.screenshot({ path: `test-results/screenshots/donation-receipt-${lang}.png` });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test(`failure retry reuses the request key and missing status stays pending: ${lang}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    const { t, dialog } = await setup(page, lang, false, null);
    await dialog.getByRole("button", { name: t("portal.yes_i_want_to_donate"), exact: true }).click();
    await expect(dialog.getByText(t("donation.patient_id_unavailable"), { exact: true })).toBeVisible();
    await expect(dialog.locator(".donation-patient-code")).toHaveCount(0);
    await dialog.getByLabel(t("portal.how_much_are_you_donating"), { exact: false }).fill("50");
    await dialog.getByLabel(t("portal.transaction_id_last_6_digits"), { exact: false }).fill("456789");
    const keys: string[] = [];
    await page.route("**/api/patient/donations", route => {
      keys.push(route.request().headers()["idempotency-key"]);
      return route.fulfill(keys.length === 1 ? { status: 503, json: { error: "unavailable" } } : keys.length === 2 ? { json: { success: true } } : { json: {
        id: 827, ...route.request().postDataJSON(), patientCode: null, createdAt,
      } });
    });
    await dialog.getByRole("button", { name: t("donation.have_donated"), exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText(t("donation.submit_failed"));
    await expect(dialog.getByLabel(t("portal.how_much_are_you_donating"), { exact: false })).toHaveValue("50");
    await dialog.getByRole("button", { name: t("donation.have_donated"), exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText(t("donation.invalid_response"));
    await expect(dialog.locator(".donation-status-badge")).toHaveCount(0);
    await dialog.getByRole("button", { name: t("donation.have_donated"), exact: true }).click();
    await expect(dialog.locator(".donation-status-badge")).toHaveText(t("donation.pending"));
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    await expect(dialog.locator(".donation-id-tag")).toHaveText("—");
    await noOverflow(page);
  });

  test(`pending summary updates only from its own server-verified record: ${lang}`, async ({ page }) => {
    await page.clock.install();
    const { t, dialog } = await setup(page, lang);
    const saved = { id: 828, amount: "625", lastSixDigits: "001122", message: "Thank you", patientCode: patient.patientCode, createdAt, status: "pending" };
    await page.route("**/api/patient/donations", route => route.fulfill({ json: saved }));
    let refreshes = 0;
    await page.route("**/api/patient/donations/828", route => {
      refreshes++;
      return route.fulfill({ json: { ...saved, id: refreshes === 1 ? 999 : 828, status: "verified" } });
    });
    await dialog.getByRole("button", { name: t("portal.yes_i_want_to_donate"), exact: true }).click();
    await dialog.getByLabel(t("portal.how_much_are_you_donating"), { exact: false }).fill("625");
    await dialog.getByLabel(t("portal.transaction_id_last_6_digits"), { exact: false }).fill("001122");
    await dialog.getByRole("button", { name: t("donation.have_donated"), exact: true }).click();
    await expect(dialog.locator(".donation-status-badge")).toHaveText(t("donation.pending"));
    await page.clock.fastForward(10_100);
    await expect.poll(() => refreshes).toBe(1);
    await expect(dialog.locator(".donation-status-badge")).toHaveText(t("donation.pending"));
    await page.clock.fastForward(10_100);
    await expect(dialog.locator(".donation-status-badge")).toHaveText(t("donation.receipt"));
    await expect(dialog.locator(".donation-amount-row dd")).toContainText("625");
    await dialog.locator(".donation-primary").click();
    await expect(dialog).toHaveCount(0);
    const count = refreshes;
    await page.clock.fastForward(30_000);
    expect(refreshes).toBe(count);
  });
}
