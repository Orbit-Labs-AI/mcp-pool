// Shared runtime state (state.json): round-robin cursor, cooldowns, usage and spend counters, and
// agent_run affinity. Every agent host process reads and updates the same file.
import { dirname } from "node:path";
import { roundSpend } from "./cost.mjs";
import { ensureDir, isPlainObject, readJsonFileLenient, writeJsonAtomic } from "./fsutil.mjs";
import { lockSync } from "./lock.mjs";
import { getPoolHome, getPoolPaths } from "./paths.mjs";

const STATE_LOCK = { staleMs: 10_000, attempts: 15, delayMs: 15 };
const RUN_ENTRY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const RUN_ENTRY_MAX_COUNT = 500;
const NUMERIC_FIELDS = [
  "requests",
  "successes",
  "errors",
  "rateLimits",
  "quotaErrors",
  "lastUsedAt",
  "cooldownUntil",
  "authMtimeAtFailure",
  "spend",
  "reportedSpend",
  "estimatedSpend",
  "spendOffset",
  "postBalanceSpend",
];

function emptyPoolState() {
  return { rrCursor: 0, accounts: {}, runAffinity: {}, runSpend: {} };
}

function ensurePoolState(state, poolName) {
  state.pools ??= {};
  state.pools[poolName] ??= emptyPoolState();
  const pool = state.pools[poolName];
  for (const key of ["accounts", "runAffinity", "runSpend"]) {
    if (!isPlainObject(pool[key])) {
      pool[key] = {};
    }
  }
  if (!Number.isFinite(pool.rrCursor)) {
    pool.rrCursor = 0;
  }
  return pool;
}

function ensureAccountStats(poolState, accountName) {
  poolState.accounts[accountName] ??= {};
  const acct = poolState.accounts[accountName];
  for (const field of NUMERIC_FIELDS) {
    if (!Number.isFinite(acct[field])) {
      acct[field] = 0;
    }
  }
  acct.needsAuth = Boolean(acct.needsAuth);
  acct.cooldownReason ??= null;
  acct.lastError ??= null;
  acct.remoteBalance ??= null;
  acct.teamInfo ??= null;
  if (!isPlainObject(acct.unbilledAccrual)) {
    acct.unbilledAccrual = { extract: 0, map: 0 };
  }
  if (!isPlainObject(acct.costByTool)) {
    acct.costByTool = {};
  }
  return acct;
}

/** Drops entries older than a week and keeps the most recent ones. */
function pruneRunEntries(entries, now) {
  const fresh = Object.entries(entries).filter(([, v]) => now - (v?.updatedAt || 0) <= RUN_ENTRY_MAX_AGE_MS);
  fresh.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(fresh.slice(0, RUN_ENTRY_MAX_COUNT));
}

function spendDelta(spend = 0, reported = 0, estimated = 0) {
  return { addedSpend: roundSpend(spend), addedReported: roundSpend(reported), addedEstimated: roundSpend(estimated) };
}

/** Exa agent_run reports a cumulative cost on every poll of a run; charge only the increase. */
function runSpendDelta(pool, accountName, { runId, reportedCost, estimatedCost }, now) {
  const previous = pool.runSpend[runId];
  const previousCost = Number(previous?.cost || 0);
  let delta = spendDelta();
  if (reportedCost !== undefined) {
    const nextCost = Math.max(previousCost, reportedCost);
    const added = roundSpend(Math.max(0, nextCost - previousCost));
    delta = spendDelta(added, added, 0);
    pool.runSpend[runId] = { account: accountName, cost: nextCost, updatedAt: now };
  } else if (!previous && estimatedCost > 0) {
    delta = spendDelta(estimatedCost, 0, estimatedCost);
    pool.runSpend[runId] = { account: accountName, cost: delta.addedSpend, updatedAt: now };
  }
  pool.runSpend = pruneRunEntries(pool.runSpend, now);
  return delta;
}

/**
 * Tavily extract (5 URLs per credit) and map (10 pages per credit) bill whole credits per call:
 * charge at least the formula estimate and carry the unbilled fraction to the next call.
 */
function meterSpendDelta(acct, { meter, reportedCost, estimatedCost }) {
  const rawEstimate = roundSpend(estimatedCost ?? 0);
  if (reportedCost === undefined) {
    return { ...spendDelta(rawEstimate, 0, rawEstimate), meter };
  }
  const unbilled = Number(acct.unbilledAccrual[meter] || 0);
  const reported = roundSpend(reportedCost);
  const actual = roundSpend(Math.max(rawEstimate, reported - unbilled));
  acct.unbilledAccrual[meter] = roundSpend(Math.max(0, unbilled + actual - reported));
  return { ...spendDelta(actual, reported, Math.max(0, actual - reported)), meter, reconcileEstimated: true };
}

function plainSpendDelta({ reportedCost, estimatedCost }) {
  if (reportedCost !== undefined) {
    return spendDelta(reportedCost, reportedCost, 0);
  }
  if (estimatedCost > 0) {
    return spendDelta(estimatedCost, 0, estimatedCost);
  }
  return spendDelta();
}

function applySpendDelta(acct, delta, toolName) {
  acct.spend = roundSpend(acct.spend + delta.addedSpend);
  acct.reportedSpend = roundSpend(acct.reportedSpend + delta.addedReported);
  acct.estimatedSpend = delta.reconcileEstimated
    ? roundSpend(Math.max(0, acct.spend - acct.reportedSpend))
    : roundSpend(acct.estimatedSpend + delta.addedEstimated);
  if (acct.remoteBalance) {
    acct.postBalanceSpend = roundSpend(acct.postBalanceSpend + delta.addedSpend);
  }
  if (toolName) {
    acct.costByTool[toolName] ??= { calls: 0, spend: 0 };
    const entry = acct.costByTool[toolName];
    entry.calls = (entry.calls || 0) + 1;
    entry.spend = roundSpend((entry.spend || 0) + delta.addedSpend);
  }
}

function resetPoolState(state, poolName) {
  const pool = state.pools?.[poolName];
  if (!pool) {
    return;
  }
  const accounts = {};
  for (const [accountName, stats] of Object.entries(pool.accounts ?? {})) {
    // Keep remote team names: they identify accounts and are slow to fetch again.
    if (stats?.teamInfo) {
      ensureAccountStats({ accounts }, accountName).teamInfo = stats.teamInfo;
    }
  }
  state.pools[poolName] = { rrCursor: 0, accounts, runAffinity: pool.runAffinity ?? {}, runSpend: {} };
}

export class PoolStateStore {
  constructor(statePath) {
    this.statePath = statePath;
  }

  static create(home = getPoolHome()) {
    return new PoolStateStore(getPoolPaths(home).statePath);
  }

  read() {
    const parsed = readJsonFileLenient(this.statePath);
    return { version: parsed.version ?? 1, pools: isPlainObject(parsed.pools) ? parsed.pools : {} };
  }

  tryLock() {
    try {
      ensureDir(dirname(this.statePath));
      return lockSync(this.statePath, STATE_LOCK);
    } catch {
      return undefined;
    }
  }

  /** Runs `mutator` on the locked state and saves it. Statistics never fail a tool call. */
  update(mutator) {
    const release = this.tryLock();
    if (!release) {
      return mutator(this.read());
    }
    try {
      const state = this.read();
      const result = mutator(state);
      try {
        writeJsonAtomic(this.statePath, state, 0o600);
      } catch {
        // Statistics are best-effort; the call result matters more than the counters.
      }
      return result;
    } finally {
      release();
    }
  }

  updateAccount(poolName, accountName, fn) {
    return this.update((state) => {
      const pool = ensurePoolState(state, poolName);
      return fn(ensureAccountStats(pool, accountName), pool);
    });
  }

  getPoolSnapshot(poolName) {
    return this.read().pools[poolName] ?? emptyPoolState();
  }

  /** Atomically reads and advances the cross-process weighted round-robin cursor. */
  nextRoundRobinSlot(poolName, totalWeight) {
    if (totalWeight <= 0) {
      return 0;
    }
    return this.update((state) => {
      const pool = ensurePoolState(state, poolName);
      const slot = pool.rrCursor % totalWeight;
      pool.rrCursor = (pool.rrCursor + 1) % 1_000_000_000;
      return slot;
    });
  }

  recordAttemptStart(poolName, accountName) {
    this.updateAccount(poolName, accountName, (acct) => {
      acct.requests += 1;
      acct.lastUsedAt = Date.now();
    });
  }

  recordSuccess(poolName, accountName) {
    this.updateAccount(poolName, accountName, (acct) => {
      acct.successes += 1;
      clearHealth(acct);
    });
  }

  recordFailure(poolName, accountName, { kind, cooldownMs = 0, reason, authMtimeMs = 0 }) {
    this.updateAccount(poolName, accountName, (acct) => {
      acct.errors += 1;
      acct.lastError = reason ? String(reason).slice(0, 300) : kind;
      if (kind === "rate_limit") {
        acct.rateLimits += 1;
      }
      if (kind === "quota") {
        acct.quotaErrors += 1;
      }
      if (kind === "auth") {
        acct.needsAuth = true;
        acct.authMtimeAtFailure = authMtimeMs;
      }
      const until = Date.now() + cooldownMs;
      if (cooldownMs > 0 && until > acct.cooldownUntil) {
        acct.cooldownUntil = until;
        acct.cooldownReason = kind;
      }
    });
  }

  clearAccountHealth(poolName, accountName) {
    this.updateAccount(poolName, accountName, clearHealth);
  }

  /** Records the spend of one call and returns { addedSpend, addedReported, addedEstimated }. */
  recordSpend(poolName, accountName, entry) {
    return this.updateAccount(poolName, accountName, (acct, pool) => {
      let delta;
      if (entry.runId) {
        delta = runSpendDelta(pool, accountName, entry, Date.now());
      } else if (entry.meter === "extract" || entry.meter === "map") {
        delta = meterSpendDelta(acct, entry);
      } else {
        delta = plainSpendDelta(entry);
      }
      applySpendDelta(acct, delta, entry.toolName);
      return { addedSpend: delta.addedSpend, addedReported: delta.addedReported, addedEstimated: delta.addedEstimated };
    });
  }

  /** Calibrates the effective spend of an account to `targetTotalSpend` through an offset. */
  setAccountSpend(poolName, accountName, targetTotalSpend) {
    const target = roundSpend(targetTotalSpend);
    return this.updateAccount(poolName, accountName, (acct) => {
      acct.spendOffset = Math.round((target - acct.spend) * 1_000_000) / 1_000_000;
      return { spend: acct.spend, spendOffset: acct.spendOffset, effectiveSpend: target };
    });
  }

  saveAccountTelemetry(poolName, accountName, { remoteBalance, teamInfo }) {
    this.updateAccount(poolName, accountName, (acct) => {
      if (remoteBalance !== undefined) {
        acct.remoteBalance = remoteBalance;
        acct.postBalanceSpend = 0;
      }
      if (teamInfo !== undefined) {
        acct.teamInfo = teamInfo;
      }
    });
  }

  resetPoolStats(poolName) {
    this.update((state) => {
      const names = poolName ? [poolName] : Object.keys(state.pools ?? {});
      for (const name of names) {
        resetPoolState(state, name);
      }
    });
  }

  getRunAffinity(poolName, runId) {
    const entry = runId ? this.getPoolSnapshot(poolName).runAffinity?.[runId] : undefined;
    if (!entry || Date.now() - (entry.updatedAt || 0) > RUN_ENTRY_MAX_AGE_MS) {
      return undefined;
    }
    return entry.account;
  }

  setRunAffinity(poolName, runId, accountName) {
    if (!runId || !accountName) {
      return;
    }
    this.update((state) => {
      const pool = ensurePoolState(state, poolName);
      const now = Date.now();
      pool.runAffinity[runId] = { account: accountName, updatedAt: now };
      pool.runAffinity = pruneRunEntries(pool.runAffinity, now);
    });
  }
}

function clearHealth(acct) {
  acct.cooldownUntil = 0;
  acct.cooldownReason = null;
  acct.needsAuth = false;
  acct.authMtimeAtFailure = 0;
  acct.lastError = null;
}

export function loadToolsCache(poolName, home = getPoolHome()) {
  const cache = readJsonFileLenient(getPoolPaths(home).cachePath(poolName));
  return Array.isArray(cache.tools) ? cache : undefined;
}

export function saveToolsCache(poolName, data, home = getPoolHome()) {
  try {
    writeJsonAtomic(getPoolPaths(home).cachePath(poolName), { ...data, updatedAt: Date.now() }, 0o600);
  } catch {
    // The cache only speeds up the next start.
  }
}
