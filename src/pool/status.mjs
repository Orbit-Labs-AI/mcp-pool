import { roundSpend } from "../base/amounts.mjs";
import { redactSecrets } from "../base/redact.mjs";
import { providerOf } from "../providers/index.mjs";

/** @import { Account, AccountStats, StatusParts } from "./types.d.mts" */

const COUNTERS = ["requests", "successes", "errors", "rateLimits", "quotaErrors", "lastUsedAt"];

function balanceOf(/** @type {Partial<AccountStats>} */ { remoteBalance, postBalanceSpend = 0 }) {
  if (!remoteBalance) return null;
  const { remaining } = remoteBalance;
  const effectiveRemaining = typeof remaining === "number" ? roundSpend(remaining - postBalanceSpend) : null;
  return { ...remoteBalance, postBalanceSpend: roundSpend(postBalanceSpend), effectiveRemaining };
}

// `mcp-pool status --json` prints this: scripts rely on the names.
export function statusOf(/** @type {StatusParts} */ parts) {
  const { spec, roster, picker, load, balances, connections, statistics } = parts;
  const now = Date.now();
  /** The first account to show an identity owns it; the others are the same account once more. */
  const owners = new Map();
  /** @param {Account} account */
  const describe = (account) => {
    const stats = statistics.of(account.name);
    const {
      identityKey,
      sub = null,
      teamId = null,
      email = null,
      hasRefresh = null,
      expiresInSec = null,
    } = /** @type {any} */ (roster.credential(account).identity);
    const owner = identityKey && owners.get(identityKey);
    if (identityKey && !owner) owners.set(identityKey, account.name);
    const { spent, reserved, remaining, limit } = picker.money(account);
    const { until, reason = null } = roster.restOf(account);
    const cooldownRemainingSec = Math.max(0, Math.ceil((until - now) / 1000));
    const authenticated = roster.isSignedIn(account);
    return {
      name: account.name,
      authServer: account.authServer,
      authType: account.authType,
      enabled: account.enabled,
      weight: account.weight,
      budget: account.budget,
      authenticated,
      eligible: roster.isUsable(account),
      needsAuth: roster.isRefused(account),
      connected: connections.isConnected(account.name),
      inFlight: load.calls(account.name),
      inFlightSpend: reserved,
      cooldownRemainingSec,
      cooldownReason: cooldownRemainingSec > 0 ? reason : null,
      ...Object.fromEntries(COUNTERS.map((field) => [field, Number(stats[field] || 0)])),
      lastError: stats.lastError ?? null,
      spend: spent,
      trackedSpend: roundSpend(stats.spend),
      reportedSpend: roundSpend(stats.reportedSpend),
      estimatedSpend: roundSpend(stats.estimatedSpend),
      spendOffset: Number(stats.spendOffset || 0),
      costByTool: stats.costByTool ?? {},
      remainingBudget: remaining,
      budgetLimit: limit,
      remoteBalance: balanceOf(stats),
      canFetchRemoteBalance: balances.isKnown(account),
      teamInfo: stats.teamInfo ?? null,
      sub,
      teamId,
      email,
      hasRefresh,
      expiresInSec,
      duplicateOf: owner || null,
    };
  };
  const { name, provider, url, strategy } = spec();
  const accounts = roster.accounts.map(describe);
  const spends = accounts.filter(({ eligible }) => eligible).map(({ spend }) => spend);
  return {
    pool: name,
    provider,
    url: redactSecrets(url),
    strategy,
    costUnit: providerOf(provider).unit,
    totalSpend: roundSpend(accounts.reduce((sum, { spend }) => sum + spend, 0)),
    spendSpread: spends.length > 1 ? roundSpend(Math.max(...spends) - Math.min(...spends)) : 0,
    rrCursor: statistics.current.rrCursor,
    activeCount: accounts.filter(({ eligible, cooldownRemainingSec }) => eligible && cooldownRemainingSec === 0).length,
    authenticatedCount: accounts.filter(({ authenticated }) => authenticated).length,
    totalConfigured: accounts.length,
    balanceAvailableCount: accounts.filter(({ remainingBudget }) => remainingBudget !== null).length,
    persistence: statistics.health,
    accounts,
  };
}
