import { shownPercent, UMBRELLA_SMALL } from "../forecast/chance.ts";
import type { GradeRecentDay, GradeRow, GradesView, GradeTable } from "../answerView.ts";
import { COMPARED_PROVIDER_IDS } from "../providers/selection.ts";
import {
  BLOCK_STARTS,
  blockChance,
  HOURLY_BLEND_PROVIDER_IDS,
  hoursByIndex,
  hourStampOf,
  observedBlocks,
} from "./hourlyAmount.ts";
import { DEFAULT_PERFORMANCE_POLICY } from "./performance.ts";
import { chooseRankedSet } from "./rankedSet.ts";
import type { DailyGradingRow, HourlyGradingPair, PrecipProviderId } from "./types.ts";

/**
 * One grade for days and for 3-hour blocks (docs/DECISIONS.md 2026-12-04): the same
 * score, the same matched-set ranking and the same gate. Pure; the store reads and
 * the page are elsewhere. Grades are display evidence and never enter the blend's
 * weights.
 */

/** The last 30 completed target dates at the matched station. */
export const GRADE_WINDOW_DAYS = 30;
/** A ranking needs the matched set to cover a majority of the window. */
export const GRADE_MINIMUM_MATCHED_DAYS = 16;
/** A ranking also needs this many rainy days in the matched set, so a dry spell cannot crown anyone. */
export const GRADE_MINIMUM_WET_DAYS = 3;
/** A chance at or above this line counts as "it will rain" (the 작은 우산 level). */
function callsForRain(chance: number): boolean {
  const printed = shownPercent(chance);
  return printed !== null && printed >= UMBRELLA_SMALL;
}
const RECENT_DAYS = 7;

/** One graded unit: a day or a block, with each provider's chance for it. */
export interface GradedUnit {
  /** KST target date the unit belongs to. */
  day: string;
  wet: boolean;
  chances: Partial<Record<PrecipProviderId, number>>;
}

export interface UnitScore {
  units: number;
  wetUnits: number;
  /** Mean squared error of the chance as a fraction; lower is better. Null with no unit. */
  brier: number | null;
  /** 0 to 100, or null when the set has no wet or no dry unit. */
  score: number | null;
  /** Percent of wet units given a chance at the line or above; null with no wet unit. */
  caughtPct: number | null;
  /** Percent of dry units given a chance at the line or above; null with no dry unit. */
  needlessPct: number | null;
}

/**
 * `round(100 × (1 − Brier / (w × (1 − w))))` clamped to 0 to 100, where `w` is the wet
 * share of the same set. 0 is no better than always saying the usual chance of rain.
 */
export function gradeScore(brier: number, wetShare: number): number | null {
  const reference = wetShare * (1 - wetShare);
  if (!(reference > 0)) return null;
  return Math.min(100, Math.max(0, Math.round(100 * (1 - brier / reference))));
}

/** Score one provider's chances over a set of units, on that set's own wet share. */
export function scoreUnits(rows: readonly { wet: boolean; chance: number }[]): UnitScore {
  const wet = rows.filter((row) => row.wet);
  const dry = rows.length - wet.length;
  const brier = rows.length === 0
    ? null
    : rows.reduce((sum, row) => sum + (row.chance / 100 - (row.wet ? 1 : 0)) ** 2, 0) / rows.length;
  const percent = (count: number, total: number) => (total === 0 ? null : Math.round((100 * count) / total));
  return {
    units: rows.length,
    wetUnits: wet.length,
    brier,
    score: brier === null || wet.length === 0 || dry === 0 ? null : gradeScore(brier, wet.length / rows.length),
    caughtPct: percent(wet.filter((row) => callsForRain(row.chance)).length, wet.length),
    needlessPct: percent(rows.filter((row) => !row.wet && callsForRain(row.chance)).length, dry),
  };
}

function validChance(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value) && value >= 0 && value <= 100;
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function koreanDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Daily units: next-day captures (cohort 18) against the station's daily rain. One
 * capture per date, the earliest, as captures are immutable and a later one could
 * have seen more. A date without an observation is not graded.
 */
export function dailyUnits(
  rows: readonly DailyGradingRow[],
  windowStart: string,
  windowEnd: string,
): GradedUnit[] {
  const earliest = new Map<string, DailyGradingRow>();
  for (const row of rows) {
    const { capture, observation } = row;
    if (capture.cohort !== "18" || capture.targetDate < windowStart || capture.targetDate > windowEnd) continue;
    if (!observation || !Number.isFinite(observation.observedMm)) continue;
    const existing = earliest.get(capture.targetDate);
    if (!existing || capture.capturedAt < existing.capture.capturedAt) earliest.set(capture.targetDate, row);
  }
  return Array.from(earliest.values())
    .sort((a, b) => a.capture.targetDate.localeCompare(b.capture.targetDate))
    .map(({ capture, observation }) => ({
      day: capture.targetDate,
      wet: observation!.observedMm >= DEFAULT_PERFORMANCE_POLICY.rainThresholdMm,
      chances: Object.fromEntries(
        capture.providers.flatMap((forecast) =>
          validChance(forecast.probability) ? [[forecast.provider, forecast.probability]] : []),
      ),
    }));
}

/**
 * Block units: Evening Captures against hourly ASOS rain. A provider's chance for a
 * block is read through the same `blockChance` serving uses; a block it does not
 * fully cover is not graded for it. Blocks that rule b excludes are dropped for every
 * provider. Pirate Weather has no stored hourly series and is not graded.
 */
export function blockUnits(
  pairs: readonly HourlyGradingPair[],
  windowStart: string,
  windowEnd: string,
): GradedUnit[] {
  const units: GradedUnit[] = [];
  for (const { capture, observation } of pairs) {
    if (observation.stationId !== capture.stationId || observation.date !== capture.targetDate) continue;
    if (capture.targetDate < windowStart || capture.targetDate > windowEnd) continue;
    const forecasts = HOURLY_BLEND_PROVIDER_IDS.flatMap((provider) => {
      const forecast = capture.providers.find((row) => row.provider === provider);
      return forecast ? [{ provider, byIndex: hoursByIndex(forecast.hours, capture.targetDate, hourStampOf(provider)) }] : [];
    });
    observedBlocks(observation).forEach((block, index) => {
      if (block.excluded) return;
      const chances: GradedUnit["chances"] = {};
      for (const { provider, byIndex } of forecasts) {
        const chance = blockChance(byIndex, BLOCK_STARTS[index]);
        if (chance !== null) chances[provider] = chance;
      }
      if (Object.keys(chances).length > 0) units.push({ day: capture.targetDate, wet: block.wet, chances });
    });
  }
  return units;
}

/**
 * Grade one table. The ranked set is the one 2026-12-02 describes; providers are then
 * compared only on units every ranked provider graded. A day is shared when every
 * ranked provider graded a unit of it together, so a block-day no two providers
 * covered at once cannot pad the day count.
 */
export function gradeTable(
  unit: GradeTable["unit"],
  units: readonly GradedUnit[],
  nameOf: (id: string) => string,
  minimumMatchedDays = GRADE_MINIMUM_MATCHED_DAYS,
  minimumWetDays = GRADE_MINIMUM_WET_DAYS,
): GradeTable {
  const providers = COMPARED_PROVIDER_IDS as readonly PrecipProviderId[];
  const own = (provider: PrecipProviderId) => units.filter((row) => row.chances[provider] !== undefined);
  const ownDays = (provider: PrecipProviderId) => new Set(own(provider).map((row) => row.day)).size;
  const joint = (subset: readonly PrecipProviderId[]) =>
    units.filter((row) => subset.every((provider) => row.chances[provider] !== undefined));
  const sharedDays = (subset: readonly PrecipProviderId[]) => new Set(joint(subset).map((row) => row.day)).size;

  const gate = chooseRankedSet(
    providers.filter((provider) => ownDays(provider) >= minimumMatchedDays),
    sharedDays,
    minimumMatchedDays,
  );
  // With no set that clears the bar, report the day count of the set that would be
  // ranked once the bar is cleared, so "x of 16 days" tells the truth about progress.
  const progress = gate.providers.length >= 2
    ? gate
    : chooseRankedSet(providers.filter((provider) => ownDays(provider) >= 1), sharedDays, 1);
  const rankedSet = progress.providers;
  const matched = rankedSet.length >= 2 ? joint(rankedSet) : [];
  const matchedDays = new Set(matched.map((row) => row.day)).size;
  const wetUnits = matched.filter((row) => row.wet).length;
  // A day is rainy when any of its units was wet: for blocks, a day with a wet block.
  const wetDays = new Set(matched.filter((row) => row.wet).map((row) => row.day)).size;
  const open = gate.providers.length >= 2 && wetDays >= minimumWetDays && wetUnits < matched.length;

  const scores = new Map<PrecipProviderId, UnitScore>(
    open
      ? rankedSet.map((provider) =>
          [provider, scoreUnits(matched.map((row) => ({ wet: row.wet, chance: row.chances[provider]! })))] as const)
      : [],
  );
  const rankOf = (provider: PrecipProviderId): number | null => {
    const score = scores.get(provider)?.score;
    if (score === null || score === undefined) return null;
    return 1 + Array.from(scores.values()).filter((other) => (other.score ?? -1) > score).length;
  };

  const rows: GradeRow[] = providers.map((provider) => {
    const score = scores.get(provider);
    if (score) {
      return {
        id: provider,
        name: nameOf(provider),
        state: "ranked",
        score: score.score,
        rank: rankOf(provider),
        caughtPct: score.caughtPct,
        needlessPct: score.needlessPct,
        units: matched.length,
      };
    }
    const ownUnits = own(provider).length;
    return {
      id: provider,
      name: nameOf(provider),
      state: ownUnits > 0 ? "unmatched" : "none",
      score: null,
      rank: null,
      caughtPct: null,
      needlessPct: null,
      units: ownUnits,
    };
  });
  // By rank, then registry order; providers with nothing graded last.
  rows.sort((a, b) =>
    (a.rank ?? Infinity) - (b.rank ?? Infinity) || (a.state === "none" ? 1 : 0) - (b.state === "none" ? 1 : 0));

  const leaders = rows.filter((row) => row.rank === 1);
  return {
    unit,
    status: units.length === 0 ? "absent" : !open ? "insufficient" : leaders.length === 1 ? "ranked" : "tie",
    matchedDays,
    units: matched.length,
    wetUnits,
    rows,
  };
}

/** The last seven target dates up to `asOf`, oldest first, with what was served and what fell. */
function recentDays(rows: readonly DailyGradingRow[], asOf: string): GradeRecentDay[] {
  const earliest = new Map<string, DailyGradingRow>();
  for (const row of rows) {
    if (row.capture.cohort !== "18") continue;
    const existing = earliest.get(row.capture.targetDate);
    if (!existing || row.capture.capturedAt < existing.capture.capturedAt) earliest.set(row.capture.targetDate, row);
  }
  return Array.from({ length: RECENT_DAYS }, (_, index) => {
    const date = shiftDate(asOf, index - (RECENT_DAYS - 1));
    const row = earliest.get(date);
    // `adaptiveProbability` is the blend the page showed when the capture froze: the
    // capture path calls `blendPrecipitation` with the same profile the serving path
    // uses, and that call falls back to equal weights itself when the profile is not
    // earning influence. The equal probability only fills a capture that lacks it.
    const served = row?.capture.frozenBlend.adaptiveProbability;
    const fallback = row?.capture.frozenBlend.equalProbability;
    const probability = validChance(served) ? served : validChance(fallback) ? fallback : null;
    const observed = row?.observation?.observedMm;
    return {
      date,
      probability,
      wet: observed !== undefined && Number.isFinite(observed)
        ? observed >= DEFAULT_PERFORMANCE_POLICY.rainThresholdMm
        : null,
    };
  });
}

export interface GradesInput {
  station: { id: string; name: string };
  now: Date;
  /** Cohort-18 captures with their daily observation, for the window. */
  daily: readonly DailyGradingRow[];
  /** Evening Captures with the station's hourly rain, for the window; null when they could not be read. */
  hourly: readonly HourlyGradingPair[] | null;
  /** Short display name of a provider; the id when omitted. */
  nameOf?: (id: string) => string;
}

/** The first date of the 30-day window and its last: yesterday, the newest completed day. */
export function gradeWindow(now: Date): { start: string; end: string } {
  const end = shiftDate(koreanDate(now), -1);
  return { start: shiftDate(end, -(GRADE_WINDOW_DAYS - 1)), end };
}

export function buildGradesView(input: GradesInput): GradesView {
  const nameOf = input.nameOf ?? ((id: string) => id);
  const { start, end } = gradeWindow(input.now);
  const daily = gradeTable("day", dailyUnits(input.daily, start, end), nameOf);
  const hourly = input.hourly === null ? null : gradeTable("block", blockUnits(input.hourly, start, end), nameOf);
  const top = daily.status === "ranked" ? daily.rows[0] : null;
  return {
    status: "ready",
    stationName: input.station.name,
    asOf: end,
    windowDays: GRADE_WINDOW_DAYS,
    minimumMatchedDays: GRADE_MINIMUM_MATCHED_DAYS,
    minimumWetDays: GRADE_MINIMUM_WET_DAYS,
    daily,
    hourly,
    leader: top ? { id: top.id, name: top.name } : null,
    recentDays: recentDays(input.daily, end),
  };
}

/** No eligible Observation Station near the place. */
export function noStationGrades(): GradesView {
  return unavailableView("no-station", null);
}

/** The records could not be read. Never shown as dry days or as no rain. */
export function unavailableGrades(stationName: string | null = null): GradesView {
  return unavailableView("unavailable", stationName);
}

function unavailableView(status: "no-station" | "unavailable", stationName: string | null): GradesView {
  return {
    status,
    stationName,
    asOf: null,
    windowDays: GRADE_WINDOW_DAYS,
    minimumMatchedDays: GRADE_MINIMUM_MATCHED_DAYS,
    minimumWetDays: GRADE_MINIMUM_WET_DAYS,
    daily: null,
    hourly: null,
    leader: null,
    recentDays: [],
  };
}

export interface BlockReplayRow extends UnitScore {
  provider: PrecipProviderId | "equal-blend";
}

export interface BlockReplay {
  /** Station-days with captures and hourly rain, and their eight blocks each. */
  stationDays: number;
  totalBlocks: number;
  excludedBlocks: number;
  /** Blocks with an hour ASOS published no row for; counted as 0 mm, like any other blank. */
  blocksWithMissingHourRow: number;
  gradedBlocks: number;
  /** Each provider on the blocks it graded, with its own wet share. */
  providers: BlockReplayRow[];
  /** The mean of the four providers' chances, on the blocks all four graded. */
  equalBlend: BlockReplayRow;
}

/**
 * The whole stored record, pooled across stations, through the same builders as the
 * page. Read-only replay for `performance:hourly-grades`.
 */
export function replayBlockGrades(pairs: readonly HourlyGradingPair[]): BlockReplay {
  const valid = pairs.filter(({ capture, observation }) =>
    observation.stationId === capture.stationId && observation.date === capture.targetDate);
  const observed = valid.flatMap(({ observation }) => observedBlocks(observation));
  const units = blockUnits(valid, "0000-00-00", "9999-99-99");
  const providers: BlockReplayRow[] = HOURLY_BLEND_PROVIDER_IDS.map((provider) => ({
    provider,
    ...scoreUnits(units.flatMap((row) => row.chances[provider] === undefined ? [] : [{ wet: row.wet, chance: row.chances[provider] }])),
  }));
  const all = units.filter((row) => HOURLY_BLEND_PROVIDER_IDS.every((provider) => row.chances[provider] !== undefined));
  return {
    stationDays: valid.length,
    totalBlocks: observed.length,
    excludedBlocks: observed.filter((block) => block.excluded).length,
    blocksWithMissingHourRow: observed.filter((block) => block.missingHourRow).length,
    gradedBlocks: observed.filter((block) => !block.excluded).length,
    providers,
    equalBlend: {
      provider: "equal-blend",
      ...scoreUnits(all.map((row) => ({
        wet: row.wet,
        chance: HOURLY_BLEND_PROVIDER_IDS.reduce((sum, provider) => sum + row.chances[provider]!, 0) /
          HOURLY_BLEND_PROVIDER_IDS.length,
      }))),
    },
  };
}
