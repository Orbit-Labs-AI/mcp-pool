import { isNumber } from "../base/amounts.mjs";

/** @import { Candidate, Measures, Money } from "./types.d.mts" */

const EPSILON = 1e-9;
// More running calls, for its weight, than the least busy account has. By spend alone a burst went to the account that was
// behind, and most of it into that account's rate limit.
const MAX_LEAD = 4;

function lowest(candidates, score) {
  const scored = candidates.map((candidate) => ({ candidate, score: score(candidate) }));
  const best = Math.min(...scored.map((entry) => entry.score));
  return scored.filter((entry) => Math.abs(entry.score - best) < EPSILON).map(({ candidate }) => candidate);
}

// Of its limit when that is known of all, else by what is left for its weight, else by what it spent for its weight.
/** @param {Money[]} all @returns {(money: Money, weight: number) => number} */
function usageBy(all) {
  if (!all.every(({ remaining }) => isNumber(remaining)))
    return ({ spent, reserved }, weight) => (spent + reserved) / weight;
  const left = ({ remaining, reserved }) => remaining - reserved;
  if (all.every(({ limit }) => isNumber(limit) && limit > 0))
    return (money) => (Number(money.limit) - left(money)) / Number(money.limit);
  return (money, weight) => -left(money) / weight;
}

// Those that are furthest behind in what they used ("least-spend" only), and of these the ones with the fewest running calls
// for their weight. All that remain are equally well placed.
/** @template {Candidate} T @param {T[]} candidates @param {Measures<T>} by */
export function bestOf(candidates, { strategy, calls, money }) {
  const load = ({ name, weight }) => calls(name) / weight;
  if (strategy !== "least-spend" || candidates.length < 2) return lowest(candidates, load);
  const known = new Map(candidates.map((candidate) => [candidate, money(candidate)]));
  const usage = usageBy([...known.values()]);
  const fewest = Math.min(...candidates.map(load));
  const inReach = candidates.filter((candidate) => load(candidate) < fewest + MAX_LEAD);
  return lowest(
    lowest(inReach, (candidate) => usage(/** @type {Money} */ (known.get(candidate)), candidate.weight)),
    load,
  );
}

export const totalWeight = (candidates) => candidates.reduce((sum, { weight }) => sum + weight, 0);

export function turnOf(candidates, slot) {
  let end = 0;
  for (const candidate of candidates) {
    end += candidate.weight;
    if (slot < end) return candidate;
  }
  return candidates[0];
}
