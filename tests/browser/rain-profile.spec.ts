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

/** WCAG contrast of an element's text against the first painted ground behind it. */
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
          ".rp-grades td", ".rp-week strong", ".rp-week small", ".rp-legend", "#forecast-heading"]) {
          expect(await textContrast(page, selector), selector).toBeGreaterThanOrEqual(4.5);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        await page.screenshot({ path: testInfo.outputPath(`rain-profile-${colorScheme}-${viewport.name}.png`), fullPage: true });
        expect(errors).toEqual([]);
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
        expect(await textContrast(page, ".local-state-body")).toBeGreaterThanOrEqual(4.5);
        expect(await textContrast(page, ".local-error-actions .is-primary")).toBeGreaterThanOrEqual(4.5);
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
  const summary = page.locator("details.rp-record summary");
  await expect(summary).toHaveText(/순위 없음\s*채점 기록 보기/);
  await summary.click();
  await expect(page.locator(".rp-record-body")).toContainText("채점을 마친 날은 3일입니다");
  await expect(page.locator(".rp-grades tbody")).not.toContainText("1위");
});

test("without a matched station there is no disclosure and the week still reads", async ({ page }) => {
  await open(page, noStation);
  await expect(page.locator("details.rp-record")).toHaveCount(0);
  await expect(page.locator(".rp-week-day")).toHaveCount(7);
});
