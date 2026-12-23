import { isNumber, roundDelta, roundSpend } from "../base/amounts.mjs";
import { isRecord } from "../base/files.mjs";
import { poolFiles, poolHome } from "../base/paths.mjs";
import { QueuedJson } from "../base/queued-json.mjs";
import { book, isRecent, recentRuns } from "./ledger.mjs";

/** @import { AccountStats, AnsweredCall, ChargedCall, CredentialMark } from "./types.d.mts" */
/** @import { FailureRecord, PoolState, StateFile, Telemetry } from "./types.d.mts" */

/** How long a pick waits for the state lock, which others hold for about a millisecond. */
const PICK_WAIT_MS = 250;

const COUNTS = [
  "requests",
  "successes",
  "errors",
  "rateLimits",
  "quotaErrors",
  "lastUsedAt",
  "lastFailureAt",
  "cooldownUntil",
  "spend",
  "reportedSpend",
  "estimatedSpend",
  "spendOffset",
  "postBalanceSpend",
];
const HEALTHY = {
  cooldownUntil: 0,
  cooldownReason: null,
  needsAuth: false,
  signedOutNoticed: false,
  authDigestAtFailure: null,
  authTokenDigestAtFailure: null,
  lastError: null,
};

const emptyPool = () => /** @type {PoolState} */ ({ rrCursor: 0, accounts: {}, runAffinity: {}, runSpend: {} });

/** What a release that knew less wrote gets its missing fields. */
function poolIn(state, name) {
  const pool = (state.pools[name] ??= emptyPool());
  for (const key of ["accounts", "runAffinity", "runSpend"]) if (!isRecord(pool[key])) pool[key] = {};
  if (!Number.isFinite(pool.rrCursor)) pool.rrCursor = 0;
  return pool;
}

function statsIn(pool, account) {
  const stats = (pool.accounts[account] ??= {});
  for (const field of COUNTS) if (!isNumber(stats[field])) stats[field] = 0;
  for (const [field, value] of Object.entries(HEALTHY)) stats[field] ??= value;
  stats.remoteBalance ??= null;
  stats.teamInfo ??= null;
  if (!isRecord(stats.unbilledAccrual)) stats.unbilledAccrual = { extract: 0, map: 0 };
  if (!isRecord(stats.costByTool)) stats.costByTool = {};
  return /** @type {AccountStats} */ (stats);
}

export class Statistics {
  file;

  constructor(home = poolHome(), options = {}) {
    const parse = (file) => ({ version: file.version ?? 1, pools: isRecord(file.pools) ? file.pools : {} });
    this.file = new QueuedJson(poolFiles(home).state, { parse, ...options });
  }

  pool(name) {
    return new PoolStatistics(this.file, name);
  }

  /** The names of teams stay: they are slow to fetch, and tell accounts apart. */
  reset(name) {
    this.file.update((state) => {
      for (const pool of name ? [name] : Object.keys(state.pools)) {
        if (!state.pools[pool]) continue;
        const { accounts, runAffinity } = poolIn(state, pool);
        const fresh = { ...emptyPool(), runAffinity };
        for (const [account, { teamInfo }] of Object.entries(accounts)) {
          if (teamInfo) statsIn(fresh, account).teamInfo = teamInfo;
        }
        state.pools[pool] = fresh;
      }
    });
  }

  async saved() {
    if (await this.file.flush()) return;
    throw new Error(`Could not save ${this.file.path}: ${this.file.health.lastError ?? "the state lock stayed busy"}`);
  }
}

export class PoolStatistics {
  #file;
  #name;

  constructor(/** @type {QueuedJson<StateFile>} */ file, name) {
    this.#file = file;
    this.#name = name;
  }

  get health() {
    return this.#file.health;
  }

  flush(options) {
    return this.#file.flush(options);
  }

  /** To be read only. */
  get current() {
    return this.#file.current.pools[this.#name] ?? emptyPool();
  }

  of(account) {
    return /** @type {Partial<AccountStats>} */ (this.current.accounts?.[account] ?? {});
  }

  /** @template R @param {string} account @param {(stats: AccountStats, pool: PoolState) => R} change @returns {R} */
  #edit(account, change) {
    return this.#file.update((state) => {
      const pool = poolIn(state, this.#name);
      return change(statsIn(pool, account), pool);
    });
  }

  nextSlot(totalWeight) {
    return this.#file.updateInTurn((state) => {
      const pool = poolIn(state, this.#name);
      const slot = pool.rrCursor % totalWeight;
      pool.rrCursor = (pool.rrCursor + 1) % 1_000_000_000;
      return slot;
    }, PICK_WAIT_MS);
  }

  started(account) {
    const now = Date.now();
    this.#edit(account, (stats) => {
      stats.requests += 1;
      stats.lastUsedAt = Math.max(stats.lastUsedAt, now);
    });
  }

  // Ends the failures recorded before the request `startedAt`, not that of a call which went out later.
  answered(account, /** @type {AnsweredCall} */ { startedAt, tool, runId, cost }) {
    return this.#edit(account, (stats, pool) => {
      stats.successes += 1;
      if (stats.lastFailureAt <= startedAt) Object.assign(stats, HEALTHY);
      if (runId) own(pool, runId, account);
      return tool && cost ? book({ pool, account, stats }, { tool, runId, ...cost }) : 0;
    });
  }

  charge(account, /** @type {ChargedCall} */ { tool, runId, ownRun, cost }) {
    return this.#edit(account, (stats, pool) => {
      if (ownRun) own(pool, ownRun, account);
      return book({ pool, account, stats }, { tool, runId, ...cost });
    });
  }

  ownsRun(account, runId) {
    this.#edit(account, (_stats, pool) => own(pool, runId, account));
  }

  ownerOf(runId) {
    const run = runId && this.current.runAffinity?.[runId];
    return run && isRecent(run) ? run.account : undefined;
  }

  failed(account, /** @type {FailureRecord} */ failure, /** @type {CredentialMark} */ mark = {}) {
    const { kind, cooldownMs = 0, message } = failure;
    const { authDigest = null, authTokenDigest = null } = mark;
    const now = Date.now();
    this.#edit(account, (stats) => {
      stats.errors += 1;
      stats.lastFailureAt = Math.max(stats.lastFailureAt, now);
      stats.lastError = message ? message.slice(0, 300) : kind;
      if (kind === "rate_limit") stats.rateLimits += 1;
      if (kind === "quota") stats.quotaErrors += 1;
      if (kind === "auth") {
        Object.assign(stats, {
          needsAuth: true,
          authDigestAtFailure: authDigest,
          authTokenDigestAtFailure: authTokenDigest,
        });
      }
      if (cooldownMs > 0 && now + cooldownMs > stats.cooldownUntil) {
        Object.assign(stats, { cooldownUntil: now + cooldownMs, cooldownReason: kind });
      }
    });
  }

  recovered(account) {
    this.#edit(account, (stats) => void Object.assign(stats, HEALTHY));
  }

  /** True once for every sign-out. */
  noticeSignedOut(account) {
    return this.#edit(account, (stats) => {
      const due = !stats.signedOutNoticed;
      stats.signedOutNoticed = true;
      return due;
    });
  }

  calibrate(account, amount) {
    return this.#edit(account, (stats) => {
      stats.spendOffset = roundDelta(roundSpend(amount) - stats.spend);
      return { spend: stats.spend, spendOffset: stats.spendOffset, effectiveSpend: roundSpend(amount) };
    });
  }

  // A balance asked for before the stored one is dropped, and what was spent since the request stays on top of the new one.
  told(account, /** @type {Telemetry} */ { remoteBalance, teamInfo, spendAtRequest = 0 }) {
    this.#edit(account, (stats) => {
      const isNewer = !(stats.remoteBalance && stats.remoteBalance.fetchedAt > remoteBalance?.fetchedAt);
      if (remoteBalance && isNewer) {
        stats.remoteBalance = remoteBalance;
        stats.postBalanceSpend = roundSpend(stats.spend - spendAtRequest);
      }
      if (teamInfo) stats.teamInfo = teamInfo;
    });
  }

  /** One added later under its name is another account. */
  forget(account) {
    this.#file.update((state) => {
      const pool = poolIn(state, this.#name);
      delete pool.accounts[account];
      for (const runs of [pool.runAffinity, pool.runSpend]) {
        for (const [runId, run] of Object.entries(runs)) if (run?.account === account) delete runs[runId];
      }
    });
  }
}

function own(pool, runId, account) {
  pool.runAffinity[runId] = { account, updatedAt: Date.now() };
  pool.runAffinity = recentRuns(pool.runAffinity);
}
