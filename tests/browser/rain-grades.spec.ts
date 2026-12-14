import { expect, test, type Page } from "@playwright/test";
import { JSDOM } from "jsdom";
import { FIXED_NOW, SEOUL_QUERY, seoulForecast, thinGrades, tiedGrades } from "./fixtures/answer.ts";
import type { GradesView } from "../../lib/answerView.ts";

const origin = "https://raintoday.vercel.app";
const publicDeployment = process.env.VERCEL_ENV === "production";

async function openGrades(page: Page, path: string, grades: GradesView = tiedGrades) {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: seoulForecast({ grades, blendMode: "learned" }) }));
  await page.goto(path);
}

test("the 성적표 ranks the services, dates its numbers and links to the 채점 방식", async ({ page }) => {
  await openGrades(page, `/grades${SEOUL_QUERY}`, (await import("./fixtures/answer.ts")).readyGrades);
  await expect(page.locator("#grades-heading")).toBeVisible();
  await expect(page.getByText("2026년 12월 4일 기준 · 최근 30일").first()).toBeVisible();
  await expect(page.getByText(/서울 관측소/).first()).toBeVisible();
  await expect(page.locator(".def > p")).toHaveText([/^비 올 때 맞힘/, /^안 올 때 빗나감/]);
  await expect(page.locator(".rank li").first()).toContainText("Open-Meteo");
  await expect(page.locator(".rank li").first()).toContainText(/비 올 때 맞힘\s\d+%.*안 올 때 빗나감\s\d+%/);
  await expect(page.getByRole("link", { name: "채점 방식", exact: true })).toHaveCount(1);
  await expect(page.locator(".said li")).toHaveCount(7);
});

/** Edges of every row cell, per table, in CSS pixels. */
async function tableGeometry(page: Page) {
  return page.evaluate(() => {
    const box = (node: Element | null) => {
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, height: rect.height };
    };
    return [...document.querySelectorAll("section[aria-labelledby=g-daily], section[aria-labelledby=g-hourly]")].map((section) => {
      const rows = [...section.querySelectorAll(".rank li")];
      return {
        heading: box(section.querySelector("h2")),
        note: box(section.querySelector(".sech p")),
        list: box(section.querySelector(".rank")),
        rows: rows.map((row) => ({
          rank: box(row.querySelector(".gr-rk")),
          name: box(row.querySelector(".gr-nm")),
          nameText: row.querySelector(".gr-nm")?.textContent,
          nameLines: (() => {
            const node = row.querySelector(".gr-nm")!;
            const range = document.createRange();
            range.selectNodeContents(node);
            return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
          })(),
          nameClipped: (() => { const node = row.querySelector<HTMLElement>(".gr-nm")!; return node.scrollWidth > node.clientWidth + 1; })(),
          score: box(row.querySelector(".sc, .gr-empty")),
          rates: [...row.querySelectorAll(".gr-r")].map((node) => box(node)),
        })),
      };
    });
  });
}

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);

// 700px and 1366px at 200% put the tables just under the width their full grid needs.
for (const [width, scale] of [[1440, "100%"], [1366, "200%"], [768, "100%"], [700, "100%"], [390, "100%"], [320, "200%"]] as const) {
  test(`score tables keep rank, name, rates and score on shared edges at ${width}px and ${scale} text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript((size) => {
      document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = size; });
    }, scale);
    await openGrades(page, `/grades${SEOUL_QUERY}`);
    await expect(page.locator("#grades-heading")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const tables = await tableGeometry(page);
    expect(tables).toHaveLength(2);
    // The full column layout shows its header row; narrower containers flow the rates as text.
    const wide = await page.locator(".gr-head").first().isVisible();
    if (width >= 768 && scale === "100%") expect(wide).toBe(true);
    // Exact names, in the server's order.
    expect(tables[0].rows.map((row) => row.nameText)).toEqual(["WeatherAPI", "Open-Meteo", "Visual Crossing", "기상청", "Pirate Weather"]);
    for (const table of tables) {
      const first = table.rows[0];
      // The heading and its note share the rows' insets.
      near(table.heading!.left, first.rank!.left);
      if (Math.abs(table.note!.top - table.heading!.top) < table.heading!.height) near(table.note!.right, table.list!.right);
      else near(table.note!.left, table.heading!.left);
      for (const row of table.rows) {
        near(row.rank!.left, first.rank!.left);
        near(row.name!.left, first.name!.left);
        near(row.score!.right, first.score!.right);
        near(row.score!.right, table.list!.right);
        expect(row.nameClipped, `${row.nameText} is not clipped`).toBe(false);
        if (wide) {
          expect(row.nameLines, `${row.nameText} fits one line`).toBe(1);
          row.rates.forEach((rate, index) => near(rate!.right, first.rates[index]!.right));
        }
      }
    }
    // Corresponding columns line up across the two tables.
    near(tables[0].rows[0].name!.left, tables[1].rows[0].name!.left);
    near(tables[0].rows[0].score!.right, tables[1].rows[0].score!.right);
    if (wide) tables[0].rows[0].rates.forEach((rate, index) => near(rate!.right, tables[1].rows[0].rates[index]!.right));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // No row is wider than its table, in the score tables or in 지난 7일.
    const wideRows = await page.locator(".rank li, .said li, .gr-head, .said-h").evaluateAll((rows) =>
      rows.filter((row) => row.scrollWidth > row.clientWidth + 1).map((row) => row.textContent));
    expect(wideRows).toEqual([]);
  });
}

test("tied, missing and unknown states print exactly what the server sent", async ({ page }) => {
  await openGrades(page, `/grades${SEOUL_QUERY}`);
  await expect(page.locator("section[aria-labelledby=g-daily] .gr-rk")).toHaveText(["1위", "2위", "2위", "4위", "5위"]);
  await expect(page.locator("section[aria-labelledby=g-daily] .sc")).toHaveText(["72점", "68점", "68점", "61점", "55점"]);
  await expect(page.locator("section[aria-labelledby=g-daily] .gr-r")).toHaveText([
    "비 올 때 맞힘\u00a083%", "안 올 때 빗나감\u00a09%", "비 올 때 맞힘\u00a083%", "안 올 때 빗나감\u00a014%",
    "비 올 때 맞힘\u00a067%", "안 올 때 빗나감\u00a09%", "비 올 때 맞힘\u00a067%", "안 올 때 빗나감\u00a014%",
    "비 올 때 맞힘\u00a050%", "안 올 때 빗나감\u00a018%",
  ]);
  const pirate = page.locator("section[aria-labelledby=g-hourly] .rank li").last();
  await expect(pirate).toContainText("시간대별로 견줄 기록이 없어요");
  await expect(pirate.locator(".sc, .pool")).toHaveCount(0);
  await expect(pirate.locator(".gr-empty")).toHaveText("—점수 없음");
  const recent = page.locator(".said li");
  await expect(recent.nth(2)).toContainText("예보 기록 없음");
  await expect(recent.nth(2).locator(".mt")).toHaveCount(0);
  await expect(recent.nth(3)).toContainText("관측 기록 없음");
  await expect(recent.nth(6)).toContainText("35%");
  await expect(recent.nth(6)).toContainText("맞았어요");
  await expect(recent.first().locator("time")).toHaveAttribute("datetime", "2026-11-28");
  await expect(recent.first()).toContainText("11월 28일 토요일");
});

test("the 채점 방식 opens from the 성적표 and Back returns, by keyboard, keeping the place", async ({ page }) => {
  const asked: unknown[] = [];
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route("**/api/local-forecast", (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: seoulForecast({ grades: tiedGrades }) });
  });
  await page.goto(`/grades${SEOUL_QUERY}`);
  await expect(page.locator("#grades-heading")).toBeVisible();
  await page.getByRole("link", { name: "채점 방식", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/grades\/method\?/);
  expect(new URL(page.url()).searchParams.get("name")).toBe("서울특별시 종로구");
  await expect(page.locator("#method-heading")).toBeFocused();
  await expect(page.getByRole("link", { name: "성적표", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("224")).toBeVisible();
  expect(asked).toHaveLength(1);
  await page.getByRole("link", { name: /성적표로 돌아가기/ }).first().focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/grades\?/);
  await expect(page.locator("#grades-heading")).toBeFocused();
  await page.goBack();
  await expect(page.locator("#method-heading")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#grades-heading")).toBeVisible();
  expect(asked).toHaveLength(1);

  await page.goto(`/${SEOUL_QUERY}&choose=1`);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  await page.getByRole("link", { name: "성적표", exact: true }).click();
  await expect(page.locator("#grades-heading")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/choose=1$/);
  await expect(page.locator("#forecast-heading")).toBeVisible();
  expect(asked).toHaveLength(2);
});

test("a direct visit to the 채점 방식 loads the place in the address, or explains the method without one", async ({ page }) => {
  await openGrades(page, `/grades/method${SEOUL_QUERY}`);
  await expect(page.locator("#method-heading")).toBeVisible();
  await expect(page.getByText("11월 5일부터 12월 4일까지").first()).toBeVisible();
  await page.goto("/grades/method");
  await expect(page.getByRole("heading", { level: 1, name: "채점 방식" })).toBeVisible();
  await expect(page.getByText("지역을 고르면 그 지역에서 견준 날 수를 함께 보여드려요.")).toBeVisible();
  await page.route("**/api/local-forecast", (route) => route.fulfill({ status: 503, json: { error: "x" } }));
  await page.goto(`/grades/method${SEOUL_QUERY}`);
  await expect(page.getByText("예보를 불러오지 못했어요").first()).toBeVisible();
  await page.getByRole("link", { name: "다른 지역 보기" }).click();
  await expect(page).toHaveURL(/\/\?choose=1$/);
  await expect(page.getByRole("combobox", { name: "지역 검색" })).toBeVisible();
});

test("a device location never reaches the address or a link on the way to the 채점 방식", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 37.56421, longitude: 126.97512 });
  await page.clock.setFixedTime(FIXED_NOW);
  const bodies: Array<{ latitude: number }> = [];
  await page.route("**/api/local-forecast", (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length > 1) return route.fulfill({ status: 503, json: { error: "x" } });
    return route.fulfill({ json: seoulForecast({ grades: tiedGrades, locationName: "현재 위치" }) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "현재 위치 사용" }).click();
  await expect(page.locator("#forecast-heading")).toBeVisible();
  await page.getByRole("link", { name: "성적표", exact: true }).click();
  await expect(page.locator("#grades-heading")).toBeVisible();
  await page.getByRole("link", { name: "채점 방식", exact: true }).click();
  await expect(page.locator("#method-heading")).toBeVisible();
  await expect(page.getByText("224")).toBeVisible();
  expect(bodies).toHaveLength(1);
  const exposed = await page.evaluate(() => [location.href, ...[...document.querySelectorAll("a")].map((a) => a.href)].filter((url) => /lat=|lon=|37\.56|126\.97/.test(url)));
  expect(exposed).toEqual([]);
  await page.getByRole("link", { name: /성적표로 돌아가기/ }).first().click();
  await expect(page.locator("#grades-heading")).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  // Back keeps the device forecast; the address holds no place to reload it from.
  await page.goBack();
  await expect(page.locator("#method-heading")).toBeVisible();
  await expect(page.getByText("224")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#grades-heading")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#forecast-heading")).toBeVisible();
  expect(bodies).toHaveLength(1);

  await page.getByRole("button", { name: "다른 지역 보기" }).click();
  await page.getByRole("button", { name: "서울", exact: true }).click();
  await expect(page.locator("#forecast-error")).toBeVisible();
  await page.getByRole("link", { name: "성적표", exact: true }).click();
  await expect(page).toHaveURL(/\/grades$/);
  await page.getByRole("link", { name: "다른 지역 보기" }).click();
  await expect(page.getByRole("combobox", { name: "지역 검색" })).toBeVisible();
  await page.getByRole("button", { name: "이전 예보로 돌아가기" }).click();
  await expect(page.locator("#forecast-heading")).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  expect(bodies).toHaveLength(2);
});

test("with thin evidence the 성적표 ranks nobody and says it is still collecting", async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: seoulForecast({ grades: thinGrades }) }));
  await page.goto(`/grades${SEOUL_QUERY}`);
  await expect(page.getByText("아직 성적을 매기는 중이에요")).toBeVisible();
  await expect(page.locator(".sc")).toHaveCount(0);
  await expect(page.getByText(/\d위/)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "채점 방식", exact: true })).toBeVisible();
  await expect(page.getByText("아직 기록이 짧거나 비 온 날이 적어서")).toBeVisible();
});

test("/behind-the-data redirects permanently to the 성적표", async ({ request }) => {
  const response = await request.get("/behind-the-data?station=108", { maxRedirects: 0 });
  expect(response.status()).toBe(308);
  expect(new URL(response.headers().location, origin).pathname).toBe("/grades");
});

test("the forecast and 성적표 pages share clean, page-specific metadata", async ({ request }) => {
  for (const [route, canonical] of [
    ["/", origin],
    [`/${SEOUL_QUERY}&utm_source=test`, origin],
    ["/grades", `${origin}/grades`],
    [`/grades${SEOUL_QUERY}`, `${origin}/grades`],
    [`/grades/method${SEOUL_QUERY}`, `${origin}/grades/method`],
  ]) {
    const response = await request.get(route, { headers: { "User-Agent": "facebookexternalhit/1.1" } });
    expect(response.status()).toBe(200);
    const { window } = new JSDOM(await response.text());
    const { document } = window;
    const meta = (selector: string) => document.head.querySelector<HTMLMetaElement>(selector)?.content;
    expect(document.documentElement.lang).toBe("ko");
    expect(document.head.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(canonical);
    expect(meta('meta[property="og:url"]')).toBe(canonical);
    expect(meta('meta[property="og:title"]')).toBe(document.title);
    expect(new URL(meta('meta[property="og:image"]')!).pathname).toBe("/opengraph-image");
    if (publicDeployment) expect(meta('meta[name="robots"]') ?? "").not.toContain("noindex");
    else expect(meta('meta[name="robots"]')).toContain("noindex");
    window.close();
  }
  const image = await request.get("/opengraph-image");
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toContain("image/png");
});

test("crawl routes advertise the forecast, grades and Seoul guide on production", async ({ request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const locations = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
  expect(locations).toEqual(publicDeployment ? [`${origin}/`, `${origin}/grades`, `${origin}/seoul`] : []);
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toMatch(/User-Agent: \*\r?\nAllow: \/\r?\nDisallow: \/api\//);
});

test("an unknown page is a calm Korean 404 with a way back", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("link", { name: /처음으로|예보/ }).first()).toBeVisible();
});

test("a build served off Vercel does not ask for the analytics script", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => { if (/_vercel\/(insights|speed-insights)/.test(request.url())) asked.push(request.url()); });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(asked).toEqual([]);
});
