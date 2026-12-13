import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isBuiltin } from "node:module";
import ts from "typescript";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Runtime imports from client modules can enter the browser bundle.
 * The service-area geometry is about 1.2 MB of source and is decoded when
 * lib/location.ts loads, so one convenience import from a component once put roughly
 * 1 MB of gzipped JavaScript and a full geometry decode on the forecast page.
 * Type-only imports are erased and are not followed.
 */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const SERVER_ONLY_FILES = new Set(["lib/locationServiceAreaData.ts", "lib/performance/stationCatalog.ts"]);
const dependencies = new Map<string, string[]>();

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(relative, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(relative);
  }
  return found;
}

const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

function resolveLocal(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = specifier.slice(2);
  else if (specifier.startsWith(".")) base = path.join(path.dirname(from), specifier);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    const absolute = path.join(ROOT, candidate);
    if (existsSync(absolute) && statSync(absolute).isFile()) return candidate;
  }
  return null;
}

/** Specifiers a module loads at runtime: static, side-effect, re-export and dynamic imports. */
function runtimeSpecifiers(source: string, file = "source.ts"): string[] {
  const found: string[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const target = node.moduleSpecifier;
      if (!target || !ts.isStringLiteral(target)) return;
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      if (clause?.isTypeOnly) return;
      const names = ts.isExportDeclaration(node) ? node.exportClause
        : node.importClause?.name ? undefined : node.importClause?.namedBindings;
      if (names && (ts.isNamedImports(names) || ts.isNamedExports(names))
          && names.elements.length && names.elements.every((member) => member.isTypeOnly)) return;
      found.push(target.text);
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const target = node.arguments[0];
      if (target && ts.isStringLiteralLike(target)) found.push(target.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

/** Each server-only module a client module reaches, with the import chain that reaches it. */
function serverOnlyReach(entry: string): string[] {
  const parent = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  const problems: string[] = [];
  const chain = (file: string): string => {
    const steps: string[] = [];
    for (let at: string | null | undefined = file; at; at = parent.get(at)) steps.unshift(at);
    return steps.join(" → ");
  };
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (SERVER_ONLY_FILES.has(file)) problems.push(chain(file));
    const imports = dependencies.get(file) ?? runtimeSpecifiers(read(file), file);
    dependencies.set(file, imports);
    for (const specifier of imports) {
      if (isBuiltin(specifier) || specifier === "postgres") {
        problems.push(`${chain(file)} → ${specifier}`);
        continue;
      }
      const next = resolveLocal(file, specifier);
      if (next && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return problems;
}

const clientModules = ["app", "components", "lib"]
  .flatMap((dir) => sources(dir))
  .filter((file) => {
    const source = read(file);
    if (!source.includes("use client")) return false;
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    for (const statement of tree.statements) {
      if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
      if (statement.expression.text === "use client") return true;
    }
    return false;
  });

test("client modules exist to check", () => {
  assert.ok(clientModules.includes(path.join("components", "rain", "ForecastView.tsx")));
});

test("no client module reaches the service-area geometry, the station catalog or server-only packages", () => {
  const problems = clientModules.flatMap(serverOnlyReach);
  assert.deepEqual(problems, [], `server-only code would ship to the browser:\n${problems.join("\n")}`);
});

test("the import scan skips type-only imports and follows mixed ones", () => {
  assert.deepEqual(runtimeSpecifiers('import type { A } from "./a";'), []);
  assert.deepEqual(runtimeSpecifiers('import { type A, type B } from "./a";'), []);
  assert.deepEqual(runtimeSpecifiers('import { type A, b } from "./a";'), ["./a"]);
  assert.deepEqual(runtimeSpecifiers('import C, { type A } from "./a";'), ["./a"]);
  assert.deepEqual(runtimeSpecifiers('export { b } from "./b";\nexport type { T } from "./t";'), ["./b"]);
  assert.deepEqual(runtimeSpecifiers('import "./side";\nconst m = import("./lazy");'), ["./side", "./lazy"]);
  assert.deepEqual(runtimeSpecifiers('/* import("./ignored") */ import { a } from "./a"; import("./b")'), ["./a", "./b"]);
  // A type alias ends at its semicolon; the scan must not run on into the next import.
  assert.deepEqual(runtimeSpecifiers('export type X = Y;\nimport { a } from "./a";'), ["./a"]);
});
