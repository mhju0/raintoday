import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Whatever a "use client" module imports at runtime ships to every visitor's browser.
 * The service-area geometry is about 1.2 MB of source and is decoded when
 * lib/location.ts loads, so one convenience import from a component once put roughly
 * 1 MB of gzipped JavaScript and a full geometry decode on the forecast page.
 * Type-only imports are erased and are not followed.
 */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const SERVER_ONLY_FILES = new Set(["lib/locationServiceAreaData.ts", "lib/performance/stationCatalog.ts"]);
const SERVER_ONLY_PACKAGES = /^(node:|postgres$)/;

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
function runtimeSpecifiers(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/^\s*(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/gm)) {
    if (match[1]) continue;
    const clause = match[2];
    const named = clause.match(/\{([\s\S]*)\}/);
    const hasDefault = /^[\w$]+\s*(,|$)/.test(clause.trim()) || clause.trim().startsWith("*");
    const names = named ? named[1].split(",").map((name) => name.trim()).filter(Boolean) : [];
    if (named && !hasDefault && names.length > 0 && names.every((name) => name.startsWith("type "))) continue;
    found.push(match[3]);
  }
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) found.push(match[1]);
  for (const match of source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) found.push(match[1]);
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
    for (const specifier of runtimeSpecifiers(read(file))) {
      if (SERVER_ONLY_PACKAGES.test(specifier)) {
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
  .filter((file) => /^["']use client["']/.test(read(file).trimStart()));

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
  // A type alias ends at its semicolon; the scan must not run on into the next import.
  assert.deepEqual(runtimeSpecifiers('export type X = Y;\nimport { a } from "./a";'), ["./a"]);
});
