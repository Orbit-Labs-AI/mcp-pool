import { roundDelta, roundSpend } from "../base/amounts.mjs";

/** @import { Amounts, BookedCall, Charge, Entry } from "./types.d.mts" */

const RUN_LASTS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RUNS = 500;

export function recentRuns(entries, now = Date.now()) {
  const recent = Object.entries(entries).filter(([, run]) => isRecent(run, now));
  return Object.fromEntries(recent.sort(([, a], [, b]) => b.updatedAt - a.updatedAt).slice(0, MAX_RUNS));
}

export const isRecent = (run, now = Date.now()) => now - (run?.updatedAt || 0) <= RUN_LASTS_MS;

const charge = (spend = 0, reported = 0, estimated = 0) => ({
  spend: roundDelta(spend),
  reported: roundDelta(reported),
  estimated: roundDelta(estimated),
});

// Exa reports what a run has cost so far at every look at it, so only the increase counts. The estimate at its start gives
// way to the first reported cost, up or down.
/** @param {Entry} entry @param {BookedCall} call @param {number} now @returns {Charge} */
function chargeRun({ pool, account }, { tool, runId = "", reportedCost, estimatedCost = 0 }, now) {
  const known = pool.runSpend[runId];
  const before = {
    cost: known?.cost ?? 0,
    reported: known?.reported ?? known?.cost ?? 0,
    estimated: known?.estimated ?? 0,
  };
  let added = charge();
  if (reportedCost !== undefined) {
    const reported = Math.max(before.reported, roundSpend(reportedCost));
    added = charge(reported - before.cost, reported - before.reported, -before.estimated);
    pool.runSpend[runId] = { account, cost: reported, reported, estimated: 0, updatedAt: now };
  } else if (!known && estimatedCost > 0) {
    added = charge(estimatedCost, 0, estimatedCost);
    pool.runSpend[runId] = {
      account,
      cost: added.spend,
      reported: 0,
      estimated: added.spend,
      estimatedBy: tool,
      updatedAt: now,
    };
  }
  pool.runSpend = recentRuns(pool.runSpend, now);
  return added;
}

// Tavily bills extract (5 URLs) and map (10 pages) in whole credits per batch: a call costs at least what the formula says,
// and what is not billed yet counts against the credits reported next.
/** @param {Entry} entry @param {BookedCall} call @returns {Charge} */
function chargeBatch({ stats }, { meter = "extract", reportedCost, estimatedCost }) {
  const formula = roundSpend(estimatedCost);
  if (reportedCost === undefined) return charge(formula, 0, formula);
  const unbilled = Number(stats.unbilledAccrual[meter] || 0);
  const reported = roundSpend(reportedCost);
  const actual = roundSpend(Math.max(formula, reported - unbilled));
  stats.unbilledAccrual[meter] = roundSpend(unbilled + actual - reported);
  // What was estimated earlier is reported now: the two parts must still add up to the whole.
  const total = roundSpend(stats.spend + actual);
  const estimated = roundSpend(total - roundSpend(stats.reportedSpend + reported));
  return charge(actual, reported, estimated - stats.estimatedSpend);
}

const chargeCall = (/** @type {Amounts} */ { reportedCost, estimatedCost = 0 }) =>
  reportedCost === undefined ? charge(estimatedCost, 0, estimatedCost) : charge(reportedCost, reportedCost);

export function book(/** @type {Entry} */ entry, /** @type {BookedCall} */ call, now = Date.now()) {
  const { stats } = entry;
  const estimatedBy = call.runId && entry.pool.runSpend[call.runId]?.estimatedBy;
  const added = call.runId ? chargeRun(entry, call, now) : call.meter ? chargeBatch(entry, call) : chargeCall(call);
  stats.spend = roundSpend(stats.spend + added.spend);
  stats.reportedSpend = roundSpend(stats.reportedSpend + added.reported);
  stats.estimatedSpend = roundSpend(stats.estimatedSpend + added.estimated);
  // The balance the service last told does not include this call yet.
  if (stats.remoteBalance) stats.postBalanceSpend = roundSpend(stats.postBalanceSpend + added.spend);
  const tool = (stats.costByTool[call.tool] ??= { calls: 0, spend: 0 });
  tool.calls = (tool.calls || 0) + 1;
  // A status check can lower the estimate booked by a different tool.
  const billed = added.spend < 0 && estimatedBy ? (stats.costByTool[estimatedBy] ?? tool) : tool;
  billed.spend = roundSpend((billed.spend || 0) + added.spend);
  return added.spend;
}
