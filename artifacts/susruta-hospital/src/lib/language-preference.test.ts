import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  LANGUAGE_KEY,
  readLanguage,
  saveLanguage,
  isPatientRoute,
  interpolate,
} from "./language-preference";
import { t } from "./i18n";
import en from "../locales/en.json";
import te from "../locales/te.json";
import sourceKeys from "../locales/source-keys.json";
import articleEn from "../locales/articles/en.json";
import articleTe from "../locales/articles/te.json";

test("first visit, unsupported preference and unavailable storage default to English", () => {
  for (const value of [null, "", "fr", "TE"])
    assert.equal(readLanguage({ getItem: () => value }), "en");
  assert.equal(
    readLanguage({
      getItem: () => {
        throw new Error("blocked");
      },
    }),
    "en",
  );
  assert.equal(readLanguage({ getItem: () => "te" }), "te");
});

test("only the dedicated language preference is written; blocked storage is tolerated", () => {
  const data = new Map<string, string>();
  saveLanguage("te", {
    setItem: (key, value) => {
      data.set(key, value);
    },
  });
  assert.deepEqual([...data.entries()], [[LANGUAGE_KEY, "te"]]);
  assert.equal(readLanguage({ getItem: (key) => data.get(key) ?? null }), "te");
  saveLanguage("en", {
    setItem: (key, value) => {
      data.set(key, value);
    },
  });
  assert.equal(data.get(LANGUAGE_KEY), "en");
  assert.doesNotThrow(() =>
    saveLanguage("te", {
      setItem: () => {
        throw new Error("blocked");
      },
    }),
  );
});

test("staff portals and queue display are isolated; patient deep links are included", () => {
  for (const route of [
    "/admin",
    "/admin/login",
    "/inhouseadmin/dashboard",
    "/doctor/appointments",
    "/queue-display",
    "/pharmacy",
  ])
    assert.equal(isPatientRoute(route), false, route);
  for (const route of [
    "/",
    "/login",
    "/portal",
    "/portal/dashboard",
    "/portal/offline-upload/test",
    "/upload-documents/test",
    "/guest-call/1",
    "/terms",
  ])
    assert.equal(isPatientRoute(route), true, route);
  assert.equal(
    isPatientRoute("/hospital/doctor/appointments", "/hospital/"),
    false,
  );
  assert.equal(
    isPatientRoute("/hospital/portal/dashboard", "/hospital/"),
    true,
  );
});

test("interpolation preserves names, markup, IDs, dates and zero without interpreting them", () => {
  assert.equal(
    interpolate("{{name}}: {{count}} — {{id}} / {{date}}", {
      name: "<b>అనిత</b>",
      count: 0,
      id: "PAT-123",
      date: "2026-12-24",
    }),
    "<b>అనిత</b>: 0 — PAT-123 / 2026-12-24",
  );
});

test("translation resources have key and placeholder parity, nonempty Telugu and no raw-key fallback", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(te).sort());
  for (const [key, english] of Object.entries(en)) {
    const telugu = (te as Record<string, string>)[key];
    // The legacy fragment is unused: RecaptchaLegalNotice intentionally renders
    // the complete English disclosure in both languages.
    if (["public.recaptcha_notice", "public.terms_of_service", "public.apply"].includes(key)) assert.equal(telugu, "");
    else assert.ok(english === "" ? telugu === "" : telugu?.trim(), key);
    assert.deepEqual(
      [...english.matchAll(/\{\{\w+\}\}/g)].map((m) => m[0]).sort(),
      [...telugu.matchAll(/\{\{\w+\}\}/g)].map((m) => m[0]).sort(),
      key,
    );
  }
  assert.equal(t("does.not.exist", "te"), "");
  assert.equal(t("nav.home", "te"), "హోమ్");
  for (const key of Object.values(sourceKeys)) assert.ok(key in en, key);
});

test("a missing Telugu resource falls back to the complete English message", () => {
  const resources = te as Record<string, string>;
  const original = resources["nav.home"];
  try {
    delete resources["nav.home"];
    assert.equal(t("nav.home", "te"), "Home");
  } finally {
    resources["nav.home"] = original;
  }
});

test("standalone public information resources have complete parity and share the dedicated preference key", () => {
  assert.deepEqual(
    Object.keys(articleEn).sort(),
    Object.keys(articleTe).sort(),
  );
  for (const key of Object.keys(articleEn))
    assert.ok((articleTe as Record<string, string>)[key]?.trim(), key);
  const adapter = readFileSync(
    new URL("../../public/article-language.js", import.meta.url),
    "utf8",
  );
  assert.ok(adapter.includes(LANGUAGE_KEY));
  assert.ok(
    !adapter.includes("setItem("),
    "Standalone pages cannot change the preference",
  );
});

test("all literal translation references resolve and only the public navbar mounts a switcher", () => {
  const src = fileURLToPath(new URL("..", import.meta.url));
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(path.join(dir, entry.name))
        : [path.join(dir, entry.name)],
    );
  const mounts: string[] = [];
  for (const file of walk(src).filter(
    (file) => /\.tsx?$/.test(file) && !file.endsWith(".test.ts"),
  )) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\b(?:pt|tr)\(['"]([^'"]+)['"]/g))
      assert.ok(match[1] in en, `${file}: ${match[1]}`);
    if (text.includes("<LanguageSwitcher")) mounts.push(path.basename(file));
  }
  assert.deepEqual(mounts, ["PublicLayout.tsx"]);
});
