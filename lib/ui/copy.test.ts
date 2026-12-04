import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(relative, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(relative);
  }
  return found;
}

/** Every string a visitor can read: literals, template pieces and JSX text. */
function visibleText(file: string): Array<{ text: string; line: number }> {
  const source = ts.createSourceFile(file, readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Array<{ text: string; line: number }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) || ts.isJsxText(node)) {
      found.push({ text: node.text, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const PAGE_FILES = [
  ...sources("components/rain"),
  ...sources("app").filter((file) => !file.includes("/api/")),
  "lib/ui/answer.ts",
  "lib/siteMetadata.ts",
];

test("rendered copy and metadata use the approved punctuation: no em dash in any sentence", () => {
  const violations = PAGE_FILES.flatMap((file) =>
    visibleText(file)
      // The dash is the printed placeholder for a missing value, and only that.
      .filter(({ text }) => text.includes("—") && text.trim() !== "—" && !/^— 는 /.test(text.trim()))
      .map(({ line }) => `${file}:${line}`),
  );
  assert.deepEqual(violations, []);
});

test("the front pages carry no jargon and make no accuracy claim beyond the gated badge", () => {
  const banned = [/blend/i, /provider/i, /brier/i, /cohort/i, /가장 정확/, /\bAI\b/];
  const front = ["components/rain/HomeView.tsx", "components/rain/ForecastView.tsx", "components/rain/StateScreens.tsx", "app/page.tsx"];
  const violations = front.flatMap((file) =>
    visibleText(file)
      // Class names and ids are not copy.
      .filter(({ text }) => /[가-힣]/.test(text) || /\s/.test(text))
      .flatMap(({ text, line }) => banned.filter((pattern) => pattern.test(text)).map((pattern) => `${file}:${line} ${pattern}`)),
  );
  assert.deepEqual(violations, []);
});

test("the leader badge is the only place the front page says a service did best", () => {
  const forecast = visibleText("components/rain/ForecastView.tsx").map(({ text }) => text).join("\n");
  assert.equal((forecast.match(/잘 맞힌 곳/g) ?? []).length, 1);
  assert.match(readFileSync(path.join(ROOT, "components/rain/ForecastView.tsx"), "utf8"), /leader && \(/);
});

test("copy is Korean 해요체: no formal endings in rendered sentences", () => {
  const formal = /(합니다|됩니다|입니다|하십시오|습니다)[.\s]?$/;
  const violations = PAGE_FILES.flatMap((file) =>
    visibleText(file)
      .filter(({ text }) => /[가-힣]/.test(text) && formal.test(text.trim()))
      .map(({ text, line }) => `${file}:${line} ${text.slice(0, 40)}`),
  );
  assert.deepEqual(violations, []);
});
