import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, serialize } from "parse5";
import { readCatalog, readArticles } from "../artifacts/susruta-hospital/src/locales/catalog-node.js";

const workspace = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const root = path.join(workspace, "artifacts/susruta-hospital");
const publicDir = path.join(root, "public");
const en = readCatalog("en"), te = readCatalog("te");
const articleEn = readArticles("en"), articleTe = readArticles("te");
if (
  Object.keys(articleEn).sort().join("|") !==
  Object.keys(articleTe).sort().join("|")
)
  throw Error("Public article resource keys differ");
const messages = new Map([
  ...Object.entries(en).map(([key, text]) => [text, te[key]]),
  ...Object.entries(articleEn).map(([key, text]) => [text, articleTe[key]]),
]);
const missing = new Set();
// Legal/policy sections are intentionally maintained in English only and excluded from Telugu article validation.
const EXCLUDED_PUBLIC_SECTIONS = new Set([
  "Medical Disclaimer",
  "Privacy Policy",
  "Terms & Conditions",
]);
const checkOnly = process.argv.includes("--check");
const walk = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? walk(path.join(dir, entry.name))
        : [path.join(dir, entry.name)],
    );
const sources = ["treatments", "conditions"]
  .flatMap((dir) => walk(path.join(publicDir, dir)))
  .filter((file) => file.endsWith(".html"));
const redirectTag = '<script src="/article-language.js"></script>';
const fontStyle = `<style data-article-language>@font-face{font-family:'Noto Sans Telugu';src:url('/fonts/NotoSansTelugu.ttf') format('truetype');font-weight:100 900;font-display:swap}html[lang=te] :where(body,h1,h2,h3,h4,p,a,span,td,th,button,li){font-family:'Noto Sans Telugu',sans-serif!important;letter-spacing:normal!important;line-height:1.7;overflow-wrap:anywhere}html[lang=te] :where(h1,h2,h3){line-height:1.4}html[lang=te] .table-wrap{overflow-x:auto}</style>`;

function translation(text) {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!/[a-zA-Z]{2}/.test(normalized) || normalized.includes("@")) return text;
  if (EXCLUDED_PUBLIC_SECTIONS.has(normalized)) return text;
  const translated = messages.get(normalized);
  if (!translated?.trim()) {
    missing.add(normalized);
    return text;
  }
  return (
    text.slice(0, text.length - text.trimStart().length) +
    translated +
    text.slice(text.trimEnd().length)
  );
}

const outputs = [];
for (const source of sources) {
  const english = fs.readFileSync(source, "utf8");
  const document = parse(english);
  function visit(node, visible = false) {
    if (["script", "style"].includes(node.tagName)) return;
    if (node.tagName === "body" || node.tagName === "title") visible = true;
    if (node.tagName === "html")
      node.attrs.find((attr) => attr.name === "lang").value = "te";
    if (visible && node.nodeName === "#text")
      node.value = translation(node.value);
    for (const attr of node.attrs || [])
      if (["alt", "aria-label", "title"].includes(attr.name))
        attr.value = translation(attr.value);
    for (const child of node.childNodes || []) visit(child, visible);
  }
  visit(document);
  const relative = path.relative(publicDir, source);
  const target = path.resolve(publicDir, "te", relative);
  if (!target.startsWith(path.resolve(publicDir, "te") + path.sep))
    throw Error("Invalid output path");
  let telugu = serialize(document);
  if (!telugu.includes(redirectTag))
    telugu = telugu.replace("</head>", redirectTag + "</head>");
  telugu = telugu.replace("</head>", fontStyle + "</head>");
  outputs.push({
    source,
    target,
    english: english.includes(redirectTag)
      ? english
      : english.replace("</head>", redirectTag + "\n</head>"),
    telugu,
  });
}
if (missing.size)
  throw Error(
    "Untranslated public article content:\n" + [...missing].join("\n"),
  );
if (!checkOnly) {
  for (const output of outputs) {
    fs.mkdirSync(path.dirname(output.target), { recursive: true });
    if (
      !fs.existsSync(output.target) ||
      fs.readFileSync(output.target, "utf8") !== output.telugu
    )
      fs.writeFileSync(output.target, output.telugu);
    if (fs.readFileSync(output.source, "utf8") !== output.english)
      fs.writeFileSync(output.source, output.english);
  }
}
console.log(
  `${sources.length} public information pages: English/Telugu coverage verified${checkOnly ? "" : " and Telugu copies generated"}.`,
);
