import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const resources = {
  en: JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8")),
  te: JSON.parse(readFileSync(new URL("../src/locales/te.json", import.meta.url), "utf8")),
};

async function openNote(page: Page, language: "en" | "te") {
  await page.addInitScript(lang => localStorage.setItem("susruta_language", lang), language);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.includes("visitor")) return route.fulfill({ json: { totalUniqueVisitors: 10, todayVisitors: 1 } });
    if (url.pathname.includes("/settings")) return route.fulfill({ json: {} });
    if (url.pathname === "/api/patient/me") return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    if (url.pathname.endsWith("/sse")) return route.fulfill({ contentType: "text/event-stream", body: "" });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const section = page.locator(".doctor-note-section");
  await expect(section.getByRole("heading", { level: 2 })).toHaveText(resources[language]["doctor_note.heading"]);
  const bands = section.locator(".doctor-note-band");
  await expect(bands).toHaveCount(4);
  for (let index = 0; index < 4; index++) {
    await bands.nth(index).scrollIntoViewIfNeeded();
    await expect(bands.nth(index)).toHaveCSS("opacity", "1");
  }
  await section.locator(".doctor-note-profile").scrollIntoViewIfNeeded();
  await expect(section.locator(".doctor-note-profile")).toHaveCSS("opacity", "1");
  return { section, bands };
}

for (const lang of ["en", "te"] as const) {
  for (const width of [320, 390, 768, 1440, 1902]) {
    test(`video doctor-note bands retain content and responsive hover: ${lang}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const { section, bands } = await openNote(page, lang);
      await expect(section).toContainText("B.A.M.S. (Gold Medalist) · M.D. · Ph.D.");
      for (let index = 0; index < 4; index++) {
        const band = bands.nth(index);
        await expect(band.getByRole("heading", { level: 3 })).toHaveText(`“${resources[lang][`doctor_note.question_${index}`]}”`);
        await expect(band.locator(".doctor-note-answer-text")).toHaveText(`“${resources[lang][`doctor_note.answer_${index}`]}”`);
        await expect(band).toHaveCSS("background-image", /linear-gradient/);
        await band.scrollIntoViewIfNeeded();
        await page.mouse.move(width / 2, 10);
        const parentWidth = await section.evaluate(el => el.clientWidth);
        const restWidth = width >= 1024 ? parentWidth * .764 : width >= 768 ? parentWidth * .94 : parentWidth - 16;
        await expect.poll(async () => Math.abs((await band.boundingBox())!.width - restWidth)).toBeLessThan(1);
        const before = (await band.boundingBox())!;
        await band.hover();
        const expectedWidth = width >= 1024 ? parentWidth * .792 : restWidth;
        await expect.poll(async () => Math.abs((await band.boundingBox())!.width - expectedWidth)).toBeLessThan(1);
        const hovered = (await band.boundingBox())!;
        expect(Math.abs(hovered.height - before.height)).toBeLessThanOrEqual(1);
        if (index % 2 === 0) expect(Math.abs(hovered.x - before.x)).toBeLessThanOrEqual(1);
        else expect(Math.abs(hovered.x + hovered.width - before.x - before.width)).toBeLessThanOrEqual(1);
        expect(await band.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await page.mouse.move(width / 2, 10);
        await expect.poll(async () => Math.abs((await band.boundingBox())!.width - restWidth)).toBeLessThan(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if ([390, 1902].includes(width)) {
        await section.screenshot({ path: `test-results/screenshots/doctor-note-video-${lang}-${width}.png`,
          animations: "disabled", style: "header { visibility: hidden; }" });
      }
      if (width === 1902) {
        await bands.first().hover();
        await expect.poll(async () => (await bands.first().boundingBox())!.width).toBeGreaterThan(1480);
        await section.screenshot({ path: `test-results/screenshots/doctor-note-hover-${lang}.png`,
          animations: "disabled", style: "header { visibility: hidden; }" });
      }
    });
  }
}

test("doctor-note keyboard focus and reduced-motion preference preserve access", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { section, bands } = await openNote(page, "en");
  await expect(bands.first()).toHaveCSS("transition-duration", "0s");
  await page.keyboard.press("Tab");
  await bands.first().focus();
  await expect(bands.first()).toBeFocused();
  await expect(bands.first()).toHaveCSS("outline-style", "solid");
  const width = await section.evaluate(el => el.clientWidth);
  await expect.poll(async () => Math.abs((await bands.first().boundingBox())!.width - width * .792)).toBeLessThan(1);
});
