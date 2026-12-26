---
name: verify
description: Check a Rain Today change on the real built site. Use before committing a change to a page, component, style, copy, API route or forecast logic. Skip it for changes only to docs, tests, workflows or collection scripts.
---

`scripts/check.sh` shows that the tests pass. This shows that the site works. It takes a few minutes.

## 1. Build and start

`npm start` serves the last build, so build first. Keep the server running in the background until step 4, and go on once it prints `Ready`. If port 3100 is taken, leave that server alone and use another port here and in the script, but not 3101, which the browser tests own.

```sh
npm run build
npm start -- --hostname 127.0.0.1 --port 3100
```

## 2. Use the change like a visitor

Save this as `.scratch/verify/look.mts`, add the clicks and typing that reach your change, and run `node .scratch/verify/look.mts`. If `~/.agents/bin/heavy` exists, put `~/.agents/bin/heavy browser --` in front. Forecasts come from the test fixtures, so no weather provider is called.

```ts
import { chromium } from "@playwright/test";
import { FIXED_NOW, SEOUL_QUERY, readyGrades, searchCandidate, seoulForecast } from "../../tests/browser/fixtures/answer.ts";

const base = "http://127.0.0.1:3100";
const browser = await chromium.launch();
for (const [width, height, colorScheme] of [[390, 844, "light"], [1280, 900, "dark"]] as const) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme });
  page.on("console", (m) => { if (m.type() === "error") console.log("console error:", m.text()); });
  page.on("pageerror", (e) => console.log("page error:", e.message));
  await page.clock.setFixedTime(FIXED_NOW);
  await page.route((url) => url.origin !== base || url.pathname.startsWith("/api/"), (route) => route.abort());
  await page.route("**/api/local-forecast", (route) => route.fulfill({ json: seoulForecast({ grades: readyGrades }) }));
  await page.route("**/api/locations/search**", (route) => route.fulfill({ json: { results: [searchCandidate] } }));

  // Other pages: `/grades${SEOUL_QUERY}` (#grades-heading), `/grades/method${SEOUL_QUERY}` (#method-heading), /seoul (h1).
  await page.goto(`${base}/${SEOUL_QUERY}`);
  await page.locator("#forecast-heading").waitFor();
  // Use the changed part here.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  console.log(width, colorScheme, "sideways overflow", overflow);
  await page.screenshot({ path: `.scratch/verify/${width}.png`, fullPage: true });
}
await browser.close();
```

Look at every screenshot, then go through the parts of [Browser checks](../../../docs/VERIFYING.md#browser-checks) that your change touches.

The fixtures hide the API. If you changed a route, or how forecasts are read or combined, call it as well. A bad location is refused before any provider is asked. A good one uses the real provider quota, so send it once.

```sh
curl -si http://127.0.0.1:3100/api/local-forecast -H 'content-type: application/json' -d '{"latitude":999,"longitude":126.979}'
curl -s http://127.0.0.1:3100/api/local-forecast -H 'content-type: application/json' -d '{"name":"서울","latitude":37.573,"longitude":126.979}'
```

## 3. Try to break it

Pick what fits the change:

- The forecast fails (`route.abort()`), answers 503, or arrives after three seconds.
- There is little evidence or a tie: `thinGrades` or `tiedGrades` in place of `readyGrades`.
- The link is wrong: `/?lat=999&lon=abc`, or a name of 300 characters.
- The screen is 320 px wide with text at 200%: `page.addStyleTag({ content: "html{font-size:200% !important}" })`.
- The visitor presses Enter twice, or goes Back and then Forward.

## 4. Stop the server and report

Stop only the server you started. Say what you opened, what you tried and what you saw, including anything you could not check. If it did not build or start, give the error.

Never start the collection workflows or scripts to check a change. They write evidence that cannot be collected again.
