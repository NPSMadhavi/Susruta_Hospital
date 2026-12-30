import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { en, te } from "../locales";
import manifest from "../locales/manifest.json";
import { assembleCatalog, flattenMessages } from "../locales/catalog-utils.js";
import { readArticles, readCatalog } from "../locales/catalog-node.js";

test("all module files are registered and paired with the same IDs in both languages", () => {
  const root = fileURLToPath(new URL("../locales/", import.meta.url));
  function files(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory() ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
  }
  for (const language of ["en", "te"]) {
    const directory = path.join(root, language);
    const actual = files(directory).map(file => path.relative(directory, file).replaceAll("\\", "/"))
      .filter(file => file.endsWith(".json") && file !== "Articles.json").sort();
    assert.deepEqual(actual, manifest.modules.map(name => `${name}.json`).sort());
  }
  for (const module of manifest.modules) {
    const ids = (language: string) => Object.keys(flattenMessages(JSON.parse(readFileSync(path.join(root, language, `${module}.json`), "utf8")))).sort();
    assert.deepEqual(ids("en"), ids("te"), module);
  }
  const home = flattenMessages(JSON.parse(readFileSync(path.join(root, "en/Home.json"), "utf8")));
  for (const key of Object.keys(en).filter(key => /^(hero|doctor_note|nav|stat|about|ach|svc|appt|test|contact|footer)\./.test(key))) {
    assert.ok(Object.hasOwn(home, key), `Landing-specific ID must stay in Home.json: ${key}`);
  }
});

test("browser and build readers produce identical ordered translation catalogs", () => {
  assert.deepEqual(Object.entries(en), Object.entries(readCatalog("en")));
  assert.deepEqual(Object.entries(te), Object.entries(readCatalog("te")));
  assert.deepEqual(Object.keys(en), manifest.keyOrder);
  assert.deepEqual(Object.keys(te), manifest.keyOrder);
  assert.deepEqual(Object.keys(readArticles("en")), Object.keys(readArticles("te")));
});

test("editor sections leave original IDs, placeholders, blanks and whitespace intact", () => {
  assert.deepEqual(flattenMessages({ hero: { "hero.slide_0": " {{v0}} " }, retained: { loading: "Loading...", "public.awards_10_institution": "" } }), {
    "hero.slide_0": " {{v0}} ", loading: "Loading...", "public.awards_10_institution": "",
  });
  assert.throws(() => flattenMessages({ a: { "public.example": "One" }, b: { "public.example": "Two" } }), /Duplicate translation/);
  assert.throws(() => flattenMessages({ invalid: ["Not a message map"] }), /JSON objects/);
  assert.throws(() => flattenMessages({ invalid: null }), /JSON objects/);
});

test("catalog assembly rejects missing, duplicate and unregistered messages or modules", () => {
  const order = { modules: ["Home", "Common"], keyOrder: ["common.b", "home.a"] };
  const modules = { Home: { section: { "home.a": "A" } }, Common: { section: { "common.b": "B" } } };
  assert.deepEqual(Object.keys(assembleCatalog(modules, order)), ["common.b", "home.a"]);
  assert.throws(() => assembleCatalog({ ...modules, Extra: {} }, order), /module list/);
  assert.throws(() => assembleCatalog({ Home: modules.Home, Other: modules.Common }, order), /Missing translation module/);
  assert.throws(() => assembleCatalog({ Home: modules.Home, Common: modules.Home }, order), /Duplicate translation ID/);
  assert.throws(() => assembleCatalog(modules, { ...order, keyOrder: ["missing.id", "home.a"] }), /Missing translation ID/);
  assert.throws(() => assembleCatalog(modules, { ...order, keyOrder: ["home.a"] }), /Add new translation IDs/);
  assert.throws(() => assembleCatalog(modules, { ...order, keyOrder: ["home.a", "home.a"] }), /Duplicate manifest/);
});
