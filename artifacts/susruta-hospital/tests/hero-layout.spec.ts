import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const translations = {
  en: JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8")),
  te: JSON.parse(readFileSync(new URL("../src/locales/te.json", import.meta.url), "utf8")),
};

async function openHero(page: Page, language: "en" | "te") {
  await page.addInitScript(lang => localStorage.setItem("susruta_language", lang), language);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.includes("visitor")) return route.fulfill({ json: { totalUniqueVisitors: 10, todayVisitors: 1 } });
    if (url.pathname.includes("/settings")) return route.fulfill({ json: {} });
    if (url.pathname === "/api/patient/me") return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
  await expect(page.locator("#home h1")).toHaveCSS("opacity", "1");
  await page.evaluate(() => document.fonts.ready);
}

for (const language of ["en", "te"] as const) {
  for (const width of [320, 390, 480, 640, 768, 1024, 1440]) {
    test(`hero headings clear the description without carousel layout shifts: ${language}, ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await openHero(page, language);
      const titles = [0, 1, 2, 3].map(index => translations[language][`hero.slide_${index}`]);
      const metrics = await page.locator("#home h1").evaluate((heading, text) => {
        const slot = heading.parentElement!;
        const description = slot.nextElementSibling!;
        const original = heading.textContent;
        heading.style.transform = "none";
        const results = text.map(title => {
          heading.textContent = title;
          const box = heading.getBoundingClientRect();
          return {
            bottom: box.bottom, height: box.height, fontSize: getComputedStyle(heading).fontSize,
            slotHeight: slot.getBoundingClientRect().height,
            descriptionTop: description.getBoundingClientRect().top,
            buttonTop: description.nextElementSibling!.getBoundingClientRect().top,
          };
        });
        heading.textContent = original;
        return results;
      }, titles);
      for (const item of metrics) {
        expect(item.bottom + 12).toBeLessThanOrEqual(item.descriptionTop);
        expect(item.fontSize).toBe(language === "en"
          ? width >= 1024 ? "64px" : width >= 768 ? "54px" : "36px"
          : width >= 1024 ? "54px" : width >= 768 ? "44px" : width >= 480 ? "36px" : "32px");
      }
      expect(new Set(metrics.map(item => item.slotHeight)).size).toBe(1);
      expect(new Set(metrics.map(item => item.descriptionTop)).size).toBe(1);
      expect(new Set(metrics.map(item => item.buttonTop)).size).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (width === 390) await page.locator("#home").screenshot({ path: `test-results/screenshots/hero-overlap-fixed-${language}.png` });
    });
  }
}

test("English carousel keeps the description below its clipped heading slot during transitions", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHero(page, "en");
  await expect(page.locator(".patient-hero-heading-slot")).toHaveCSS("overflow", "hidden");
  const seen = new Set<string>();
  for (let index = 0; index < 4; index++) {
    const heading = page.locator("#home h1");
    await expect(heading).toHaveCSS("opacity", "1");
    const current = (await heading.textContent())!;
    seen.add(current);
    const separation = await page.locator(".patient-hero-heading-slot").evaluate(slot =>
      slot.nextElementSibling!.getBoundingClientRect().top - slot.getBoundingClientRect().bottom,
    );
    expect(separation).toBeGreaterThanOrEqual(0);
    if (index < 3) await expect(heading).not.toHaveText(current, { timeout: 6500 });
  }
  expect(seen.size).toBe(4);
});
