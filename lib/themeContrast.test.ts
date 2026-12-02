import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Both themes' text tokens must reach WCAG AA (4.5:1) on every surface they are
// printed on. The tokens are read from the stylesheet itself, so a palette edit
// that breaks a pair fails here rather than in a screenshot.
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

function tokens(block: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(block.matchAll(/--(local-[a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi), (match) => [match[1], match[2].toLowerCase()]),
  );
}

const darkStart = css.indexOf(":root,\n.local-forecast-page,\n.btd-page {");
const dark = tokens(css.slice(darkStart, css.indexOf("\n}\n", darkStart)));
const lightStart = css.indexOf("@media (prefers-color-scheme: light) {");
const light = tokens(css.slice(lightStart, css.indexOf("\n  }\n}\n", lightStart)));

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const TEXT = ["local-ink", "local-ink-2", "local-muted", "local-accent", "local-amber", "local-mm-ink"];
const SURFACES = ["local-bg", "local-panel", "local-panel-2", "local-raised"];

for (const [name, theme] of [["dark", dark], ["light", light]] as const) {
  test(`${name} theme text tokens reach 4.5:1 on every surface`, () => {
    for (const text of TEXT) {
      for (const surface of SURFACES) {
        assert.ok(theme[text] && theme[surface], `${name}: --${text} and --${surface} are defined as hex`);
        const ratio = contrast(theme[text], theme[surface]);
        assert.ok(ratio >= 4.5, `${name}: --${text} on --${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
  });

  test(`${name} theme rules and the waterline edge stay visible (3:1 for non-text)`, () => {
    for (const surface of ["local-bg", "local-panel"]) {
      for (const mark of ["local-mm", "local-focus", "local-accent-deep"]) {
        const ratio = contrast(theme[mark], theme[surface]);
        assert.ok(ratio >= 3, `${name}: --${mark} on --${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
  });
}

test("the light theme is pale and cool with dark teal ink", () => {
  assert.ok(luminance(light["local-bg"]) > 0.85, "a pale ground");
  const ink = light["local-ink"];
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(ink.slice(index, index + 2), 16));
  assert.ok(g > r && b > r && luminance(ink) < 0.05, "dark teal ink");
});
