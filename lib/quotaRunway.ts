import { DAILY_CAPTURE_SLOT_MINUTES } from "./performance/cli.ts";

/**
 * Whether a metered provider quota still covers the rest of its billing period.
 *
 * Pirate Weather is the only upstream with a hard monthly ceiling low enough to
 * reach: 10,000 calls against a scheduled pipeline that spends two calls per
 * station per day. A plain "warn under N left" threshold cannot express that,
 * because the same number is comfortable on the last day of a period and fatal
 * on the first. What matters is runway — does what is left cover the burn still
 * to come, with something held back for visitors.
 *
 * Held back deliberately: the pipeline is background work and a visitor is the
 * product, so the reserve exists to make the check fire while there is still
 * time to act, rather than once the served forecast has already lost a source.
 */

export interface QuotaRunwayInput {
  /** Calls left in the current period, from the provider's own header. */
  readonly remaining: number;
  /** Seconds until the period resets, from the provider's own header. */
  readonly resetSeconds: number;
  /** Time the provider headers were received. */
  readonly observedAt: Date;
  /** Expected calls for one scheduled station roster. */
  readonly callsPerCohort: number;
  /** Calls held back for visitor traffic on top of the projected burn. */
  readonly reserve: number;
}

export interface QuotaRunway {
  readonly ok: boolean;
  readonly remaining: number;
  /** Projected pipeline burn for the rest of the period, plus the reserve. */
  readonly needed: number;
  readonly daysLeft: number;
  readonly scheduledCohorts: number;
  /** How far short the remaining quota falls; 0 when ok. */
  readonly shortfall: number;
}

const SECONDS_PER_DAY = 86_400;

function requireFiniteAtLeastZero(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0`);
  }
  return value;
}

export function evaluateQuotaRunway(input: QuotaRunwayInput): QuotaRunway {
  const remaining = requireFiniteAtLeastZero(input.remaining, "remaining");
  const resetSeconds = requireFiniteAtLeastZero(input.resetSeconds, "resetSeconds");
  const callsPerCohort = requireFiniteAtLeastZero(input.callsPerCohort, "callsPerCohort");
  const observedAt = requireFiniteAtLeastZero(input.observedAt.getTime(), "observedAt") / 1000;
  const reserve = requireFiniteAtLeastZero(input.reserve, "reserve");

  const daysLeft = resetSeconds / SECONDS_PER_DAY;
  const kstStart = observedAt + 9 * 3600;
  const kstReset = kstStart + resetSeconds;
  // Count nominal slots in [header receipt, reset). A slot at the reset is
  // billed to the next period. GitHub's late starts and retries are not known here.
  const scheduledCohorts = Object.values(DAILY_CAPTURE_SLOT_MINUTES).reduce((count, minute) => {
    const slot = minute * 60;
    return count + Math.ceil((kstReset - slot) / SECONDS_PER_DAY)
      - Math.ceil((kstStart - slot) / SECONDS_PER_DAY);
  }, 0);
  const needed = scheduledCohorts * callsPerCohort + reserve;

  return {
    ok: remaining >= needed,
    remaining,
    needed,
    daysLeft,
    scheduledCohorts,
    shortfall: Math.max(0, needed - remaining),
  };
}
