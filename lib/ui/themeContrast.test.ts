import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WATER_WORST_CASE } from "../../components/rain/waterEngine.ts";

// Both themes' text tokens must reach WCAG AA (4.5:1) on every surface they are
// printed on, and the water the big answer sits on must too. The tokens are read
// from the stylesheet itself, so a palette edit that breaks a pair fails here
// rather than in a screenshot.
const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");

function tokens(block: string): Record<string, string> {
  return Object.fromEntries(Array.from(block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi), (match) => [match[1], match[2].toLowerCase()]));
}

const lightStart = css.indexOf(":root{");
const light = tokens(css.slice(lightStart, css.indexOf("}", lightStart)));
const darkStart = css.indexOf("@media (prefers-color-scheme:dark){");
const dark = tokens(css.slice(darkStart, css.indexOf("}", css.indexOf(":root{", darkStart))));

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

const TEXT = ["ink", "ink2"];
const SURFACES = ["bg", "card", "accent-soft"];

for (const [name, theme] of [["light", light], ["dark", dark]] as const) {
  test(`${name}: text tokens reach 4.5:1 on every surface`, () => {
    for (const text of TEXT) {
      for (const surface of SURFACES) {
        assert.ok(theme[text] && theme[surface], `${name}: --${text} and --${surface} are hex`);
        const ratio = contrast(theme[text], theme[surface]);
        assert.ok(ratio >= 4.5, `${name}: --${text} on --${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
  });

  test(`${name}: inverted controls (page colour on ink) reach 4.5:1`, () => {
    assert.ok(contrast(theme.bg, theme.ink) >= 4.5);
  });

  test(`${name}: water fills, tank edges and the focus ring stay visible (3:1 for non-text)`, () => {
    for (const mark of ["accent", "focus"]) {
      for (const surface of ["bg", "card"]) {
        const ratio = contrast(theme[mark], theme[surface]);
        assert.ok(ratio >= 3, `${name}: --${mark} on --${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
    // The comparison bars sit on the pale accent track.
    assert.ok(contrast(theme.svc, theme["accent-soft"]) >= 3, `${name}: --svc on --accent-soft`);
    assert.ok(contrast(theme.accent, theme["accent-soft"]) >= 3, `${name}: --accent on --accent-soft`);
  });
}

test("text over the water holds 4.5:1 at the shader's worst case, behind the page heads and on the landing page", () => {
  for (const [scene, worst] of Object.entries(WATER_WORST_CASE)) {
    assert.ok(contrast(light.ink, worst.light) >= 4.5, `${scene} light: ${contrast(light.ink, worst.light).toFixed(2)}:1`);
    assert.ok(contrast(dark.ink, worst.dark) >= 4.5, `${scene} dark: ${contrast(dark.ink, worst.dark).toFixed(2)}:1`);
  }
});

/** The `--sheet` rgba token of a theme block, composited over a solid colour. */
function sheetOver(block: string, under: string): string {
  const match = /--sheet:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(block);
  assert.ok(match, "--sheet is an rgba() token");
  const [r, g, b, alpha] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  const base = [1, 3, 5].map((index) => parseInt(under.slice(index, index + 2), 16));
  return `#${[r, g, b].map((channel, index) =>
    Math.round(channel * alpha + base[index] * (1 - alpha)).toString(16).padStart(2, "0")).join("")}`;
}

test("text on a frosted sheet holds 4.5:1 with the shader's worst water behind it, and controls 3:1", () => {
  const blocks = {
    light: css.slice(lightStart, css.indexOf("}", lightStart)),
    dark: css.slice(darkStart, css.indexOf("}", css.indexOf(":root{", darkStart))),
  };
  for (const [name, theme] of [["light", light], ["dark", dark]] as const) {
    for (const water of [WATER_WORST_CASE.strip[name], theme.bg]) {
      const sheet = sheetOver(blocks[name], water);
      for (const text of TEXT) {
        const ratio = contrast(theme[text], sheet);
        assert.ok(ratio >= 4.5, `${name}: --${text} on a sheet over ${water} is ${ratio.toFixed(2)}:1`);
      }
      for (const mark of ["svc", "accent"]) {
        const ratio = contrast(theme[mark], sheet);
        assert.ok(ratio >= 3, `${name}: --${mark} on a sheet over ${water} is ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

test("the dark theme is deep and cool, the light theme pale", () => {
  assert.ok(luminance(light.bg) > 0.85);
  assert.ok(luminance(dark.bg) < 0.02);
});

test("only the device chooses the theme: no toggle attribute is styled", () => {
  assert.ok(!css.includes("data-theme"));
});
