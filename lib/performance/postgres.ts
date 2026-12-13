import type { CaptureCount, CaptureSlot } from "./coverage.ts";
import { COMPARED_PROVIDER_IDS } from "../providers/selection.ts";
import postgres from "postgres";
import { aggregateCauses, describeErrorTree } from "./errorDetail.ts";
import type {
  CaptureCohort,
  CompletedComparison,
  DailyGradingRow,
  EveningCapture,
  ForecastCapture,
  HourlyGradingPair,
  HourlyPrecipObservation,
  HourlySlot,
  MorningCapture,
  ObservationStation,
  PrecipObservation,
  SeedComparison,
} from "./types.ts";
import {
  assertSafeStationCatalogSync,
  type CaptureWriteResult,
  type PerformanceStore,
} from "./store.ts";

interface CompletedComparisonRow {
  station_id: string;
  target_date: string;
  cohort: CaptureCohort;
  captured_at: string;
  providers: ForecastCapture["providers"];
  frozen_blend: ForecastCapture["frozenBlend"];
  observation_date: string;
  observed_mm: number;
  observed_at: string;
  source: PrecipObservation["source"];
}

interface StationRow {
  id: string;
  name: string;
  network: ObservationStation["network"];
  latitude: number;
  longitude: number;
  elevation_m: number | null;
  active_from: string;
  active_to: string | null;
}

interface StationIdRow {
  id: string;
}

interface SeedComparisonRow {
  station_id: string;
  target_date: string;
  providers: SeedComparison["providers"];
  observed_mm: number;
  built_at: string;
}

interface HourlyGradingRow {
  station_id: string;
  target_date: string;
  captured_at: string;
  window_start_hour: number;
  providers: MorningCapture["providers"];
  equal_probability: number | null;
  hours: HourlyPrecipObservation["hours"];
  observed_at: string;
  source: HourlyPrecipObservation["source"];
}

interface DailyGradingRowRecord {
  station_id: string;
  target_date: string;
  cohort: CaptureCohort;
  captured_at: string;
  providers: ForecastCapture["providers"];
  frozen_blend: ForecastCapture["frozenBlend"];
  observation_date: string | null;
  observed_mm: number | string | null;
  observation_observed_at: string | null;
  source: PrecipObservation["source"] | null;
}

function hourlyPairFromRow(row: HourlyGradingRow): HourlyGradingPair {
  return {
    capture: {
      stationId: row.station_id,
      targetDate: row.target_date,
      capturedAt: isoTimestamp(row.captured_at),
      windowStartHour: row.window_start_hour,
      providers: row.providers,
      equalProbability: row.equal_probability,
    },
    observation: {
      stationId: row.station_id,
      date: row.target_date,
      hours: row.hours,
      observedAt: isoTimestamp(row.observed_at),
      source: row.source,
    },
  };
}

export interface CompletedComparisonsQuery {
  text: string;
  parameters: Array<string | number>;
}

/** Build the parameterized bounded Completed Comparison query used in production. */
export function buildCompletedComparisonsQuery(
  stationId: string,
  cohort: CaptureCohort,
  limit: number,
): CompletedComparisonsQuery {
  const providerRows = COMPARED_PROVIDER_IDS
    .map((_, index) => `($${index + 4}::text)`)
    .join(",\n          ");
  return {
    text: `
      with provider_ids (provider) as (
        values
          ${providerRows}
      ),
      recent_dates as (
        select distinct recent.target_date
        from provider_ids
        cross join lateral (
          select capture.target_date
          from performance_captures as capture
          join performance_observations as observation
            on observation.station_id = capture.station_id
            and observation.date = capture.target_date
          where capture.station_id = $1
            and capture.cohort = $2
            and capture.providers @> jsonb_build_array(
              jsonb_build_object('provider', provider_ids.provider)
            )
            and exists (
              select 1
              from jsonb_array_elements(capture.providers) as forecast(value)
              where forecast.value ->> 'provider' = provider_ids.provider
                and case
                  when jsonb_typeof(forecast.value -> 'probability') = 'number'
                  then (forecast.value ->> 'probability')::double precision between 0 and 100
                  else false
                end
            )
          order by capture.target_date desc
          limit $3
        ) as recent
      )
      select
        capture.station_id,
        capture.target_date::text,
        capture.cohort,
        capture.captured_at::text,
        capture.providers,
        capture.frozen_blend,
        observation.date::text as observation_date,
        observation.observed_mm,
        observation.observed_at::text,
        observation.source
      from performance_captures as capture
      join performance_observations as observation
        on observation.station_id = capture.station_id
        and observation.date = capture.target_date
      join recent_dates on recent_dates.target_date = capture.target_date
      where capture.station_id = $1 and capture.cohort = $2
      order by capture.target_date
    `,
    parameters: [stationId, cohort, limit, ...COMPARED_PROVIDER_IDS],
  };
}

function isoTimestamp(value: string): string {
  return new Date(value).toISOString();
}

const RETRYABLE_PRECONNECT_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
]);
const DEFAULT_CONNECTION_RETRY_DELAY_MS = 1_000;
// Bounds for walking a cause tree while classifying it. The describer in
// errorDetail.ts keeps its own copies; neither owns the other's limit.
const MAX_ERROR_TREE_DEPTH = 8;
const MAX_ERROR_TREE_NODES = 32;

type RecoverablePostgresOperation =
  // The cold-start window: every statement a cohort runs before it captures
  // anything. These are the first contact with the database, so they are the
  // ones a pre-connect flap actually meets. See #170.
  | "initialize"
  | "listStations"
  | "syncStations"
  | "saveObservation"
  | "saveCapture"
  | "saveMorningCapture"
  | "saveEveningCapture"
  | "saveHourlyObservation"
  | "loadCompletedComparisons";

export interface PostgresStatementRecoveryOptions {
  enabled: boolean;
  delayMs?: number;
  sleep?: (delayMs: number) => Promise<void>;
}

export interface PostgresPerformanceStoreOptions {
  readOnly?: boolean;
  retryConnectionFailures?: boolean;
}

/**
 * Only a socket failure proven to happen while connecting is safe to replay.
 * An AggregateError qualifies only when every non-empty leaf carries that proof.
 */
export function isRetryablePreconnectFailure(error: unknown): boolean {
  return isRetryablePreconnectFailureNode(
    error,
    new Set<AggregateError>(),
    { remaining: MAX_ERROR_TREE_NODES },
    0,
  );
}

function isRetryablePreconnectFailureNode(
  error: unknown,
  ancestors: Set<AggregateError>,
  budget: { remaining: number },
  depth: number,
): boolean {
  if (depth > MAX_ERROR_TREE_DEPTH || budget.remaining <= 0) return false;
  budget.remaining -= 1;
  if (error instanceof AggregateError) {
    if (ancestors.has(error)) return false;
    const causes = aggregateCauses(error);
    if (causes.length === 0) return false;
    const nextAncestors = new Set(ancestors).add(error);
    return causes.every((cause) => isRetryablePreconnectFailureNode(
      cause,
      nextAncestors,
      budget,
      depth + 1,
    ));
  }
  if (!(error instanceof Error)) return false;
  const candidate = error as NodeJS.ErrnoException;
  return candidate.syscall === "connect"
    && typeof candidate.code === "string"
    && RETRYABLE_PRECONNECT_CODES.has(candidate.code);
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** Retry one exact statement once, and only for a proven pre-connect socket failure. */
export async function runPostgresStatementWithRecovery<T>(
  operation: RecoverablePostgresOperation,
  statement: () => Promise<T>,
  options: PostgresStatementRecoveryOptions,
): Promise<T> {
  try {
    return await statement();
  } catch (error) {
    if (!options.enabled) throw error;
    if (!isRetryablePreconnectFailure(error)) {
      throw new Error(`PostgreSQL ${operation} failed: ${describeErrorTree(error)}`, {
        cause: error,
      });
    }
  }

  await (options.sleep ?? sleep)(options.delayMs ?? DEFAULT_CONNECTION_RETRY_DELAY_MS);
  try {
    return await statement();
  } catch (error) {
    throw new Error(
      `PostgreSQL ${operation} failed after connection retry: ${describeErrorTree(error)}`,
      { cause: error },
    );
  }
}

export class PostgresPerformanceStore implements PerformanceStore {
  readonly #sql: ReturnType<typeof postgres>;
  readonly #statementRecovery: PostgresStatementRecoveryOptions;

  constructor(connectionUrl: string, options: PostgresPerformanceStoreOptions = {}) {
    if (!connectionUrl.trim()) throw new Error("PERFORMANCE_DATABASE_URL is required");
    this.#statementRecovery = {
      enabled: options.retryConnectionFailures ?? false,
      delayMs: DEFAULT_CONNECTION_RETRY_DELAY_MS,
    };
    this.#sql = postgres(connectionUrl, {
      max: 4,
      idle_timeout: 20,
      connect_timeout: 10,
      connection: options.readOnly ? {
        statement_timeout: 15_000,
        idle_in_transaction_session_timeout: 10_000,
        default_transaction_read_only: true,
      } : {},
    });
  }

  async initialize(): Promise<void> {
    // Every statement here is `if not exists`, and a refused connection is proof
    // none of them ran, so replaying the whole schema pass is idempotent twice over.
    await runPostgresStatementWithRecovery("initialize", async () => {
      await this.#sql`
        create table if not exists performance_stations (
          id text primary key,
          name text not null,
          network text not null check (network = 'ASOS'),
          latitude double precision not null,
          longitude double precision not null,
          elevation_m double precision,
          active_from date not null,
          active_to date
        )
      `;
      await this.#sql`
        create table if not exists performance_captures (
          station_id text not null references performance_stations(id),
          target_date date not null,
          cohort text not null check (cohort in ('06', '18')),
          captured_at timestamptz not null,
          providers jsonb not null,
          frozen_blend jsonb not null,
          primary key (station_id, target_date, cohort)
        )
      `;
      await this.#sql`
        create table if not exists performance_observations (
          station_id text not null references performance_stations(id),
          date date not null,
          observed_mm double precision not null check (observed_mm >= 0),
          observed_at timestamptz not null,
          source text not null check (source = 'kma-asos'),
          primary key (station_id, date)
        )
      `;
      await this.#sql`
        create index if not exists performance_captures_station_cohort_date
        on performance_captures (station_id, cohort, target_date)
      `;
      await this.#sql`
        create index if not exists performance_captures_providers
        on performance_captures using gin (providers jsonb_path_ops)
      `;
      // Same-day forecasts from the Morning Slot. A separate table rather than a
      // third cohort: the cohort check above is never altered on an existing
      // database, a morning capture targets the day it is taken on, and its window
      // is graded against hourly observations, never the day's total.
      await this.#sql`
        create table if not exists performance_morning_captures (
          station_id text not null references performance_stations(id),
          target_date date not null,
          captured_at timestamptz not null,
          window_start_hour smallint not null check (window_start_hour between 0 and 23),
          providers jsonb not null,
          equal_probability double precision
            check (equal_probability is null or equal_probability between 0 and 100),
          primary key (station_id, target_date)
        )
      `;
      // Tomorrow's forecasts from the Evening Slot, hour by hour. Its own table: a
      // Morning Capture of the same date is keyed the same way and taken the next
      // morning, and the two are graded as separate moments.
      await this.#sql`
        create table if not exists performance_evening_captures (
          station_id text not null references performance_stations(id),
          target_date date not null,
          captured_at timestamptz not null,
          window_start_hour smallint not null check (window_start_hour between 0 and 23),
          providers jsonb not null,
          equal_probability double precision
            check (equal_probability is null or equal_probability between 0 and 100),
          primary key (station_id, target_date)
        )
      `;
      // Hourly rainfall for grading Morning and Evening Captures: one row per station and KMA
      // day, its 24 hours ending 01:00 through 24:00. A null hour is one ASOS
      // published no row for. Re-reads replace the row, as daily observations do.
      await this.#sql`
        create table if not exists performance_hourly_observations (
          station_id text not null references performance_stations(id),
          date date not null,
          hours jsonb not null check (jsonb_typeof(hours) = 'array' and jsonb_array_length(hours) = 24),
          observed_at timestamptz not null,
          source text not null check (source = 'kma-asos'),
          primary key (station_id, date)
        )
      `;
      // Retrospective seed evidence. Deliberately a separate table from
      // performance_captures: it has no cohort and no frozen blend, so it cannot be
      // read back as a prospective Capture even by a mistaken join.
      await this.#sql`
        create table if not exists performance_seed_comparisons (
          station_id text not null references performance_stations(id),
          target_date date not null,
          providers jsonb not null,
          observed_mm double precision not null check (observed_mm >= 0),
          built_at timestamptz not null,
          primary key (station_id, target_date)
        )
      `;
    }, this.#statementRecovery);
  }

  async syncStations(
    stations: readonly ObservationStation[],
    catalogDate: string,
  ): Promise<void> {
    if (stations.length === 0) return;
    // Replaying a transaction is safe only because the retry demands proof the
    // connection was never established, so the first attempt applied nothing.
    await runPostgresStatementWithRecovery("syncStations", () => this.#sql.begin(async (sql) => {
      const currentRows = await sql<StationIdRow[]>`
        select id
        from performance_stations
        where network = 'ASOS' and active_to is null
      `;
      assertSafeStationCatalogSync(new Set(currentRows.map((row) => row.id)), stations);
      const activeIds = new Set(stations.map((station) => station.id));
      for (const row of currentRows) {
        if (activeIds.has(row.id)) continue;
        await sql`
          update performance_stations
          set active_to = ${catalogDate}::date - 1
          where id = ${row.id} and active_to is null
        `;
      }
      // PostgreSQL cannot update the same conflict target twice in one INSERT.
      // Preserve input order for duplicate IDs, but send normal catalogs in one trip.
      const batches = activeIds.size === stations.length ? [stations] : stations.map((row) => [row]);
      for (const batch of batches) {
        const rows = batch.map((station) => ({
          id: station.id,
          name: station.name,
          network: station.network,
          latitude: station.latitude,
          longitude: station.longitude,
          elevation_m: station.elevationM,
          active_from: station.activeFrom,
          active_to: station.activeTo,
        }));
        await sql`
          insert into performance_stations ${sql(rows)}
          on conflict (id) do update set
            name = excluded.name,
            network = excluded.network,
            latitude = excluded.latitude,
            longitude = excluded.longitude,
            elevation_m = excluded.elevation_m,
            active_to = null
        `;
      }
    }), this.#statementRecovery);
  }

  async listStations(): Promise<ObservationStation[]> {
    const rows = await runPostgresStatementWithRecovery("listStations", () => this.#sql<StationRow[]>`
      select id, name, network, latitude, longitude, elevation_m, active_from::text, active_to::text
      from performance_stations
      order by id::integer
    `, this.#statementRecovery);
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      network: row.network,
      latitude: row.latitude,
      longitude: row.longitude,
      elevationM: row.elevation_m,
      activeFrom: row.active_from,
      activeTo: row.active_to,
    }));
  }

  async saveCapture(capture: ForecastCapture): Promise<CaptureWriteResult> {
    const stationId = capture.stationId;
    const targetDate = capture.targetDate;
    const cohort = capture.cohort;
    const capturedAt = capture.capturedAt;
    const providers = structuredClone(capture.providers);
    const frozenBlend = structuredClone(capture.frozenBlend);
    return runPostgresStatementWithRecovery("saveCapture", async () => {
      const rows = await this.#sql`
        insert into performance_captures (
          station_id, target_date, cohort, captured_at, providers, frozen_blend
        ) values (
          ${stationId}, ${targetDate}, ${cohort}, ${capturedAt},
          ${this.#sql.json(providers as unknown as postgres.JSONValue)},
          ${this.#sql.json(frozenBlend as unknown as postgres.JSONValue)}
        )
        on conflict (station_id, target_date, cohort) do nothing
        returning station_id
      `;
      return rows.length === 0 ? "existing" : "inserted";
    }, this.#statementRecovery);
  }

  async saveMorningCapture(capture: MorningCapture): Promise<CaptureWriteResult> {
    const stationId = capture.stationId;
    const targetDate = capture.targetDate;
    const capturedAt = capture.capturedAt;
    const windowStartHour = capture.windowStartHour;
    const providers = structuredClone(capture.providers);
    const equalProbability = capture.equalProbability;
    return runPostgresStatementWithRecovery("saveMorningCapture", async () => {
      const rows = await this.#sql`
        insert into performance_morning_captures (
          station_id, target_date, captured_at, window_start_hour, providers, equal_probability
        ) values (
          ${stationId}, ${targetDate}, ${capturedAt}, ${windowStartHour},
          ${this.#sql.json(providers as unknown as postgres.JSONValue)},
          ${equalProbability}
        )
        on conflict (station_id, target_date) do nothing
        returning station_id
      `;
      return rows.length === 0 ? "existing" : "inserted";
    }, this.#statementRecovery);
  }

  async saveEveningCapture(capture: EveningCapture): Promise<CaptureWriteResult> {
    const stationId = capture.stationId;
    const targetDate = capture.targetDate;
    const capturedAt = capture.capturedAt;
    const windowStartHour = capture.windowStartHour;
    const providers = structuredClone(capture.providers);
    const equalProbability = capture.equalProbability;
    return runPostgresStatementWithRecovery("saveEveningCapture", async () => {
      const rows = await this.#sql`
        insert into performance_evening_captures (
          station_id, target_date, captured_at, window_start_hour, providers, equal_probability
        ) values (
          ${stationId}, ${targetDate}, ${capturedAt}, ${windowStartHour},
          ${this.#sql.json(providers as unknown as postgres.JSONValue)},
          ${equalProbability}
        )
        on conflict (station_id, target_date) do nothing
        returning station_id
      `;
      return rows.length === 0 ? "existing" : "inserted";
    }, this.#statementRecovery);
  }

  async saveObservation(observation: PrecipObservation): Promise<void> {
    const stationId = observation.stationId;
    const date = observation.date;
    const observedMm = observation.observedMm;
    const observedAt = observation.observedAt;
    const source = observation.source;
    await runPostgresStatementWithRecovery("saveObservation", async () => {
      await this.#sql`
        insert into performance_observations (
          station_id, date, observed_mm, observed_at, source
        ) values (
          ${stationId}, ${date}, ${observedMm}, ${observedAt}, ${source}
        )
        on conflict (station_id, date) do update set
          observed_mm = excluded.observed_mm,
          observed_at = excluded.observed_at,
          source = excluded.source
      `;
    }, this.#statementRecovery);
  }

  async saveHourlyObservation(observation: HourlyPrecipObservation): Promise<void> {
    const stationId = observation.stationId;
    const date = observation.date;
    const hours = structuredClone(observation.hours);
    const observedAt = observation.observedAt;
    const source = observation.source;
    await runPostgresStatementWithRecovery("saveHourlyObservation", async () => {
      await this.#sql`
        insert into performance_hourly_observations (
          station_id, date, hours, observed_at, source
        ) values (
          ${stationId}, ${date}, ${this.#sql.json(hours as unknown as postgres.JSONValue)},
          ${observedAt}, ${source}
        )
        on conflict (station_id, date) do update set
          hours = excluded.hours,
          observed_at = excluded.observed_at,
          source = excluded.source
      `;
    }, this.#statementRecovery);
  }

  /** One row per stored target date. Never fetch the station coordinates or forecast JSON. */
  async loadCaptureCounts(slot: CaptureSlot, from: string, to: string): Promise<CaptureCount[]> {
    const sql = this.#sql;
    const daily = slot === "06" || slot === "18";
    const table = daily ? "performance_captures"
      : slot === "morning" ? "performance_morning_captures" : "performance_evening_captures";
    return sql<CaptureCount[]>`
      select target_date::text as "targetDate", count(*)::int as stations,
        to_char(min(captured_at) at time zone 'Asia/Seoul', 'YYYY-MM-DD HH24:MI') as "firstCaptureKst"
      from ${sql(table)}
      where target_date between ${from} and ${to}
        ${daily ? sql`and cohort = ${slot}` : sql``}
      group by target_date
      order by target_date
    `;
  }

  async loadCapturedStationIds(slot: CaptureCohort | HourlySlot, targetDate: string): Promise<string[]> {
    const sql = this.#sql;
    const rows = slot === "morning"
      ? await sql<{ station_id: string }[]>`
          select station_id from performance_morning_captures where target_date = ${targetDate} order by station_id`
      : slot === "evening"
        ? await sql<{ station_id: string }[]>`
            select station_id from performance_evening_captures where target_date = ${targetDate} order by station_id`
        : await sql<{ station_id: string }[]>`
            select station_id from performance_captures
            where target_date = ${targetDate} and cohort = ${slot} order by station_id`;
    return rows.map((row) => row.station_id);
  }

  async loadHourlyGradingPairs(slot: HourlySlot, from?: string): Promise<HourlyGradingPair[]> {
    // Bounded in SQL so a report over recent days does not read the whole history.
    const since = from === undefined ? this.#sql`` : this.#sql`where c.target_date >= ${from}`;
    const rows = slot === "morning"
      ? await this.#sql<HourlyGradingRow[]>`
          select c.station_id, c.target_date::text, c.captured_at::text, c.window_start_hour,
            c.providers, c.equal_probability, h.hours, h.observed_at::text, h.source
          from performance_morning_captures c
          join performance_hourly_observations h
            on h.station_id = c.station_id and h.date = c.target_date
          ${since}
          order by c.target_date, c.station_id
        `
      : await this.#sql<HourlyGradingRow[]>`
          select c.station_id, c.target_date::text, c.captured_at::text, c.window_start_hour,
            c.providers, c.equal_probability, h.hours, h.observed_at::text, h.source
          from performance_evening_captures c
          join performance_hourly_observations h
            on h.station_id = c.station_id and h.date = c.target_date
          ${since}
          order by c.target_date, c.station_id
        `;
    return rows.map(hourlyPairFromRow);
  }

  async loadHourlyGradingWindow(stationId: string, from: string, to: string): Promise<HourlyGradingPair[]> {
    const rows = await this.#sql<HourlyGradingRow[]>`
      select c.station_id, c.target_date::text, c.captured_at::text, c.window_start_hour,
        c.providers, c.equal_probability, h.hours, h.observed_at::text, h.source
      from performance_evening_captures c
      join performance_hourly_observations h
        on h.station_id = c.station_id and h.date = c.target_date
      where c.station_id = ${stationId} and c.target_date >= ${from} and c.target_date <= ${to}
      order by c.target_date
    `;
    return rows.map(hourlyPairFromRow);
  }

  async loadDailyGradingWindow(stationId: string, from: string, to: string): Promise<DailyGradingRow[]> {
    const rows = await this.#sql<DailyGradingRowRecord[]>`
      select c.station_id, c.target_date::text, c.cohort, c.captured_at::text, c.providers, c.frozen_blend,
        o.date::text as observation_date, o.observed_mm, o.observed_at::text as observation_observed_at, o.source
      from performance_captures c
      left join performance_observations o
        on o.station_id = c.station_id and o.date = c.target_date
      where c.station_id = ${stationId} and c.cohort = '18'
        and c.target_date >= ${from} and c.target_date <= ${to}
      order by c.target_date
    `;
    return rows.map((row) => ({
      capture: {
        stationId: row.station_id,
        targetDate: row.target_date,
        cohort: row.cohort,
        capturedAt: isoTimestamp(row.captured_at),
        providers: row.providers,
        frozenBlend: row.frozen_blend,
      },
      observation: row.observation_date === null
        ? null
        : {
            stationId: row.station_id,
            date: row.observation_date,
            observedMm: Number(row.observed_mm),
            observedAt: isoTimestamp(row.observation_observed_at!),
            source: row.source!,
          },
    }));
  }

  async loadCompletedComparisons(
    stationId: string,
    cohort: CaptureCohort,
    limit: number,
  ): Promise<CompletedComparison[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("invalid comparison limit");
    const query = buildCompletedComparisonsQuery(stationId, cohort, limit);
    const rows = await runPostgresStatementWithRecovery(
      "loadCompletedComparisons",
      () => this.#sql.unsafe<CompletedComparisonRow[]>(query.text, query.parameters),
      this.#statementRecovery,
    );
    return rows.map((row) => ({
      capture: {
        stationId: row.station_id,
        targetDate: row.target_date,
        cohort: row.cohort,
        capturedAt: isoTimestamp(row.captured_at),
        providers: row.providers,
        frozenBlend: row.frozen_blend,
      },
      observation: {
        stationId: row.station_id,
        date: row.observation_date,
        observedMm: row.observed_mm,
        observedAt: isoTimestamp(row.observed_at),
        source: row.source,
      },
    }));
  }

  async saveSeedComparisons(comparisons: readonly SeedComparison[]): Promise<number> {
    if (comparisons.length === 0) return 0;
    let inserted = 0;
    await this.#sql.begin(async (sql) => {
      for (const comparison of comparisons) {
        const rows = await sql`
          insert into performance_seed_comparisons (
            station_id, target_date, providers, observed_mm, built_at
          ) values (
            ${comparison.stationId}, ${comparison.targetDate},
            ${sql.json(comparison.providers as unknown as postgres.JSONValue)},
            ${comparison.observedMm}, ${comparison.builtAt}
          )
          on conflict (station_id, target_date) do nothing
          returning station_id
        `;
        if (rows.length > 0) inserted += 1;
      }
    });
    return inserted;
  }

  async loadSeedComparisons(stationId: string, limit: number): Promise<SeedComparison[]> {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("invalid comparison limit");
    const rows = await this.#sql<SeedComparisonRow[]>`
      select station_id, target_date::text, providers, observed_mm, built_at::text
      from performance_seed_comparisons as seed
      where station_id = ${stationId}
      order by seed.target_date desc
      limit ${limit}
    `;
    return rows
      .map((row) => ({
        stationId: row.station_id,
        targetDate: row.target_date,
        providers: row.providers,
        observedMm: row.observed_mm,
        builtAt: isoTimestamp(row.built_at),
      }))
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate));
  }

  async close(): Promise<void> {
    await this.#sql.end({ timeout: 5 });
  }
}
