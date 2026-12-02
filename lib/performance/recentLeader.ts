import { COMPARED_PROVIDER_IDS } from "../providers/selection.ts";
import type { ForecastCapture, PrecipObservation, PrecipProviderId } from "./types.ts";

/**
 * Fewest matched days on which a recent leader may be named: a majority of the
 * seven-day report window. Below it, one wet day decides the order, so the page
 * names no leader. See docs/DECISIONS.md 2026-12-02.
 */
export const RECENT_LEADER_MIN_MATCHED_DAYS = 4;

export type RecentGradeState =
  /** Scored on exactly the matched days the ranking uses. */
  | "ranked"
  /** Scored, but on days that do not line up with the ranked set. Never ranked. */
  | "unmatched"
  /** No scored day in the window. */
  | "none";

export interface RecentProviderGrade {
  provider: PrecipProviderId;
  state: RecentGradeState;
  /** Mean Brier over `days`; null for `none`. Lower is better. */
  brierScore: number | null;
  /** Days behind `brierScore`: the matched days when ranked, the provider's own otherwise. */
  days: number;
  /** Competition rank (1, 1, 3) among ranked providers; null otherwise. */
  rank: number | null;
}

export interface RecentProbabilityLeader {
  /** First and last target dates the window can hold, inclusive (KST). */
  windowStart: string;
  windowEnd: string;
  windowDays: number;
  /** Completed comparisons (capture + observation) inside the window. */
  completedDays: number;
  /** Days every ranked provider was scored on. */
  matchedDays: number;
  minimumMatchedDays: number;
  status:
    /** One provider has the lowest score on the matched days. */
    | "leader"
    /** Two or more share the lowest score after rounding. */
    | "tie"
    /** Some evidence, but too few matched days or fewer than two providers. */
    | "insufficient"
    /** No completed comparison in the window. */
    | "absent";
  /** The leader, or every provider sharing first place on a tie; empty otherwise. */
  leaders: PrecipProviderId[];
  grades: RecentProviderGrade[];
}

interface CompletedDay {
  targetDate: string;
  capturedAt: string;
  wet: boolean;
  probabilities: Map<PrecipProviderId, number>;
}

function koreanDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function validProbability(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= 0 && value <= 100;
}

function meanBrier(days: readonly CompletedDay[], provider: PrecipProviderId): number | null {
  if (days.length === 0) return null;
  const total = days.reduce((sum, day) => sum + (day.probabilities.get(provider)! / 100 - (day.wet ? 1 : 0)) ** 2, 0);
  return Math.round((total / days.length) * 10_000) / 10_000;
}

/**
 * Who forecast tomorrow's chance of rain best over the last seven completed days
 * at one station and cohort, scored only on days every ranked provider forecast.
 *
 * Prospective captures only: Seed Comparisons carry no probability. Per-provider
 * scores over each provider's own days are not comparable, so a provider whose
 * days do not line up is listed but never ranked, and a ranking needs at least
 * two providers on `RECENT_LEADER_MIN_MATCHED_DAYS` shared days. Scores are
 * compared at the four decimals they are shown with, so equal printed scores
 * are a tie rather than a leader decided by an invisible digit.
 */
export function recentProbabilityLeader(input: {
  stationId: string;
  cohort: ForecastCapture["cohort"];
  captures: readonly ForecastCapture[];
  observations: readonly PrecipObservation[];
  asOf: Date;
  windowDays: number;
  rainThresholdMm: number;
  minimumMatchedDays?: number;
}): RecentProbabilityLeader {
  const minimumMatchedDays = input.minimumMatchedDays ?? RECENT_LEADER_MIN_MATCHED_DAYS;
  const today = koreanDate(input.asOf);
  // A target day completes after it ends, so yesterday is the newest one possible.
  const windowEnd = shiftDate(today, -1);
  const windowStart = shiftDate(today, -input.windowDays);
  const observed = new Map(
    input.observations
      .filter((observation) => observation.stationId === input.stationId && Number.isFinite(observation.observedMm))
      .map((observation) => [observation.date, observation]),
  );
  const byDate = new Map<string, CompletedDay>();
  for (const capture of input.captures) {
    if (capture.stationId !== input.stationId || capture.cohort !== input.cohort) continue;
    if (capture.targetDate < windowStart || capture.targetDate > windowEnd) continue;
    const observation = observed.get(capture.targetDate);
    if (!observation) continue;
    // Captures are immutable and one per day; should two exist, the earlier is the
    // one that was frozen first and the only one a later run could not have seen.
    const existing = byDate.get(capture.targetDate);
    if (existing && existing.capturedAt <= capture.capturedAt) continue;
    byDate.set(capture.targetDate, {
      targetDate: capture.targetDate,
      capturedAt: capture.capturedAt,
      wet: observation.observedMm >= input.rainThresholdMm,
      probabilities: new Map(
        capture.providers.flatMap((forecast) =>
          validProbability(forecast.probability) ? [[forecast.provider, forecast.probability] as const] : []),
      ),
    });
  }
  const days = Array.from(byDate.values()).sort((a, b) => a.targetDate.localeCompare(b.targetDate));
  const daysOf = (provider: PrecipProviderId) => days.filter((day) => day.probabilities.has(provider));

  // Start from every compared provider with enough days of its own, then drop the
  // provider with the fewest days until the shared set is large enough. Dropping
  // the sparsest provider keeps the most days; it never drops a provider for
  // scoring badly.
  let ranked: PrecipProviderId[] = COMPARED_PROVIDER_IDS.filter(
    (provider) => daysOf(provider).length >= minimumMatchedDays,
  );
  const shared = (providers: readonly PrecipProviderId[]) =>
    days.filter((day) => providers.every((provider) => day.probabilities.has(provider)));
  while (ranked.length > 2 && shared(ranked).length < minimumMatchedDays) {
    const fewest = ranked.reduce((worst, provider) =>
      daysOf(provider).length < daysOf(worst).length ? provider : worst);
    ranked = ranked.filter((provider) => provider !== fewest);
  }
  const matched = ranked.length >= 2 ? shared(ranked) : [];
  const ranking = matched.length >= minimumMatchedDays;
  const rankedSet = new Set(ranking ? ranked : []);

  const scores = new Map(Array.from(rankedSet, (provider) => [provider, meanBrier(matched, provider)!]));
  const grades: RecentProviderGrade[] = COMPARED_PROVIDER_IDS.map((provider) => {
    if (rankedSet.has(provider)) {
      const score = scores.get(provider)!;
      return {
        provider,
        state: "ranked",
        brierScore: score,
        days: matched.length,
        rank: 1 + Array.from(scores.values()).filter((other) => other < score).length,
      };
    }
    const own = daysOf(provider);
    return {
      provider,
      state: own.length > 0 ? "unmatched" : "none",
      brierScore: meanBrier(own, provider),
      days: own.length,
      rank: null,
    };
  });
  grades.sort((a, b) =>
    (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
    (a.state === "none" ? 1 : 0) - (b.state === "none" ? 1 : 0));

  const leaders = grades.filter((grade) => grade.rank === 1).map((grade) => grade.provider);
  return {
    windowStart,
    windowEnd,
    windowDays: input.windowDays,
    completedDays: days.length,
    matchedDays: ranking ? matched.length : 0,
    minimumMatchedDays,
    status: days.length === 0 ? "absent" : !ranking ? "insufficient" : leaders.length === 1 ? "leader" : "tie",
    leaders,
    grades,
  };
}
