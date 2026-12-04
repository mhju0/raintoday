import assert from "node:assert/strict";
import test from "node:test";
import { createForecastLocation } from "./location.ts";
import {
  readGradesFromStore,
  readLocalForecast,
  readPerformanceEvidenceFromStore,
  readRecordEvidence,
} from "./localForecast.ts";
import { captureStationForecast } from "./performance/capture.ts";
import { InMemoryPerformanceStore } from "./performance/store.ts";
import type { PerformanceStore } from "./performance/store.ts";
import type { RecentPerformanceProfile } from "./performance/types.ts";
import type { ProviderSnapshot } from "./types.ts";

function snapshot(
  id: ProviderSnapshot["id"],
  probability: number | null,
  amountMm: number | null,
): ProviderSnapshot {
  return {
    id,
    status: {
      id,
      name: id,
      availability: "ok",
      message: "ok",
      missingEnvVars: [],
      lastUpdated: "2026-08-13T18:00:00+09:00",
      fromCache: false,
    },
    current: null,
    hourly: [],
    daily: [{
      date: "2026-08-14",
      temperatureMax: 31,
      temperatureMin: 24,
      precipitationProbability: probability,
      precipitationAmount: amountMm,
      condition: "rain",
      sunrise: null,
      sunset: null,
    }],
  };
}

const profile: RecentPerformanceProfile = {
  stationId: "108",
  cohort: "18",
  generatedAt: "2026-08-13T09:10:00.000Z",
  windowStart: "2026-07-14",
  windowEnd: "2026-08-13",
  mode: "learned",
  reason: "learned",
  rampProgress: 1,
  providers: [],
  effectiveWeights: { "open-meteo": 0.6, kma: 0.4 },
  prospectiveBenchmark: {
    sampleCount: 30,
    adaptiveBrier: 0.14,
    equalBrier: 0.18,
    openMeteoBrier: 0.12,
    kmaBrier: 0.22,
    status: "passing",
  },
  seed: [],
  leadTime: null,
};

test("local forecast targets the user's coordinate and applies only recent local influence", async () => {
  const location = createForecastLocation({
    name: "부산 수영구",
    latitude: 35.1532,
    longitude: 129.1187,
  });
  const seen: typeof location[] = [];
  const response = await readLocalForecast(
    { location, elevationM: 12 },
    {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async (target) => {
        seen.push(target);
        return [snapshot("open-meteo", 80, 5), snapshot("kma", 50, null)];
      },
      readEvidence: async () => ({
        status: "active",
        reason: "eligible-station",
        station: { id: "159", name: "부산", distanceKm: 6.2 },
        profile,
      }),
    },
  );

  assert.equal(seen[0]?.latitude, 35.1532);
  assert.equal(response.location.name, "부산 수영구");
  assert.equal(response.targetDate, "2026-08-14");
  assert.equal(response.recommendation.precipitationProbability, 68);
  assert.equal(response.recommendation.precipitationAmountMm, 5);
  assert.deepEqual(response.outlook, [{
    date: "2026-08-14",
    precipitationProbability: 68,
    probabilityProviderCount: 2,
    precipitationAmountMm: 5,
    // One of the two providers in this fixture publishes no amount, so the amount
    // is a one-provider mean while the probability is a two-provider blend.
    amountProviderCount: 1,
    temperatureMax: 31,
    temperatureMin: 24,
    condition: "rain",
    // Each provider's own numbers ride beside the blend, by name.
    members: [
      { id: "open-meteo", name: "open-meteo", probability: 80, amountMm: 5 },
      { id: "kma", name: "kma", probability: 50, amountMm: null },
    ],
  }]);
  assert.equal(response.performance.status, "active");
  assert.equal(response.performance.station?.distanceKm, 6.2);
  assert.deepEqual(response.effectiveInfluence, { "open-meteo": 0.6, kma: 0.4 });
});

test("keeps a published amount-only date and its source outside the blend", async () => {
  const location = createForecastLocation({ name: "서울", latitude: 37.57, longitude: 126.98 });
  const result = await readLocalForecast({ location, elevationM: null }, {
    now: new Date("2026-08-13T18:20:00+09:00"),
    readForecasts: async () => [snapshot("open-meteo", null, 2.5)],
    readEvidence: async () => ({ status: "unavailable", reason: "database-not-configured", station: null, profile: null }),
  });
  assert.equal(result.outlook[0].date, "2026-08-14");
  assert.equal(result.outlook[0].precipitationAmountMm, null);
  assert.equal(result.outlook[0].amountProviderCount, 0);
  assert.equal(result.outlook[0].members?.[0].amountMm, 2.5);
});

test("local forecast stays useful with equal influence when evidence is unavailable", async () => {
  const location = createForecastLocation({
    name: "현재 위치",
    latitude: 37.5665,
    longitude: 126.978,
  });
  const response = await readLocalForecast(
    { location, elevationM: null },
    {
      now: new Date("2026-08-13T05:30:00+09:00"),
      readForecasts: async () => [snapshot("open-meteo", 70, 2), snapshot("kma", 30, null)],
      readEvidence: async () => ({
        status: "unavailable",
        reason: "database-not-configured",
        station: null,
        profile: null,
      }),
    },
  );

  assert.equal(response.captureCohort, "18");
  assert.equal(response.recommendation.precipitationProbability, 50);
  assert.deepEqual(response.effectiveInfluence, { "open-meteo": 0.5, kma: 0.5 });
  assert.equal(response.performance.reason, "database-not-configured");
});

test("equal fallback renormalizes each outlook day over providers available that day", async () => {
  const location = createForecastLocation({
    name: "현재 위치",
    latitude: 37.5665,
    longitude: 126.978,
  });
  const openMeteo = snapshot("open-meteo", 70, 2);
  openMeteo.daily.push({
    ...openMeteo.daily[0],
    date: "2026-08-15",
    precipitationProbability: 20,
    precipitationAmount: 0,
  });
  const weatherApi = snapshot("weather-api", 30, 1);
  weatherApi.daily = [{
    ...weatherApi.daily[0],
    date: "2026-08-15",
    precipitationProbability: 100,
    precipitationAmount: 8,
  }];

  const response = await readLocalForecast(
    { location, elevationM: null },
    {
      now: new Date("2026-08-13T05:30:00+09:00"),
      readForecasts: async () => [openMeteo, snapshot("kma", 30, null), weatherApi],
      readEvidence: async () => ({
        status: "unavailable",
        reason: "database-not-configured",
        station: null,
        profile: null,
      }),
    },
  );

  assert.equal(response.outlook[1]?.precipitationProbability, 60);
});

test("active weighting gives a zero-history provider a neutral share", async () => {
  const location = createForecastLocation({
    name: "부산 수영구",
    latitude: 35.1532,
    longitude: 129.1187,
  });
  const response = await readLocalForecast(
    { location, elevationM: 12 },
    {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async () => [
        snapshot("open-meteo", 80, 5),
        snapshot("kma", 50, null),
        snapshot("weather-api", 100, 9),
      ],
      readEvidence: async () => ({
        status: "active",
        reason: "eligible-station",
        station: { id: "159", name: "부산", distanceKm: 6.2 },
        profile,
      }),
    },
  );

  assert.ok(Math.abs(response.effectiveInfluence["weather-api"] - 1 / 3) < 1e-12);
  assert.ok(response.effectiveInfluence["weather-api"] > response.effectiveInfluence.kma);
  assert.ok(response.effectiveInfluence["weather-api"] < response.effectiveInfluence["open-meteo"]);
  assert.ok(Math.abs(response.recommendation.precipitationProbability! - (80 * 0.4 + 50 * 4 / 15 + 100 / 3)) < 1e-12);
});

test("local forecast starts provider and evidence reads concurrently", async () => {
  const location = createForecastLocation({
    name: "서울",
    latitude: 37.5665,
    longitude: 126.978,
  });
  let releaseForecasts!: () => void;
  const forecastsReady = new Promise<void>((resolve) => {
    releaseForecasts = resolve;
  });
  let evidenceStarted = false;

  const pending = readLocalForecast(
    { location, elevationM: null },
    {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async () => {
        await forecastsReady;
        return [snapshot("open-meteo", 70, 2)];
      },
      readEvidence: async () => {
        evidenceStarted = true;
        return {
          status: "unavailable",
          reason: "database-not-configured",
          station: null,
          profile: null,
        };
      },
    },
  );

  await new Promise<void>((resolve) => setImmediate(resolve));
  const startedBeforeProvidersFinished = evidenceStarted;
  releaseForecasts();
  await pending;
  assert.equal(startedBeforeProvidersFinished, true);
});

test("runtime evidence reads do not run schema setup or close the shared store", async () => {
  class TrackingStore extends InMemoryPerformanceStore {
    initializeCalls = 0;
    closeCalls = 0;
    comparisonLimits: number[] = [];

    override async initialize(): Promise<void> {
      this.initializeCalls += 1;
    }

    override async close(): Promise<void> {
      this.closeCalls += 1;
    }

    override async loadCompletedComparisons(
      stationId: string,
      cohort: "06" | "18",
      limit: number,
    ) {
      this.comparisonLimits.push(limit);
      return super.loadCompletedComparisons(stationId, cohort, limit);
    }
  }

  const store = new TrackingStore();
  await store.syncStations([{
    id: "108",
    name: "서울",
    network: "ASOS",
    latitude: 37.5714,
    longitude: 126.9658,
    elevationM: 85.7,
    activeFrom: "2026-01-01",
    activeTo: null,
  }], "2026-08-13");

  const evidence = await readPerformanceEvidenceFromStore(
    store,
    createForecastLocation({ name: "서울", latitude: 37.5665, longitude: 126.978 }),
    null,
    "18",
    new Date("2026-08-13T18:20:00+09:00"),
  );

  assert.equal(evidence.status, "collecting");
  assert.equal(store.initializeCalls, 0);
  assert.equal(store.closeCalls, 0);
  assert.deepEqual(store.comparisonLimits, [60]);
});

test("next-day performance influence does not leak into later outlook horizons", async () => {
  const location = createForecastLocation({
    name: "서울",
    latitude: 37.5665,
    longitude: 126.978,
  });
  const openMeteo = snapshot("open-meteo", 80, 5);
  openMeteo.daily.push({
    ...openMeteo.daily[0],
    date: "2026-08-15",
    precipitationProbability: 100,
  });
  const kma = snapshot("kma", 50, null);
  kma.daily.push({
    ...kma.daily[0],
    date: "2026-08-15",
    precipitationProbability: 0,
  });

  const response = await readLocalForecast(
    { location, elevationM: null },
    {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async () => [openMeteo, kma],
      readEvidence: async () => ({
        status: "active",
        reason: "eligible-station",
        station: { id: "108", name: "서울", distanceKm: 1.2 },
        profile,
      }),
    },
  );

  assert.equal(response.recommendation.precipitationProbability, 68);
  assert.equal(response.outlook[1]?.precipitationProbability, 50);
});

test("the frozen capture blend and the served blend agree on one station's evidence", async () => {
  // The Prospective Benchmark scores the probability frozen at capture time
  // against the blend served to users. If those two are derived separately they
  // can drift apart while every isolated test still passes, and the benchmark
  // silently stops measuring what it claims to.
  const now = new Date("2026-08-13T18:20:00+09:00");
  const store = new InMemoryPerformanceStore();
  await store.syncStations([{
    id: "108",
    name: "서울",
    network: "ASOS",
    latitude: 37.5714,
    longitude: 126.9658,
    elevationM: 85.7,
    activeFrom: "2026-01-01",
    activeTo: null,
  }], "2026-08-13");

  // 60 completed comparisons in which open-meteo is sharp and kma is not, and
  // the adaptive blend prospectively beat equal weighting, so influence is
  // actually learned rather than trivially equal.
  const dayBefore = (date: string): string =>
    new Date(Date.parse(`${date}T00:00:00.000Z`) - 86_400_000).toISOString().slice(0, 10);
  for (let daysAgo = 60; daysAgo >= 1; daysAgo -= 1) {
    const targetDate = new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    const wet = daysAgo % 2 === 0;
    await store.saveCapture({
      stationId: "108",
      targetDate,
      cohort: "18",
      capturedAt: `${dayBefore(targetDate)}T18:00:00+09:00`,
      providers: [
        { provider: "open-meteo", probability: wet ? 90 : 10, amountMm: null },
        { provider: "kma", probability: wet ? 30 : 70, amountMm: null },
      ],
      frozenBlend: {
        adaptiveProbability: wet ? 80 : 20,
        equalProbability: 50,
        influence: { "open-meteo": 0.5, kma: 0.5 },
      },
    });
    await store.saveObservation({
      stationId: "108",
      date: targetDate,
      observedMm: wet ? 10 : 0,
      observedAt: `${targetDate}T23:59:00+09:00`,
      source: "kma-asos",
    });
  }

  const readForecasts = async () => [snapshot("open-meteo", 80, 5), snapshot("kma", 50, null)];
  const captured = await captureStationForecast({
    station: (await store.listStations())[0],
    cohort: "18",
    now,
    store,
    readForecasts,
  });
  const served = await readLocalForecast(
    {
      location: createForecastLocation({
        name: "서울",
        latitude: 37.5714,
        longitude: 126.9658,
      }),
      elevationM: 85.7,
    },
    {
      now,
      readForecasts,
      readEvidence: async (location, elevationM, cohort, at) =>
        readPerformanceEvidenceFromStore(store, location, elevationM, cohort, at),
    },
  );

  assert.equal(served.performance.status, "active", "evidence must be learning for this to bite");
  assert.notDeepEqual(
    served.effectiveInfluence,
    { "open-meteo": 0.5, kma: 0.5 },
    "influence must be learned, not equal, or agreement proves nothing",
  );
  assert.deepEqual(captured.capture?.frozenBlend.influence, served.effectiveInfluence);
  assert.equal(
    captured.capture?.frozenBlend.adaptiveProbability,
    served.recommendation.precipitationProbability,
  );
});

test("today is served on equal weighting even while the profile is active", async () => {
  const location = createForecastLocation({
    name: "서울",
    latitude: 37.5665,
    longitude: 126.978,
  });
  // Same two providers for today as for the target date, so any difference in
  // the served numbers can only come from the weighting.
  const openMeteo = snapshot("open-meteo", 80, 5);
  openMeteo.daily.unshift({ ...openMeteo.daily[0], date: "2026-08-13" });
  const kma = snapshot("kma", 50, null);
  kma.daily.unshift({ ...kma.daily[0], date: "2026-08-13" });

  const response = await readLocalForecast(
    { location, elevationM: null },
    {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async () => [openMeteo, kma],
      readEvidence: async () => ({
        status: "active",
        reason: "eligible-station",
        station: { id: "108", name: "서울", distanceKm: 1.2 },
        profile,
      }),
    },
  );

  assert.equal(response.today?.date, "2026-08-13");
  // The Recent Performance Profile scores next-day forecasts only. 68 is the
  // learned blend (0.6/0.4); 65 is the plain average. Today must be 65, or the
  // page would claim an accuracy nothing has measured for this horizon.
  assert.equal(response.recommendation.precipitationProbability, 68);
  assert.equal(response.today?.precipitationProbability, 65);
});

test("today is null rather than invented when no provider still publishes it", async () => {
  const location = createForecastLocation({
    name: "서울",
    latitude: 37.5665,
    longitude: 126.978,
  });

  const response = await readLocalForecast(
    { location, elevationM: null },
    {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async () => [snapshot("open-meteo", 80, 5)],
      readEvidence: async () => ({
        status: "unavailable",
        reason: "database-not-configured",
        station: null,
        profile: null,
      }),
    },
  );

  assert.equal(response.today, null);
  assert.equal(response.recommendation.precipitationProbability, 80);
});

test("daily contributor counts follow each date and the existing per-metric blend eligibility", async () => {
  const now = new Date("2026-08-13T18:20:00+09:00");
  const snapshots = [
    snapshot("open-meteo", 80, 0), snapshot("kma", 50, 2),
    snapshot("pirate-weather", 0, null), snapshot("weather-api", 30, null),
    snapshot("visual-crossing", 40, 4),
  ];
  for (const [i, probability, amount] of [[0, 0, 0], [1, 40, null], [4, null, 99]] as const) {
    snapshots[i].daily.unshift({ ...snapshots[i].daily[0], date: "2026-08-13",
      precipitationProbability: probability, precipitationAmount: amount });
  }
  let reads = 0;
  const forecast = await readLocalForecast({
    location: createForecastLocation({ name: "서울", latitude: 37.5665, longitude: 126.978 }), elevationM: null,
  }, {
    now,
    readForecasts: async () => { reads += 1; return snapshots; },
    readEvidence: async () => ({ status: "unavailable", reason: "database-not-configured", station: null, profile: null }),
  });
  assert.equal(reads, 1);
  assert.equal(forecast.today?.precipitationProbability, 20);
  assert.equal(forecast.today?.probabilityProviderCount, 2);
  assert.equal(forecast.today?.precipitationAmountMm, 0);
  assert.equal(forecast.today?.amountProviderCount, 1);
  assert.equal(forecast.outlook[0].probabilityProviderCount, 5);
  assert.equal(forecast.recommendation.amountProviderCount, 3);
  assert.equal(forecast.recommendation.precipitationAmountMm, 2);
});

class RecordStore extends InMemoryPerformanceStore {
  catalogReads = 0;
  liveReads = 0;
  seedReads = 0;
  override async listStations() {
    this.catalogReads++;
    return super.listStations();
  }
  override async loadCompletedComparisons(...args: Parameters<InMemoryPerformanceStore["loadCompletedComparisons"]>) {
    this.liveReads++;
    return super.loadCompletedComparisons(...args);
  }
  override async loadSeedComparisons(...args: Parameters<InMemoryPerformanceStore["loadSeedComparisons"]>) {
    this.seedReads++;
    return super.loadSeedComparisons(...args);
  }
}

async function recordStore() {
  const store = new RecordStore();
  await store.syncStations([
    { id: "108", name: "서울", network: "ASOS", latitude: 37.5714, longitude: 126.9658,
      elevationM: 85.7, activeFrom: "2026-01-01", activeTo: null },
    { id: "159", name: "부산", network: "ASOS", latitude: 35.1047, longitude: 129.032,
      elevationM: 69.6, activeFrom: "2026-01-01", activeTo: null },
  ], "2026-08-13");
  return store;
}

test("record readers share station history, preserve distance and read time, and isolate cohorts", async () => {
  const store = await recordStore();
  const first = new Date("2026-08-31T09:00:00+09:00");
  const nearby = createForecastLocation({ name: "서울", latitude: 37.5665, longitude: 126.978 });
  const further = createForecastLocation({ name: "강남", latitude: 37.5006, longitude: 127.0364 });
  const [a, b] = await Promise.all([
    readRecordEvidence(nearby, "06", first, store),
    readRecordEvidence(further, "06", first, store),
  ]);
  assert.equal(a.evidence.station?.id, "108");
  assert.equal(b.evidence.station?.id, "108");
  assert.notEqual(a.evidence.station?.distanceKm, b.evidence.station?.distanceKm);
  assert.equal(a.evidence.profile, b.evidence.profile);
  assert.deepEqual([store.catalogReads, store.liveReads, store.seedReads], [1, 1, 1]);

  const later = new Date(first.getTime() + 4 * 60_000);
  const warm = await readRecordEvidence("108", "06", later, store);
  assert.equal(warm.readAt.getTime(), first.getTime());
  assert.equal(warm.evidence.station?.distanceKm, 0);
  assert.deepEqual([store.catalogReads, store.liveReads, store.seedReads], [1, 1, 1]);
  const otherCohort = await readRecordEvidence("108", "18", later, store);
  assert.equal(otherCohort.readAt.getTime(), later.getTime());
  const otherStation = await readRecordEvidence("159", "06", later, store);
  assert.equal(otherStation.evidence.station?.id, "159");
  assert.deepEqual([store.catalogReads, store.liveReads, store.seedReads], [1, 3, 3]);
  const missing = await readRecordEvidence("none", "06", later, store);
  assert.equal(missing.evidence.reason, "no-eligible-station");
  assert.equal(missing.evidence.station, null);
});

test("record cache expires and is isolated between stores and Korean calendar days", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-08-31T09:00:00+09:00") });
  const store = await recordStore();
  const first = await readRecordEvidence("108", "06", new Date(), store);
  t.mock.timers.tick(10 * 60_000 + 1);
  const expired = await readRecordEvidence("108", "06", new Date(), store);
  assert.notEqual(expired.readAt.getTime(), first.readAt.getTime());
  assert.deepEqual([store.catalogReads, store.liveReads, store.seedReads], [2, 2, 2]);
  const separate = await recordStore();
  await readRecordEvidence("108", "06", new Date(), separate);
  assert.equal(separate.liveReads, 1);
  await readRecordEvidence("108", "06", new Date("2026-09-01T09:00:00+09:00"), store);
  assert.equal(store.liveReads, 3);
});

test("live and seed history reads start together", async () => {
  const store = await recordStore();
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  store.loadCompletedComparisons = async () => { started.push("live"); await gate; return []; };
  store.loadSeedComparisons = async () => { started.push("seed"); await gate; return []; };
  const read = readRecordEvidence("108", "06", new Date("2026-08-31T09:00:00+09:00"), store);
  await new Promise<void>((resolve) => setImmediate(resolve));
  try { assert.deepEqual(started.sort(), ["live", "seed"]); }
  finally { release(); await read; }
});

test("unavailable record stores and retired stations never invent evidence", async () => {
  const now = new Date("2026-08-31T09:00:00+09:00");
  assert.equal((await readRecordEvidence("108", "06", now, null)).evidence.reason, "database-not-configured");
  const store = await recordStore();
  store.loadSeedComparisons = async () => { throw new Error("offline"); };
  const fault = await readRecordEvidence("108", "06", now, store);
  assert.equal(fault.evidence.reason, "database-unavailable");
  assert.equal(fault.evidence.profile, null);
  const retired = await recordStore();
  await retired.syncStations([{ id: "159", name: "부산", network: "ASOS", latitude: 35.1047,
    longitude: 129.032, elevationM: 69.6, activeFrom: "2026-01-01", activeTo: null }], "2026-08-20");
  assert.equal((await readRecordEvidence("108", "06", now, retired)).evidence.reason, "no-eligible-station");
});

test("a failed record refresh reports a fault rather than a stale verdict, then recovers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-08-31T09:00:00+09:00") });
  const store = await recordStore();
  await readRecordEvidence("108", "06", new Date(), store);
  t.mock.timers.tick(10 * 60_000 + 1);
  const loadSeed = store.loadSeedComparisons.bind(store);
  store.loadSeedComparisons = async () => { throw new Error("offline"); };
  const failed = await readRecordEvidence("108", "06", new Date(), store);
  assert.equal(failed.evidence.reason, "database-unavailable");
  assert.equal(failed.evidence.profile, null);
  store.loadSeedComparisons = loadSeed;
  t.mock.timers.tick(30_001);
  assert.equal((await readRecordEvidence("108", "06", new Date(), store)).evidence.status, "collecting");
});

test("serving and capture share compared-provider eligibility without hiding unavailable rows", async () => {
  const now = new Date("2026-08-13T18:10:00+09:00");
  const station = {
    id: "108", name: "서울", network: "ASOS" as const,
    latitude: 37.5714, longitude: 126.9658, elevationM: 85.7,
    activeFrom: "2026-01-01", activeTo: null,
  };
  const location = createForecastLocation(station);
  for (const invalid of [null, -1, 101, Number.NaN, Number.POSITIVE_INFINITY]) {
    const store = new InMemoryPerformanceStore();
    await store.syncStations([station], "2026-08-13");
    const missingDay = snapshot("weather-api", 80, 2);
    missingDay.daily[0].date = "2026-08-15";
    const retired = snapshot("met-norway", 100, 100);
    retired.status.availability = "error";
    const primary = snapshot("kma", invalid, 5);
    primary.current = {
      time: now.toISOString(), temperature: 27, apparentTemperature: null,
      humidity: null, windSpeed: null, windDirection: null, precipitation: null,
      cloudCover: null, condition: "cloudy",
    };
    primary.hourly = [{
      time: now.toISOString(), temperature: 27, precipitationProbability: 20,
      windSpeed: null, humidity: null, condition: "cloudy",
    }];
    primary.daily[0].temperatureMax = 99;
    const snapshots = [
      primary,
      snapshot("visual-crossing", 100, 4),
      retired,
      snapshot("open-meteo", 0, Number.NaN),
      missingDay,
      snapshot("pirate-weather", 50, -1),
    ];
    const readForecasts = async () => snapshots;
    const captured = await captureStationForecast({ station, cohort: "18", now, store, readForecasts });
    const served = await readLocalForecast({ location, elevationM: null }, {
      now, readForecasts,
      readEvidence: () => readPerformanceEvidenceFromStore(store, location, null, "18", now),
    });
    assert.deepEqual(captured.capture?.providers, [
      { provider: "visual-crossing", probability: 100, amountMm: 4 },
      { provider: "open-meteo", probability: 0, amountMm: null },
      { provider: "pirate-weather", probability: 50, amountMm: null },
    ]);
    assert.deepEqual(served.providers.map((row) => row.id), [
      "kma", "visual-crossing", "open-meteo", "weather-api", "pirate-weather",
    ]);
    assert.deepEqual(served.providers.filter((row) => row.available).map((row) => row.id),
      captured.capture?.providers.map((row) => row.provider));
    assert.equal(served.providers.find((row) => row.id === "kma")?.probability, invalid);
    assert.equal(served.providers.find((row) => row.id === "weather-api")?.available, false);
    assert.equal(served.recommendation.precipitationProbability, captured.capture?.frozenBlend.adaptiveProbability);
    assert.deepEqual(served.effectiveInfluence, captured.capture?.frozenBlend.influence);
    assert.equal(served.recommendation.precipitationAmountMm, 4);
    assert.equal(served.recommendation.amountProviderCount, 1);
    assert.equal(served.recommendation.temperatureMax, 31, "daily weather comes from the first eligible day");
    assert.equal(served.current?.sourceName, "kma", "current weather does not depend on daily eligibility");
    assert.equal(served.hourly?.sourceName, "kma");
    assert.deepEqual(served.hourly?.entries, primary.hourly, "the ribbon stays one provider's series");
  }
});

test("all active provider adapters can contribute through both serving and capture", async () => {
  const { forecastProviders } = await import("./providers/registry.ts");
  const store = new InMemoryPerformanceStore();
  const station = {
    id: "108", name: "서울", network: "ASOS" as const,
    latitude: 37.5714, longitude: 126.9658, elevationM: null,
    activeFrom: "2026-01-01", activeTo: null,
  };
  const location = createForecastLocation(station);
  const now = new Date("2026-08-13T18:10:00+09:00");
  const readForecasts = async () => forecastProviders.map((provider) => snapshot(provider.id, 40, 0));
  const captured = await captureStationForecast({ station, cohort: "18", now, store, readForecasts });
  const served = await readLocalForecast({ location, elevationM: null }, {
    now, readForecasts,
    readEvidence: async () => ({ status: "unavailable", reason: "database-not-configured", station: null, profile: null }),
  });
  const ids = forecastProviders.map((provider) => provider.id);
  assert.deepEqual(captured.capture?.providers.map((provider) => provider.provider), ids);
  assert.deepEqual(served.providers.filter((provider) => provider.available).map((provider) => provider.id), ids);
  assert.equal(served.recommendation.amountProviderCount, ids.length);
  assert.equal(served.recommendation.precipitationAmountMm, 0);
});

test("stale snapshots cannot supply current, legacy hourly or daily forecasts", async () => {
  const now = new Date("2026-08-13T18:10:00+09:00");
  const location = createForecastLocation({ name: "서울", latitude: 37.57, longitude: 126.97 });
  const older = snapshot("open-meteo", 90, 10);
  const fresh = snapshot("kma", 10, 20);
  const current = {
    time: now.toISOString(), temperature: 25, apparentTemperature: null,
    humidity: null, windSpeed: null, windDirection: null, precipitation: null,
    cloudCover: null, condition: "clear" as const,
  };
  older.status.stale = true;
  older.status.fetchedAt = "2026-08-13T09:04:00.000Z";
  older.current = { ...current, temperature: 10 };
  fresh.current = current;
  older.hourly = [{
    time: "2026-08-13T19:00:00+09:00", temperature: 10, precipitationProbability: 90,
    windSpeed: null, humidity: null, condition: "rain",
  }];
  const read = (snapshots: ProviderSnapshot[]) => readLocalForecast({ location, elevationM: null }, {
    now,
    readForecasts: async () => snapshots,
    readEvidence: async () => ({ status: "unavailable", reason: "database-not-configured", station: null, profile: null }),
  });
  const mixed = await read([older, fresh]);
  assert.equal(mixed.recommendation.precipitationProbability, 10);
  assert.equal(mixed.recommendation.precipitationAmountMm, 20);
  assert.equal(mixed.current?.temperature, 25);
  assert.equal(mixed.hourly, null);
  assert.equal(mixed.hourlyComparison.sources[0]?.status, "stale");
  assert.equal(mixed.hourlyComparison.sources[0]?.fetchedAt, older.status.fetchedAt);

  const staleOnly = await read([older]);
  assert.equal(staleOnly.current, null);
  assert.equal(staleOnly.recommendation.precipitationProbability, null);
  assert.equal(staleOnly.today, null);
  assert.deepEqual(staleOnly.outlook, []);
});

// ---- Grades and served blocks ----

const gradeStation = { id: "108", name: "서울" };
const gradeNow = new Date("2026-12-04T10:00:00+09:00");

function failingStore(error: unknown): PerformanceStore {
  const fail = async () => { throw error; };
  return Object.assign(new InMemoryPerformanceStore(), {
    loadDailyGradingWindow: fail,
    loadHourlyGradingWindow: fail,
  });
}

test("a read fault, a missing table privilege included, makes the grades unavailable and never an empty record", async () => {
  for (const code of ["42501", "42P01", "ECONNREFUSED"]) {
    const view = await readGradesFromStore(failingStore(Object.assign(new Error("permission denied"), { code })), gradeStation, gradeNow);
    assert.equal(view.status, "unavailable", code);
    assert.equal(view.stationName, "서울");
    assert.equal(view.daily, null);
    assert.equal(view.hourly, null);
    assert.deepEqual(view.recentDays, []);
  }
});

test("an hourly read fault keeps the daily table and leaves only the hourly one unread", async () => {
  const store = new InMemoryPerformanceStore();
  store.loadHourlyGradingWindow = async () => { throw Object.assign(new Error("denied"), { code: "42501" }); };
  const view = await readGradesFromStore(store, gradeStation, gradeNow);
  assert.equal(view.status, "ready");
  assert.equal(view.daily?.status, "absent");
  assert.equal(view.hourly, null, "an unread table is null, never an absent or collecting one");
  assert.equal(view.recentDays.length, 7);
});

test("a readable store with nothing stored is ready and absent, not unavailable", async () => {
  const view = await readGradesFromStore(new InMemoryPerformanceStore(), gradeStation, gradeNow);
  assert.equal(view.status, "ready");
  assert.equal(view.daily?.status, "absent");
  assert.equal(view.hourly?.status, "absent");
  assert.equal(view.recentDays.length, 7);
  assert.ok(view.recentDays.every((day) => day.probability === null && day.wet === null));
});

test("the store windows return one station's cohort-18 captures with or without an observation", async () => {
  const store = new InMemoryPerformanceStore();
  const capture = (stationId: string, targetDate: string, cohort: "06" | "18") => ({
    stationId, targetDate, cohort, capturedAt: `${targetDate}T00:00:00+09:00`,
    providers: [], frozenBlend: { adaptiveProbability: 40, equalProbability: 40, influence: {} },
  });
  await store.saveCapture(capture("108", "2026-12-02", "18"));
  await store.saveCapture(capture("108", "2026-12-03", "18"));
  await store.saveCapture(capture("108", "2026-12-03", "06"));
  await store.saveCapture(capture("159", "2026-12-03", "18"));
  await store.saveObservation({ stationId: "108", date: "2026-12-02", observedMm: 1, observedAt: "2026-12-03T00:00:00+09:00", source: "kma-asos" });
  const rows = await store.loadDailyGradingWindow("108", "2026-12-02", "2026-12-03");
  assert.deepEqual(rows.map((row) => [row.capture.targetDate, row.observation?.observedMm ?? null]), [
    ["2026-12-02", 1], ["2026-12-03", null],
  ]);
  assert.equal((await store.loadDailyGradingWindow("108", "2026-12-03", "2026-12-03")).length, 1);
});

test("the forecast serves normally when its grades cannot be read, and carries eight blocks for both days", async () => {
  const location = createForecastLocation({ name: "서울", latitude: 37.57, longitude: 126.98 });
  const response = await readLocalForecast({ location, elevationM: null }, {
    now: new Date("2026-08-13T18:20:00+09:00"),
    readForecasts: async () => [snapshot("open-meteo", 80, 5), snapshot("kma", 50, null)],
    readEvidence: async () => ({
      status: "active", reason: "eligible-station",
      station: { id: "108", name: "서울", distanceKm: 3 }, profile,
    }),
    readGrades: async () => { throw Object.assign(new Error("permission denied"), { code: "42501" }); },
  });
  assert.equal(response.recommendation.precipitationProbability, 68);
  assert.equal(response.performance.status, "active");
  assert.equal(response.grades.status, "unavailable");
  assert.equal(response.grades.stationName, "서울");
  assert.deepEqual(response.blocks.map((day) => day.blocks.length), [8, 8]);
  assert.deepEqual(response.blocks.map((day) => day.date), ["2026-08-13", "2026-08-14"]);
});

test("without a station the grades say so, and a database that cannot be read says unavailable", async () => {
  const location = createForecastLocation({ name: "제주", latitude: 33.5, longitude: 126.5 });
  const run = (reason: "no-eligible-station" | "database-unavailable") =>
    readLocalForecast({ location, elevationM: null }, {
      now: new Date("2026-08-13T18:20:00+09:00"),
      readForecasts: async () => [snapshot("open-meteo", 80, 5)],
      readEvidence: async () => ({ status: "unavailable", reason, station: null, profile: null }),
    });
  assert.equal((await run("no-eligible-station")).grades.status, "no-station");
  assert.equal((await run("database-unavailable")).grades.status, "unavailable");
});
