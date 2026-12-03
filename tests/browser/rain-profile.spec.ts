import { expect, test, type Page } from "@playwright/test";
import { seoulCaptureTime } from "./fixtures/seoul-hourly.ts";
import { profileUrl, rainProfileForecast } from "./fixtures/rain-profile.ts";

// The 2.8.0 rain profile journeys, in both themes and at phone and desktop size:
// the one time scroll, its inline comparison, tomorrow's recent record, the week,
// and recovery from a failed forecast read.
const at = new Date(seoulCaptureTime.getTime() + 3 * 60_000);
const leader = await rainProfileForecast("leader");
const tie = await rainProfileForecast("tie");
const insufficient = await rainProfileForecast("insufficient");
const noStation = await rainProfileForecast("no-station");

async function open(page: Page, forecast: unknown) {
  await page.clock.setFixedTime(at);
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: forecast }));
  await page.goto(profileUrl);
  await expect(page.locator(".local-dashboard")).toBeVisible();
}

/**
 * WCAG contrast of an element's text against the first painted ground behind it.
 * Callers poll it: some controls animate their colour for 160 ms after paint.
 */
function textContrast(page: Page, selector: string) {
  return page.locator(selector).first().evaluate((element) => {
    const parse = (value: string) => {
      const match = value.match(/rgba?\(([^)]+)\)/);
      if (!match) return null;
      const [r, g, b, a = 1] = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r, g, b, a };
    };
    const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const [R, G, B] = [r, g, b].map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * R + 0.7152 * G + 0.0722 * B;
    };
    let ground = null;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const paint = parse(getComputedStyle(node).backgroundColor);
      if (paint && paint.a === 1) { ground = paint; break; }
    }
    ground ??= parse(getComputedStyle(document.body).backgroundColor)!;
    const ink = parse(getComputedStyle(element).color)!;
    const [high, low] = [lum(ink), lum(ground)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const viewport of [{ width: 390, height: 844, name: "mobile" }, { width: 1440, height: 900, name: "desktop" }]) {
    test.describe(`${colorScheme} ${viewport.name}`, () => {
      test.use({ colorScheme, viewport: { width: viewport.width, height: viewport.height } });

      test("reads now to later, opens tomorrow's record in place and lists the week", async ({ page }, testInfo) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
        await open(page, leader);

        // One horizontal scroll: chance printed above the waterline, mm and time beneath.
        const panel = page.getByRole("region", { name: "시간대별 강수 예보" });
        const tiles = panel.getByRole("list", { name: "연속된 3시간 구간 8개" }).getByRole("listitem");
        await expect(tiles).toHaveCount(8);
        await expect(page.locator(".local-ribbon-scroll")).toHaveCount(1);
        await expect(page.locator(".local-ribbon-bar, select")).toHaveCount(0);
        const order = await tiles.nth(4).evaluate((tile) => [".rp-chance", ".rp-water", ".local-hourly-mm", ".local-ribbon-rng"]
          .map((selector) => tile.querySelector(selector)!.getBoundingClientRect().top));
        expect([...order].sort((a, b) => a - b)).toEqual(order);
        await expect(tiles.first().locator(".local-ribbon-per")).toHaveText("지금");
        await expect(tiles.nth(4).locator(".rp-chance")).toHaveText("77%");
        await expect(tiles.nth(4).locator(".local-hourly-mm")).toHaveText("0.55 mm");

        // Selecting a period shows its named providers inline.
        await tiles.nth(5).getByRole("button").click();
        const inline = page.getByRole("region", { name: "11월 23일 09:00–12:00 서비스별 예보" });
        await expect(inline.getByRole("row")).toHaveCount(6);
        await expect(inline.getByRole("row", { name: /Open-Meteo/ })).toBeVisible();
        await expect(inline.getByRole("row", { name: /서비스 평균/ })).toContainText("80%");

        // Tomorrow's disclosure: the whole summary row is the control.
        const tomorrow = page.locator("section[aria-labelledby='tomorrow-heading']");
        const record = tomorrow.locator("details.rp-record");
        const summary = record.locator("summary");
        await expect(summary).toHaveText(/서울 관측소\s·\s최근 7일 내일 강수 확률 1위\s*★ Pirate Weather ★ 채점 기록 보기/);
        await expect(record.locator(".rp-grades")).toBeHidden();
        await summary.scrollIntoViewIfNeeded();
        const row = await summary.boundingBox();
        await page.mouse.click(row!.x + row!.width - 8, row!.y + row!.height / 2);
        await expect(record.locator(".rp-grades")).toBeVisible();
        await expect(record.getByRole("row", { name: /Pirate Weather/ }).first()).toContainText("1위");
        await expect(record.getByRole("row", { name: /Visual Crossing/ })).toContainText("날짜가 달라 순위 제외");
        await expect(record.locator(".rp-record-forecast").first()).toHaveText(/Pirate Weather의 내일 예보\s*55%\s*4.8 mm/);
        await expect(record.locator(".rp-record-forecast.is-blend")).toContainText("전체 예보");
        // The evidence table below ranks on the same matched days: no two-day leader.
        await expect(page.locator(".local-score-row", { hasText: "Visual Crossing" }).first()).toContainText("순위 제외");

        // The week: seven published days, no grades.
        const week = page.locator("section[aria-labelledby='week-heading']");
        await expect(week.locator(".rp-week-day")).toHaveCount(7);
        await expect(week.locator(".rp-week-day").first()).toContainText("오늘");
        await expect(week.locator(".rp-week-day").nth(1)).toContainText("내일");
        await expect(week).not.toContainText("위 ");

        // Contrast of the type that carries the numbers, in this theme.
        for (const selector of [".rp-chance", ".local-hourly-mm:not(.is-quiet)", ".rp-record-kicker", ".rp-record-open",
          ".rp-grades td", ".rp-week strong", ".rp-week small", ".rp-legend", "#forecast-heading",
          ".local-hourly-steps button:not([aria-disabled=true])", "#forecast-compare",
          ".rp-leader-link", ".rp-leader-link strong", ".rp-leader-action"]) {
          await expect.poll(() => textContrast(page, selector), selector).toBeGreaterThanOrEqual(4.5);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        await page.screenshot({ path: testInfo.outputPath(`rain-profile-${colorScheme}-${viewport.name}.png`), fullPage: true });
        expect(errors).toEqual([]);
      });

      test("the chooser, loading frame, comparison page and evidence page wear the same theme", async ({ page }, testInfo) => {
        const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}-${colorScheme}-${viewport.name}.png`), fullPage: true });
        const ground = colorScheme === "light" ? "rgb(243, 247, 248)" : "rgb(11, 17, 20)";
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        await page.clock.setFixedTime(at);
        await page.route("**/api/local-forecast", async (route) => { await held; await route.fulfill({ json: leader }); });

        // Chooser.
        await page.goto("/");
        await expect(page.locator(".local-chooser")).toBeVisible();
        expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(ground);
        for (const selector of ["#location-heading", ".local-chooser-copy p", ".local-examples button", ".local-eyebrow"]) {
          await expect.poll(() => textContrast(page, selector), `chooser ${selector}`).toBeGreaterThanOrEqual(4.5);
        }
        await shot("chooser");

        // Loading: the overlay while the request is held.
        await page.getByRole("button", { name: "서울", exact: true }).click();
        await expect(page.locator(".local-loading")).toBeVisible();
        for (const selector of [".local-loading-place", ".local-loading-lead", ".local-loading-names", "#forecast-cancel"]) {
          await expect.poll(() => textContrast(page, selector), `loading ${selector}`).toBeGreaterThanOrEqual(4.5);
        }
        await shot("loading");
        release();
        await expect(page.locator(".local-dashboard")).toBeVisible();

        // Modern path: every rainfall figure shares one format ("6.8 mm").
        expect(await page.locator(".local-dashboard").innerText()).not.toMatch(/\dmm\b/);

        // Comparison page.
        await page.locator("#forecast-compare").click();
        await expect(page.getByRole("heading", { name: "시간대별 예보 비교", exact: true })).toBeVisible();
        for (const selector of ["#comparison-heading", ".local-hourly-table td", ".local-hourly-note"]) {
          await expect.poll(() => textContrast(page, selector), `comparison ${selector}`).toBeGreaterThanOrEqual(4.5);
        }
        await shot("comparison");

        // Evidence page, here without a database: the unavailable state.
        await page.goto("/behind-the-data");
        await expect(page.locator(".btd")).toBeVisible();
        expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(ground);
        for (const selector of [".btd h1", ".btd-lede", ".local-kicker", ".btd p"]) {
          await expect.poll(() => textContrast(page, selector), `evidence ${selector}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        await shot("evidence");
      });

      test("recovers from a failed read and keeps the theme through loading", async ({ page }) => {
        let requests = 0;
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        await page.clock.setFixedTime(at);
        await page.route("**/api/local-forecast", async (route) => {
          requests += 1;
          if (requests === 1) return route.fulfill({ status: 503, json: { error: "forecast_unavailable" } });
          await held;
          return route.fulfill({ json: leader });
        });
        await page.goto(profileUrl);
        const retry = page.getByRole("button", { name: "다시 시도", exact: true });
        await expect(retry).toBeVisible();
        const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        expect(ground).toBe(colorScheme === "light" ? "rgb(243, 247, 248)" : "rgb(11, 17, 20)");
        await expect.poll(() => textContrast(page, ".local-state-body")).toBeGreaterThanOrEqual(4.5);
        await expect.poll(() => textContrast(page, ".local-error-actions .is-primary")).toBeGreaterThanOrEqual(4.5);
        await retry.click();
        await expect(page.locator(".local-dashboard")).toHaveCount(0);
        release();
        await expect(page.locator("details.rp-record")).toBeVisible();
        expect(requests).toBe(2);
      });
    });
  }
}

test("a tie names both providers and no stars", async ({ page }) => {
  await open(page, tie);
  await expect(page.getByRole("button", { name: /Open-Meteo · 기상청 공동 1위/ })).toBeVisible();
  const summary = page.locator("details.rp-record summary");
  await expect(summary).toHaveText(/공동 1위\s*Open-Meteo · 기상청 채점 기록 보기/);
  await expect(summary.locator(".rp-star")).toHaveCount(0);
  await summary.click();
  await expect(page.locator(".rp-record-forecast:not(.is-blend)")).toHaveCount(0);
  await expect(page.locator(".rp-grades tbody tr").nth(0)).toContainText("1위");
  await expect(page.locator(".rp-grades tbody tr").nth(1)).toContainText("1위");
});

test("too few matched days ranks nobody", async ({ page }) => {
  await open(page, insufficient);
  await expect(page.locator(".rp-leader-link")).toHaveCount(0);
  const summary = page.locator("details.rp-record summary");
  await expect(summary).toHaveText(/순위 없음\s*채점 기록 보기/);
  await summary.click();
  await expect(page.locator(".rp-record-body")).toContainText("채점을 마친 날은 3일입니다");
  await expect(page.locator(".rp-grades tbody")).not.toContainText("1위");
});

test("without a matched station there is no disclosure and the week still reads", async ({ page }) => {
  await open(page, noStation);
  await expect(page.locator(".rp-leader-link")).toHaveCount(0);
  await expect(page.locator("details.rp-record")).toHaveCount(0);
  await expect(page.locator(".rp-week-day")).toHaveCount(7);
});

test("the first screen's ranked provider opens and focuses the existing record", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await open(page, leader);
  const shortcut = page.getByRole("button", { name: /Pirate Weather 1위 서울 관측소 · 오후 수집 기록 최근 7일 중 공통 7일 · 내일 강수확률 채점 채점 기록 보기/ });
  await page.evaluate(() => document.fonts.ready);
  await expect(shortcut).toBeInViewport({ ratio: 1 });
  const position = await shortcut.getByText("Pirate Weather 1위", { exact: true }).boundingBox();
  expect(position!.y + position!.height).toBeLessThanOrEqual(332);
  await expect(page.locator("#forecast-compare")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".rp-chance").first()).toBeInViewport({ ratio: 1 });
  await shortcut.press("Enter");
  const record = page.locator("#forecast-recent-record");
  await expect(record).toHaveAttribute("open", "");
  await expect(record.locator("summary")).toBeFocused();
  await expect(record.locator("summary")).toBeInViewport({ ratio: 1 });
  await expect(record.locator(".rp-grades")).toBeVisible();
});

test("the ranking goes beside the forecast notes only when there is room", async ({ page }) => {
  await open(page, tie);
  await page.evaluate(() => document.fonts.ready);
  const summary = page.locator(".local-answer-summary");
  for (const { width, textSize, sideBySide } of [
    { width: 320, textSize: 200, sideBySide: false },
    { width: 768, textSize: 100, sideBySide: false },
    { width: 980, textSize: 100, sideBySide: true },
    { width: 1440, textSize: 100, sideBySide: true },
    { width: 1440, textSize: 200, sideBySide: false },
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}%`; }, textSize);
    await expect.poll(() => summary.evaluate((element) => {
      const rank = element.querySelector(".rp-leader-link")!.getBoundingClientRect();
      const notes = element.querySelector(".local-answer-notes")!.getBoundingClientRect();
      return rank.left >= notes.right + 16 && Math.abs(rank.top - notes.top) <= 12;
    })).toBe(sideBySide);
    const layout = await summary.evaluate((element) => {
      const shortcut = element.querySelector(".rp-leader-link")!;
      const rank = shortcut.getBoundingClientRect();
      const notes = element.querySelector(".local-answer-notes")!.getBoundingClientRect();
      return {
        stackFits: rank.bottom <= notes.top,
        buttonFits: shortcut.scrollWidth <= shortcut.clientWidth,
        pageFits: document.documentElement.scrollWidth <= window.innerWidth,
        actionBelowName: shortcut.querySelector(".rp-leader-action")!.getBoundingClientRect().top >=
          shortcut.querySelector("strong")!.getBoundingClientRect().bottom,
      };
    });
    if (!sideBySide) expect(layout.stackFits).toBe(true);
    if (width === 320) expect(layout.actionBelowName).toBe(true);
    expect(layout.buttonFits && layout.pageFits).toBe(true);
  }
});

test("returning from the record link reopens tomorrow's disclosure and focuses the link", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let requests = 0;
  await page.clock.setFixedTime(at);
  await page.route("**/api/local-forecast", (route) => { requests += 1; return route.fulfill({ json: leader }); });
  await page.goto(profileUrl);
  const record = page.locator("#forecast-recent-record");
  await record.locator("summary").click();
  const link = page.locator("#forecast-recent-record-link");
  await link.scrollIntoViewIfNeeded();
  const scroll = await page.evaluate(() => scrollY);
  await link.click();
  await expect(page.locator(".btd")).toBeVisible();
  await page.locator(".btd-crumb a").click();
  await expect(link).toBeFocused();
  await expect(record).toHaveAttribute("open", "");
  await expect(record.locator(".rp-grades")).toBeVisible();
  expect(await page.evaluate(() => scrollY)).toBeCloseTo(scroll, 0);
  expect(requests).toBe(1);
});
