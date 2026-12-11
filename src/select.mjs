// Account selection strategies.
const EMPTY_SPEND = { effectiveSpend: 0, inFlightSpend: 0, remaining: null, limit: null };
const EPSILON = 1e-9;

function weightOf(account) {
  return Math.max(1, account.weight || 1);
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Scores accounts for least-spend (lower is better): utilization when every account has a known
 * balance and limit, weighted remaining balance when every account has a balance, otherwise
 * weighted cumulative spend. In-flight reservations count as already spent.
 */
function spendScorer(statsList) {
  const allHaveRemaining = statsList.every(({ st }) => isFiniteNumber(st.remaining));
  const allHaveLimit = allHaveRemaining && statsList.every(({ st }) => isFiniteNumber(st.limit) && st.limit > 0);
  const effectiveRemaining = (st) => st.remaining - (st.inFlightSpend || 0);
  if (allHaveLimit) {
    return ({ st }) => (st.limit - effectiveRemaining(st)) / st.limit;
  }
  if (allHaveRemaining) {
    return ({ st, weight }) => -effectiveRemaining(st) / weight;
  }
  return ({ st, weight }) => ((st.effectiveSpend || 0) + (st.inFlightSpend || 0)) / weight;
}

function narrowBySpend(candidates, spendStatsMap) {
  const statsList = candidates.map((acct) => ({
    acct,
    st: spendStatsMap.get(acct.name) || EMPTY_SPEND,
    weight: weightOf(acct),
  }));
  const score = spendScorer(statsList);
  const scored = statsList.map((item) => ({ acct: item.acct, score: score(item) }));
  const minScore = Math.min(...scored.map((item) => item.score));
  return scored.filter((item) => Math.abs(item.score - minScore) < EPSILON).map((item) => item.acct);
}

function narrowByInFlight(accounts, inFlightMap) {
  const loadOf = (acct) => (inFlightMap.get(acct.name) || 0) / weightOf(acct);
  const minLoad = Math.min(...accounts.map(loadOf));
  return accounts.filter((acct) => Math.abs(loadOf(acct) - minLoad) < EPSILON);
}

function pickWeightedRoundRobin(accounts, getNextRrSlot) {
  const totalWeight = accounts.reduce((sum, acct) => sum + weightOf(acct), 0);
  const slot = getNextRrSlot(totalWeight);
  let cumulative = 0;
  for (const acct of accounts) {
    cumulative += weightOf(acct);
    if (slot < cumulative) {
      return acct;
    }
  }
  return accounts[0];
}

/**
 * Chooses the next account.
 * - "least-in-flight-rr": fewest weighted in-flight requests, ties broken by weighted round-robin.
 * - "least-spend": keeps spend (or remaining balance) in step across accounts, then as above.
 */
export function selectCandidateAccount(candidates, inFlightMap, getNextRrSlot, options = {}) {
  if (candidates.length <= 1) {
    return candidates[0];
  }
  let pool = candidates;
  if (options.strategy === "least-spend" && options.spendStatsMap) {
    pool = narrowBySpend(candidates, options.spendStatsMap);
    if (pool.length === 1) {
      return pool[0];
    }
  }
  const tied = narrowByInFlight(pool, inFlightMap);
  return tied.length === 1 ? tied[0] : pickWeightedRoundRobin(tied, getNextRrSlot);
}
