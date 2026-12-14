# 오늘비 · Raintoday

Rain forecasts for South Korea, with the evidence behind tomorrow’s forecast.

**[Live app](https://raintoday.vercel.app)** · [서울 시간대별 강수확률 보는 법](https://raintoday.vercel.app/seoul) · [성적표: how forecasts are graded](https://raintoday.vercel.app/grades)

One answer per day: the chance of rain, whether to take an umbrella, and a water gauge for every three hours. Tap a block to see what each of the five weather providers said for it. A 성적표 page grades the providers against station observations over the last 30 days and ranks them once enough days are on record. The interface is Korean, follows the device’s light or dark setting, and opens on a search page for first visits; choose 서울, 부산, 제주 or 강릉 to try it without sharing device location.

![A Seoul forecast for tomorrow: a 78% chance of rain, the umbrella advice, eight three-hour water gauges and each service's values for the selected block](docs/screenshots/forecast-seoul-20261204.webp)

Rendered from the repository’s sample data for Seoul on December 4, 2026; this is not current weather.

## Engineering decisions

- Serving and capture use the same provider adapters. The hourly view shows the average of the services that report the same hour (at least two), and selecting a three-hour block lists each service’s values beside that average. Daily comparisons also combine the available providers.
- Immutable forecasts captured before outcomes are scored against KMA ASOS observations. Evidence can adjust tomorrow’s blend only under sample and benchmark gates; insufficient or unavailable evidence falls back to equal influence. Hourly captures are for evaluation and do not feed the served timeline.
- Service-area validation happens before provider requests. Missing values stay missing. Device coordinates are used for forecasts, not stored in the performance database; browser location storage uses reduced precision.

Next.js · React · TypeScript · CSS · PostgreSQL / Postgres.js · GitHub Actions · Vercel

## Run locally

Use Node 24.15+ within the 24.x line and npm.

```bash
npm ci
install -m 600 .env.example .env.local
npm run dev
```

Open-Meteo provides a keyless baseline. Configure Kakao for search and optional provider keys in [.env.example](.env.example). [Operations](docs/OPERATIONS.md) covers evidence collection and database setup; [verification](docs/VERIFYING.md) covers checks and disposable database contracts.

## Scope

Provider availability and horizons vary. Station observations may differ from conditions at the selected location, and the weighting policy does not establish an overall accuracy advantage. Weather information is not suitable for safety-critical decisions.

The site uses Vercel Analytics, Speed Insights and Sentry error reporting; shared-link location data is removed from reported URLs. See the [forecast contract](docs/FORECAST_CONTRACT.md) and [provider contracts](docs/weather-sources.md) for data boundaries.

Maintained for correctness, security, compatibility and operations. [Decisions](docs/DECISIONS.md) · [Roadmap](docs/ROADMAP.md) · [Releases](https://github.com/mhju0/raintoday/releases)

## License

Copyright © 2026 Michael Ju. All rights reserved. Public for portfolio review; no license is granted to use, copy, modify, or distribute the code.
