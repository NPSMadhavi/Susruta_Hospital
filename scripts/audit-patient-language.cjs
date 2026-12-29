const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "../artifacts/susruta-hospital/src");
const walk = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
    );
const accepted =
  /^(English|IST|UPI QR|PDF|Esc|&nbsp;|RSV Infotech Pte\. Ltd\.|e\.g\. \d+|\d.*|.*@.*)$/;
const findings = [];
for (const file of walk(root).filter(
  (file) =>
    file.endsWith(".tsx") && /patient-i18n/.test(fs.readFileSync(file, "utf8")),
)) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  function visit(node) {
    let text;
    if (
      ts.isCallExpression(node) &&
      ["alert", "window.alert", "confirm", "window.confirm"].includes(
        node.expression.getText(source),
      )
    ) {
      function checkAlert(part) {
        if (
          ts.isCallExpression(part) &&
          ["pt", "patientText", "patientError"].includes(
            part.expression.getText(source),
          )
        )
          return;
        if (
          ts.isStringLiteral(part) &&
          /[a-zA-Z]{3}/.test(part.text) &&
          !accepted.test(part.text)
        ) {
          findings.push({
            file: path.relative(root, file).replaceAll("\\", "/"),
            line:
              source.getLineAndCharacterOfPosition(part.getStart(source)).line +
              1,
            text: "Untranslated browser alert: " + part.text,
          });
        }
        ts.forEachChild(part, checkAlert);
      }
      for (const argument of node.arguments) checkAlert(argument);
    }
    if (ts.isStringLiteral(node) && /\{\{\w+\}\}/.test(node.text)) {
      if (
        !ts.isCallExpression(node.parent) ||
        !["pt", "patientText"].includes(
          node.parent.expression.getText(source),
        ) ||
        node.parent.arguments.length < 2
      ) {
        const line =
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        findings.push({
          file: path.relative(root, file).replaceAll("\\", "/"),
          line,
          text: "Uninterpolated template: " + node.text,
        });
      }
    }
    if (ts.isJsxText(node)) {
      const parent = node.parent;
      if (
        ts.isJsxElement(parent) &&
        ["style", "script"].includes(
          parent.openingElement.tagName.getText(source),
        )
      )
        return;
      text = node.text;
    }
    if (
      ts.isJsxAttribute(node) &&
      ["title", "placeholder", "alt", "aria-label"].includes(
        node.name.getText(source),
      ) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    )
      text = node.initializer.text;
    if (text) {
      text = text.replace(/\s+/g, " ").trim();
      if (/[a-zA-Z]{3}/.test(text) && !accepted.test(text)) {
        const line =
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        findings.push({
          file: path.relative(root, file).replaceAll("\\", "/"),
          line,
          text,
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
console.log(
  JSON.stringify(
    {
      scope:
        "Routed public and patient React components; static source literals only",
      remaining: findings,
    },
    null,
    2,
  ),
);
process.exitCode = findings.length ? 1 : 0;
