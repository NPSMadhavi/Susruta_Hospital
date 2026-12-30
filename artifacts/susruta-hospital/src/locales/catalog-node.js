import { readFileSync } from "node:fs";
import { assembleCatalog, flattenMessages } from "./catalog-utils.js";

const read = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));

/** Build/test-only reader; never import this module into a browser component. */
export function readCatalog(language) {
  if (language !== "en" && language !== "te") throw new Error("Unsupported language");
  const manifest = read("./manifest.json");
  const modules = Object.fromEntries(manifest.modules.map(name => [name, read(`./${language}/${name}.json`)]));
  return assembleCatalog(modules, manifest);
}

export function readArticles(language) {
  if (language !== "en" && language !== "te") throw new Error("Unsupported language");
  return flattenMessages(read(`./${language}/Articles.json`));
}
