import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * A dead-CSS sweep cannot see classes assembled at runtime, and deleting such a
 * rule silently unstyles a state. This guard knows both sides: every class the
 * stylesheet styles must be named somewhere in the source (as a literal, or
 * through the registry below), and every registry entry must still be there.
 */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Classes no literal string in a component produces, with the code that does. */
const RUNTIME_CLASSES: { source: string; marker: string; produces: string[] }[] = [
  // The engine adds `on` once the first WebGL frame is drawn, so the fallback gradient shows until then.
  { source: "components/rain/waterEngine.ts", marker: 'classList.add("on")', produces: ["on"] },
];

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(relative, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(relative);
  }
  return found;
}

const read = (relative: string): string => readFileSync(path.join(ROOT, relative), "utf8");

test("every class the stylesheet styles is produced by the source", () => {
  const css = read("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const styled = new Set([...css.matchAll(/\.([a-z][a-z0-9-]*)/gi)].map((match) => match[1]));
  const used = new Set<string>();
  for (const file of [...sources("app"), ...sources("components")]) {
    // Every word in the file: a superset of its class names, immune to quote pairing.
    for (const match of read(file).matchAll(/[a-z][a-z0-9-]*/gi)) used.add(match[0]);
  }
  for (const entry of RUNTIME_CLASSES) for (const name of entry.produces) used.add(name);
  // Numeric fragments such as the `0` in `.8rem` are not classes.
  const orphans = [...styled].filter((name) => !used.has(name) && !/^\d/.test(name) && !/^(woff2?|svg|png)$/.test(name)).sort();
  assert.deepEqual(orphans, [], `styled but never produced: ${orphans.join(", ")}`);
});

test("each registered runtime producer is still in the source that vouches for it", () => {
  for (const entry of RUNTIME_CLASSES) {
    assert.ok(read(entry.source).includes(entry.marker), `${entry.source} no longer contains ${entry.marker}`);
  }
});
