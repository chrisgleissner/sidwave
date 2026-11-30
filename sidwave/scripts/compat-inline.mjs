// Finds the SIDWave documents that test files write out in full (inline documents), for the compatibility harness.
//
// A document is found when a test file contains
//   - a string or template literal without substitutions whose text is a YAML or JSON document with a `sidwave` key, or
//   - an object literal with a `sidwave` property that evaluates without any outside reference.
// Documents that a test builds from parts (a template with ${...}, spread objects, helper functions) are not found by
// this scan. The initial freeze also recorded the documents that the 1.3 to 1.5 and further language tests hand to
// parseSidwave at run time (see the pull request that introduced the harness), so those variants are in the corpus too.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { PACKAGE_ROOT, declaredVersion } from "./compat-core.mjs";

/** The documents of one source text, as strings (YAML or JSON text) or objects. */
export function inlineDocuments(source, fileName = "test.mjs") {
  const documents = [];
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (/sidwave["']?\s*:/.test(node.text) && declaredVersion(node.text)) documents.push(node.text);
    } else if (ts.isObjectLiteralExpression(node) && node.properties.some((property) => property.name && /^["']?sidwave["']?$/.test(property.name.getText(sourceFile)))) {
      try {
        const value = vm.runInNewContext(`(${node.getText(sourceFile)})`, Object.create(null), { timeout: 1000 });
        // JSON round trip: the value comes from another realm and has no undefined or function members.
        if (value && typeof value === "object" && value.sidwave !== undefined) documents.push(JSON.parse(JSON.stringify(value)));
      } catch {
        // The object refers to something outside itself.
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return documents;
}

/** The *.mjs files of test/ that are scanned: everything except the harness itself and the fixtures. */
export function scannedTestFiles(root = PACKAGE_ROOT) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["fixtures", "projects", "compat"].includes(entry.name) || dir !== path.join(root, "test")) walk(full);
      } else if (entry.name.endsWith(".mjs")) files.push(full);
    }
  };
  walk(path.join(root, "test"));
  return files.sort();
}

/** Every inline document of every scanned test file. */
export function allInlineDocuments(root = PACKAGE_ROOT) {
  return scannedTestFiles(root).flatMap((file) => inlineDocuments(fs.readFileSync(file, "utf8"), file));
}
