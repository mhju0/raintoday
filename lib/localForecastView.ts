import { buildForecastBlocks } from "./forecast/blocks.ts";
import { readTimeline, type TimelineReading } from "./forecast/rainWindow.ts";
import type { LocalForecastEvidence, LocalForecastResponse } from "./localForecast.ts";
import type { AnswerDayBlocks, GradesView } from "./answerView.ts";
import type { WeatherCondition } from "./types.ts";
import { evidenceProximity, type EvidenceProximity } from "./performance/stations.ts";

/**
 * The wire contract for the local forecast page.
 *
 * `LocalForecastResponse` is the server's own shape: it embeds the whole
 * Recent Performance Profile, so a client reading it navigates four levels into
 * a domain module it never imports, and has to re-express server enums as
 * display copy. This view is flat on purpose — the client reads fields.
 */

export interface LocalForecastProviderInfluence {
  id: string;
  name: string;
  probability: number | null;
  /** Effective Influence, already sorted from most to least influential. */
  influence: number;
}

export interface LocalForecastProviderScore {
  id: string;
  name: string;
  last7DaysBrier: number | null;
  windowBrier: number;
  /** Days scored in the window, so "빗나간 날" can be shown over its total. */
  windowSampleCount: number;
  misses: number;
  falseAlarms: number;
  rainyAmountMae: number | null;
  rainyAmountSampleCount: number;
}

/**
 * One provider's retrospective record, shown while seed evidence is driving the
 * blend. Carries no Brier score: archives publish no probability to score one from.
 */
export interface LocalForecastSeedScore {
  id: string;
  name: string;
  /** Days it actually rained, and how many of those the provider called dry. */
  wetDays: number;
  misses: number;
  falseAlarms: number;
  sampleCount: number;
}

export interface LocalForecastEvidenceView {
  status: LocalForecastEvidence["status"];
  reason?: LocalForecastEvidence["reason"];
  statusLabel: string;
  proximity: EvidenceProximity | null;
  /** Null when no Station Match backs this forecast yet. */
  station: { id: string; name: string; distanceKm: number } | null;
  comparisonSampleCount: number;
  /** Present only when there is nothing to score yet; already resolved copy. */
  emptyMessage: string | null;
  /** Second line for `emptyMessage`, only where one is actually true. */
  emptyDetail: string | null;
  scores: LocalForecastProviderScore[];
  /** Populated only in seed mode, where `scores` has nothing to show. */
  seedScores: LocalForecastSeedScore[];
  benchmark: {
    adaptiveBrier: number | null;
    equalBrier: number | null;
    sampleCount: number;
    status: "insufficient" | "passing" | "regression";
  } | null;
}

/**
 * The probability at which this page first tells someone to carry an umbrella.
 * Held in step with the 40% band in the hero's advice copy so the timeline
 * cannot mark rain beginning in a block the advice still calls dry.
 */
export const RAIN_ONSET_PROBABILITY = 40;

export interface LocalForecastTimelineBlock {
  /** "지금" for the block covering now, otherwise its Korean period name. */
  label: string;
  /** Short KST range, e.g. "15–18시". */
  rangeLabel: string;
  /** KST hour the block opens on — the ribbon's axis ticks. */
  startHour: number;
  /** Exclusive KST hour the block closes on. */
  endHour: number;
  /** Highest probability in the block. Null — never 0 — when no hour carries one. */
  precipMax: number | null;
  /**
   * Amount (mm) summed over the hours that publish one, from the same provider
   * as the probability series. Null — never 0 — when none do, so the mm lane
   * shows a gap rather than a fabricated dry hour.
   */
  precipSumMm: number | null;
  condition: WeatherCondition;
  /** At or above the umbrella threshold, so the ribbon marks it as rain. */
  wet: boolean;
  /** "8/19 (수)" on the first block of a new KST date; null elsewhere. */
  dayTag: string | null;
}

export interface LocalForecastTimelineView {
  blocks: LocalForecastTimelineBlock[];
  /**
   * Whose series this is. These blocks come from one provider, while the
   * headline probability is a blend of several, so the page has to attribute
   * them rather than let them read as consensus.
   */
  sourceName: string;
  /** The probability at which the ribbon starts calling a block rain. */
  threshold: number;
  /** Start and end of the rain, already derived — the page only formats it. */
  reading: TimelineReading;
}

/**
 * The spread behind tomorrow's blended amount, attributed to the providers that
 * said it. Min/max of named members — never percentile language, which n≤4
 * cannot honestly support. Null under two amount publishers or when they agree.
 */
export interface LocalForecastAmountRange {
  minMm: number;
  minName: string;
  maxMm: number;
  maxName: string;
}

/** One provider's own daily numbers beside a blended day. */
export interface LocalForecastDayMember {
  id: string;
  name: string;
  probability: number | null;
  amountMm: number | null;
}

/**
 * One day of the real-data week: the blend the response already carries for that
 * date, its named members and their spread. A date no provider published is not
 * in the list; the week is never padded to seven.
 */
export interface LocalForecastWeekDay {
  date: string;
  /** "오늘", "내일", or the weekday ("목"). */
  label: string;
  /** "12월 4일". */
  dateLabel: string;
  probability: number | null;
  probabilityProviderCount: number | null;
  amountMm: number | null;
  amountProviderCount: number;
  /** Lowest and highest provider chance; null under two numeric members. */
  probabilityRange: { min: number; max: number } | null;
  /** Lowest and highest provider amount; null under two numeric members. */
  amountRange: { min: number; max: number } | null;
  /** How the day's blend was weighted. Only tomorrow can use the performance profile. */
  weighting: "equal" | "performance" | "seed";
  members: LocalForecastDayMember[];
}

/** One provider's line in the tomorrow disclosure. */
export interface LocalForecastRecentGrade {
  id: string;
  name: string;
  state: "ranked" | "unmatched" | "none";
  brierScore: number | null;
  days: number;
  rank: number | null;
}

/**
 * Who forecast tomorrow's chance best over the last seven completed days at the
 * matched station and cohort, with every provider's grade. Display evidence only:
 * the blend's weights come from the full profile, never from this ranking.
 */
export interface LocalForecastRecentRecord {
  stationName: string;
  cohortLabel: string;
  windowStart: string;
  windowEnd: string;
  windowDays: number;
  completedDays: number;
  matchedDays: number;
  minimumMatchedDays: number;
  status: "leader" | "tie" | "insufficient" | "absent";
  leaders: { id: string; name: string }[];
  grades: LocalForecastRecentGrade[];
  /** The single leader's own forecast for tomorrow. Null on a tie or without a leader. */
  leaderForecast: { name: string; probability: number | null; amountMm: number | null; available: boolean } | null;
}

export interface LocalForecastView {
  generatedAt: string;
  locationName: string;
  targetDate: string | null;
  current: LocalForecastResponse["current"];
  /** Today's forecast, always equal-weighted. Null when nobody still publishes it. */
  today: LocalForecastResponse["today"];
  /** Which daily release this forecast belongs to, already in display form. */
  cohortLabel: string;
  recommendation: LocalForecastResponse["recommendation"];
  outlook: LocalForecastResponse["outlook"];
  /** Which evidence is driving influence, in one word for the client. `seed` is
   *  retrospective archive evidence at capped influence, not measured local skill. */
  blendMode: "learned" | "equal" | "seed";
  comparedProviderCount: number;
  /** See LocalForecastAmountRange — the 많으면/적으면 line on the tomorrow card. */
  tomorrowAmountRange: LocalForecastAmountRange | null;
  /** Time-of-day precipitation shape for the hero. Null when no provider publishes hourly. */
  timeline: LocalForecastTimelineView | null;
  hourlyComparison: LocalForecastResponse["hourlyComparison"];
  influence: LocalForecastProviderInfluence[];
  evidence: LocalForecastEvidenceView;
  /** Up to seven published days from today. */
  week: LocalForecastWeekDay[];
  /** Null without a Station Match, or for a response built before 2.8.0. */
  recentRecord: LocalForecastRecentRecord | null;
  /** 3-hour answer blocks for today and tomorrow. Absent until the server builds them; the page then shows no gauges. */
  blocks?: AnswerDayBlocks[];
  /** The 성적표. Absent or null until the server builds it; the page then says the record is still being collected. */
  grades?: GradesView | null;
}

/**
 * Copy for every reason the evidence can be missing. Exhaustive by construction:
 * adding a reason without adding copy fails to compile, rather than silently
 * falling through to the "still collecting" message — which would tell a user
 * that evidence is accumulating while the database is actually unreachable.
 */
const EMPTY_EVIDENCE_COPY: Record<LocalForecastEvidence["reason"], string> = {
  "eligible-station": "이 지역의 비교 근거를 준비하고 있습니다.",
  "insufficient-evidence": "충분한 예보와 관측이 쌓일 때까지 동일 가중치를 사용합니다.",
  "benchmark-insufficient": "적응형 방식과 동일 가중 방식을 공정하게 비교할 표본이 더 필요합니다.",
  "benchmark-regression": "적응형 예보가 동일 가중 기준보다 나빠져 가중치 반영을 잠시 멈췄습니다.",
  // Seed evidence IS being applied, so this must not read like a "still waiting"
  // message. It says where the estimate came from and that it is provisional.
  "seed-evidence": "최근 비교 기록이 부족해 과거 모델 예보와 관측을 비교한 결과를 일부 반영했습니다.",
  "no-eligible-station": "이 위치에는 비교 조건을 충족하는 관측소가 없습니다.",
  // Addressed to the visitor, not the operator. "Connect the database" told a
  // member of the public to perform an action only the operator can take.
  "database-not-configured": "채점 기록을 사용할 수 없어, 서비스를 똑같은 비중으로 평균했습니다.",
  "database-unavailable": "지역 성능 근거를 지금 불러오지 못해 동일 가중치로 예보했습니다.",
};

/**
 * The sample-size explanation is only true for the two reasons that are
 * actually about sample size. Stapling it under "no nearby station" told a user
 * on Jeju to wait for evidence that will never accumulate there.
 */
const EMPTY_EVIDENCE_DETAIL: Partial<Record<LocalForecastEvidence["reason"], string>> = {
  "insufficient-evidence": "최소 30개의 비교 가능한 익일 예보와 비 온 날·안 온 날 근거가 모두 필요합니다.",
  "benchmark-insufficient": "최소 30개의 비교 가능한 익일 예보와 비 온 날·안 온 날 근거가 모두 필요합니다.",
  "no-eligible-station": "날씨 서비스가 제공하는 예보를 같은 비중으로 보여드립니다.",
  "benchmark-regression": "다시 나아지면 자동으로 가중치 반영으로 돌아갑니다.",
  "seed-evidence": "이 지역에서 실제 비교가 쌓이면 과거 추정을 대체합니다.",
};

/** "8/19 (수)" — the divider label where the ribbon crosses into a new KST day. */
function formatDayTag(date: string): string {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${date}T12:00:00+09:00`));
}

const COHORT_LABELS: Record<LocalForecastResponse["captureCohort"], string> = {
  "06": "오전 수집 기록",
  "18": "오후 수집 기록",
};

/**
 * Compact display names for the influence bars and score table, where the full
 * provider status name ("기상청 단기예보 (KMA)") does not fit. Owned here so the
 * client carries no provider list of its own; unknown ids fall back to the name
 * the response already supplies.
 */
const PROVIDER_SHORT_NAMES: Readonly<Record<string, string>> = {
  "open-meteo": "Open-Meteo",
  kma: "기상청",
  "pirate-weather": "Pirate Weather",
  "weather-api": "WeatherAPI",
  "visual-crossing": "Visual Crossing",
};

/** The short display name every surface uses for a provider; the source name when unknown. */
export function providerDisplayName(id: string, fallback: string): string {
  return PROVIDER_SHORT_NAMES[id] ?? fallback;
}

const STATUS_LABELS: Record<LocalForecastEvidence["status"], string> = {
  active: "가중치 반영 중",
  collecting: "근거 수집 중",
  unavailable: "근거 이용 불가",
};

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function spread(values: readonly (number | null)[]): { min: number; max: number } | null {
  const numbers = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return numbers.length >= 2 ? { min: Math.min(...numbers), max: Math.max(...numbers) } : null;
}

export function forecastWeek(
  response: Pick<LocalForecastResponse, "today" | "targetDate" | "outlook">,
  blendMode: LocalForecastView["blendMode"],
): LocalForecastWeekDay[] {
  // The week starts on the response's own today, which is the day before its
  // target date, and keeps only dates a provider actually published.
  const weekStart = response.targetDate ? addDays(response.targetDate, -1) : response.today?.date ?? null;
  const weekDays = weekStart
    ? [response.today, ...response.outlook]
      .filter((day): day is NonNullable<typeof day> => day !== null && day !== undefined)
      .filter((day) => day.date >= weekStart && day.date <= addDays(weekStart, 6))
    : [];
  return Array.from(new Map(weekDays.map((day) => [day.date, day])).values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => {
      const members = (day.members ?? []).map((member) => ({
        id: member.id,
        name: providerDisplayName(member.id, member.name),
        probability: member.probability,
        amountMm: member.amountMm,
      }));
      const [, month, date] = day.date.split("-").map(Number);
      const weekday = WEEKDAYS[new Date(`${day.date}T12:00:00+09:00`).getUTCDay()];
      return {
        date: day.date,
        label: day.date === weekStart ? "오늘" : day.date === response.targetDate ? "내일" : weekday,
        dateLabel: `${month}월 ${date}일`,
        probability: day.precipitationProbability,
        probabilityProviderCount: day.probabilityProviderCount ?? null,
        amountMm: day.precipitationAmountMm,
        amountProviderCount: day.amountProviderCount,
        probabilityRange: spread(members.map((member) => member.probability)),
        // The spread beside the blend covers the blend's own amount contributors:
        // a provider with an amount but no chance is listed, never in the range.
        amountRange: spread(members.map((member) => member.probability === null ? null : member.amountMm)),
        weighting: day.date !== response.targetDate || blendMode === "equal"
          ? "equal"
          : blendMode === "seed" ? "seed" : "performance",
        members,
      };
    });
}

/** Project the server response onto the flat contract the page renders. */
export function toLocalForecastView(response: LocalForecastResponse): LocalForecastView {
  const displayName = (id: string): string =>
    PROVIDER_SHORT_NAMES[id] ??
    response.providers.find((provider) => provider.id === id)?.name ??
    id;
  const probabilities = new Map(
    response.providers.map((provider) => [provider.id as string, provider.probability]),
  );
  const profile = response.performance.profile;
  const scoreRows = profile?.providers ?? [];
  // Only shown while the seed is actually driving the blend; once live evidence
  // matures the seed is superseded and must not linger beside it as if current.
  const seedRows = response.performance.reason === "seed-evidence"
    ? (profile?.seed ?? []).filter((provider) => provider.eligible)
    : [];
  // buildForecastBlocks folds the "now"-anchored series into up to eight 3-hour
  // blocks and leaves precipMax null where no hour carried a probability, so a
  // gap in the series stays a gap here rather than becoming a confident 0%.
  const blocks = response.hourly ? buildForecastBlocks(response.hourly.entries) : [];
  const timeline: LocalForecastTimelineView | null =
    response.hourly && blocks.length > 0
      ? {
          blocks: blocks.map((block, index) => ({
            label: block.label,
            rangeLabel: block.rangeLabel,
            startHour: block.startHour,
            endHour: block.endHour,
            precipMax: block.precipMax,
            precipSumMm: block.precipSumMm,
            condition: block.condition,
            wet: block.precipMax !== null && block.precipMax >= RAIN_ONSET_PROBABILITY,
            // Tag only where the KST date actually turns over, so the ribbon
            // draws one divider rather than repeating the date on every block.
            dayTag:
              index > 0 && block.startDate !== blocks[index - 1].startDate
                ? formatDayTag(block.startDate)
                : null,
          })),
          sourceName: response.hourly.sourceName,
          threshold: RAIN_ONSET_PROBABILITY,
          reading: readTimeline(blocks, RAIN_ONSET_PROBABILITY),
        }
      : null;

  const blendMode: LocalForecastView["blendMode"] =
    response.performance.reason === "seed-evidence"
      ? "seed"
      : response.performance.status === "active"
        ? "learned"
        : "equal";
  const week = forecastWeek(response, blendMode);
  const leaderRecord = profile?.recentLeader;
  const recentRecord: LocalForecastRecentRecord | null = response.performance.station && leaderRecord
    ? (() => {
        const single = leaderRecord.status === "leader" ? leaderRecord.leaders[0] : null;
        const leaderRow = single ? response.providers.find((provider) => provider.id === single) : undefined;
        return {
          stationName: response.performance.station.name,
          cohortLabel: COHORT_LABELS[response.captureCohort],
          windowStart: leaderRecord.windowStart,
          windowEnd: leaderRecord.windowEnd,
          windowDays: leaderRecord.windowDays,
          completedDays: leaderRecord.completedDays,
          matchedDays: leaderRecord.matchedDays,
          minimumMatchedDays: leaderRecord.minimumMatchedDays,
          status: leaderRecord.status,
          leaders: leaderRecord.leaders.map((id) => ({ id, name: displayName(id) })),
          grades: leaderRecord.grades.map((grade) => ({
            id: grade.provider,
            name: displayName(grade.provider),
            state: grade.state,
            brierScore: grade.brierScore,
            days: grade.days,
            rank: grade.rank,
          })),
          leaderForecast: single
            ? {
                name: displayName(single),
                probability: leaderRow?.available ? leaderRow.probability : null,
                amountMm: leaderRow?.amountMm ?? null,
                available: Boolean(leaderRow?.available || leaderRow?.amountMm != null),
              }
            : null,
        };
      })()
    : null;

  return {
    week,
    recentRecord,
    generatedAt: response.generatedAt,
    locationName: response.location.name,
    targetDate: response.targetDate,
    current: response.current,
    today: response.today,
    cohortLabel: COHORT_LABELS[response.captureCohort],
    recommendation: response.recommendation,
    outlook: response.outlook,
    blendMode,
    comparedProviderCount: response.providers.filter((provider) => provider.available).length,
    tomorrowAmountRange: (() => {
      const rows = response.providers.filter(
        (provider): provider is typeof provider & { amountMm: number } =>
          provider.available && provider.amountMm != null,
      );
      if (rows.length < 2) return null;
      const min = rows.reduce((a, b) => (b.amountMm < a.amountMm ? b : a));
      const max = rows.reduce((a, b) => (b.amountMm > a.amountMm ? b : a));
      if (min.amountMm === max.amountMm) return null;
      return {
        minMm: min.amountMm,
        minName: displayName(min.id),
        maxMm: max.amountMm,
        maxName: displayName(max.id),
      };
    })(),
    timeline,
    hourlyComparison: response.hourlyComparison,
    influence: Object.entries(response.effectiveInfluence)
      .sort((a, b) => b[1] - a[1])
      .map(([id, influence]) => ({
        id,
        name: displayName(id),
        probability: probabilities.get(id) ?? null,
        influence,
      })),
    evidence: {
      status: response.performance.status,
      reason: response.performance.reason,
      statusLabel: response.performance.reason === "benchmark-regression" ? "성능 가중 중지" : STATUS_LABELS[response.performance.status],
      proximity: response.performance.station ? evidenceProximity(response.performance.station.distanceKm) : null,
      station: response.performance.station
        ? {
            id: response.performance.station.id,
            name: response.performance.station.name,
            distanceKm: Math.round(response.performance.station.distanceKm * 10) / 10,
          }
        : null,
      // The comparison count a user is shown is the weakest provider's, so the
      // claim holds for every row in the table rather than the best one.
      comparisonSampleCount: scoreRows.length > 0
        ? Math.min(...scoreRows.map((provider) => provider.windowSampleCount))
        : 0,
      seedScores: seedRows.map((provider) => ({
        id: provider.provider,
        name: displayName(provider.provider),
        wetDays: provider.wetDays,
        misses: provider.misses,
        falseAlarms: provider.falseAlarms,
        sampleCount: provider.sampleCount,
      })),
      // Seed rows are evidence too: showing the "still collecting" copy over a
      // populated seed table would deny the numbers printed right beside it.
      emptyMessage: scoreRows.length > 0 || seedRows.length > 0
        ? null
        : EMPTY_EVIDENCE_COPY[response.performance.reason],
      emptyDetail: scoreRows.length > 0 || seedRows.length > 0
        ? null
        : EMPTY_EVIDENCE_DETAIL[response.performance.reason] ?? null,
      scores: scoreRows.map((provider) => ({
        id: provider.provider,
        name: displayName(provider.provider),
        last7DaysBrier: provider.last7Days.brierScore,
        windowBrier: provider.brierScore,
        windowSampleCount: provider.windowSampleCount,
        misses: provider.misses,
        falseAlarms: provider.falseAlarms,
        rainyAmountMae: provider.rainyAmountMae,
        rainyAmountSampleCount: provider.rainyAmountSampleCount,
      })),
      benchmark: profile
        ? {
            adaptiveBrier: profile.prospectiveBenchmark.adaptiveBrier,
            equalBrier: profile.prospectiveBenchmark.equalBrier,
            sampleCount: profile.prospectiveBenchmark.sampleCount,
            status: profile.prospectiveBenchmark.status,
          }
        : null,
    },
  };
}
