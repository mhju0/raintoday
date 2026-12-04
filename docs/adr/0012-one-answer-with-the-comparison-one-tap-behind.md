---
status: accepted
---

# One answer, with the comparison one tap behind (3.0.0)

Supersedes ADR 0009 (chart-recorder redesign) and ADR 0010 (open at the answer, shelve the
receipts). Their visual direction, density rules and receipts shelf no longer bind new work.

## Context

By 2.8 the page carried every rule earlier redesigns added: a recorder ribbon, a rain
profile, receipts, rankings, evidence disclosures. The owner asked for a fresh start from
the product's features alone (graded forecasts, the comparison, which service is first,
hourly and daily forecasts), readable by a 70-year-old or a fifth grader, timeless rather
than fashionable. Four directions were prototyped on shared sample data; the owner chose
the "물결" (ripple) direction after one polish round (A2).

## Decision

- **오늘비 gives one answer.** The headline is the blend's chance of rain and a plain
  umbrella line at two levels (60% and up: 우산 꼭 챙기세요; 35–59%: 작은 우산 하나
  챙기면 좋아요; below 35%: 우산 없어도 괜찮아요). The percentage is always printed.
- **The comparison is one tap behind.** Selecting a day or a 3-hour block shows each
  service's own chance and amount beside 오늘비's. A day uses each service's whole-day
  numbers (`members`), never a block maximum.
- **The hourly view is a row of 3-hour gauges** filled to the blend's chance, with a dashed
  60% line, the current block marked 지금 and past blocks faded. Arrow keys move between
  blocks.
- **A service is named best only with evidence.** The "lately most accurate here" badge and
  the 성적표 ranking use one window, one metric and one gate (DECISIONS 2026-12-04). When the
  gate fails, the front page names nobody and the 성적표 says the record is still being
  collected; it never prints a ranking it cannot support.
- **Three pages.** A landing page (search, 현재 위치 사용, example places) for first visits;
  returning visitors open at their last place, except when the address names a place,
  which always wins. The forecast page. The 성적표, which replaces 근거 데이터;
  `/behind-the-data` redirects to it permanently.
- **Look.** Water as the single visual idea: a WebGL ripple surface on the landing page and
  calmer water behind the whole forecast and 성적표 pages (3.0.1; DECISIONS 2026-12-04),
  with everything below the page head on frosted sheets, loaded client-only with a static fallback, paused when
  hidden or offscreen, still under reduced motion. Wanted Sans (self-hosted, OFL) for text
  and Instrument Serif italic for the big numerals. Light and dark follow the device.
  Korean only, friendly 해요체. Text contrast is at least 4.5:1 on every surface, including
  text over water. Missing values print "—".

## Consequences

- The old UI tests that encoded ADR 0009/0010 (copy lists, theme pairs, dynamic class
  names, documented-policy text, 근거 데이터 page tests and the browser suite written for
  the old page) are replaced by guards for the invariants above, not deleted outright.
- Public numbers carry their date and window.
- Forecast weighting, capture, observation and benchmark rules are unchanged by this ADR.
