import { COMPARED_PROVIDER_IDS } from "../providers/selection.ts";
import type { PrecipProviderId } from "./types.ts";

/** Compare two same-size provider sets by registry position, first difference wins. */
function earlierInRegistry(a: readonly PrecipProviderId[], b: readonly PrecipProviderId[]): boolean {
  const order = (provider: PrecipProviderId) => (COMPARED_PROVIDER_IDS as readonly PrecipProviderId[]).indexOf(provider);
  for (let index = 0; index < a.length; index++) {
    if (order(a[index]) !== order(b[index])) return order(a[index]) < order(b[index]);
  }
  return false;
}

/**
 * Choose the providers a ranking compares, among every subset of two or more
 * candidates that share enough days: the most providers, then the most shared days,
 * then registry order (DECISIONS 2026-12-02).
 *
 * Exhaustive on purpose (at most 2^5 subsets): a greedy drop of the sparsest
 * provider cannot tell equally covered providers apart, and can discard a pair that
 * shares enough days while keeping one that does not. A provider is never left out
 * for scoring badly; scores are not consulted. `candidates` is in registry order and
 * `sharedDays` counts the days every provider of a subset covers.
 */
export function chooseRankedSet(
  candidates: readonly PrecipProviderId[],
  sharedDays: (subset: readonly PrecipProviderId[]) => number,
  minimumDays: number,
): { providers: PrecipProviderId[]; days: number } {
  let ranked: PrecipProviderId[] = [];
  let rankedDays = 0;
  for (let mask = 1; mask < 1 << candidates.length; mask++) {
    const subset = candidates.filter((_, index) => mask & (1 << index));
    if (subset.length < 2) continue;
    const count = sharedDays(subset);
    if (count < minimumDays) continue;
    const better = subset.length > ranked.length ||
      (subset.length === ranked.length && count > rankedDays) ||
      (subset.length === ranked.length && count === rankedDays && earlierInRegistry(subset, ranked));
    if (better) {
      ranked = subset;
      rankedDays = count;
    }
  }
  return { providers: ranked, days: rankedDays };
}
