import { providerOf } from "../providers/index.mjs";

/** @import { AccountStatus, Money, PoolStatus } from "./types.d.mts" */

export const shortId = (id) => `${id.slice(0, 10)}…`;

/** @param {AccountStatus} account */
function stateOf({ enabled, authenticated, needsAuth, cooldownRemainingSec, cooldownReason }) {
  if (!enabled) return "disabled";
  if (!authenticated) return "not-signed-in";
  if (needsAuth) return "needs-reauth";
  return cooldownRemainingSec > 0 ? `cooldown(${cooldownRemainingSec}s:${cooldownReason || "limit"})` : "ready";
}

/** @param {AccountStatus} account @param {Money} money */
function spendOf({ spend, inFlightSpend, remainingBudget, budgetLimit, remoteBalance }, money) {
  const parts = [`spend=${money(spend)}`];
  if (inFlightSpend > 0) parts.push(`+inFlight=${money(inFlightSpend)}`);
  if (remainingBudget !== null) {
    const limit = budgetLimit === null ? "" : `/${money(budgetLimit)}`;
    parts.push(`rem=${money(remainingBudget)}${limit}(${remoteBalance ? "live" : "budget"})`);
  }
  return parts.join(" ");
}

function identityOf(/** @type {AccountStatus} */ { authType, teamInfo, teamId, sub, duplicateOf }) {
  const team = teamInfo?.name ? `team="${teamInfo.name}"` : teamId && `team=${shortId(teamId)}`;
  return [
    authType === "api-key" && "api-key",
    team,
    sub && `sub=${shortId(sub)}`,
    duplicateOf && `DUPLICATE_OF:${duplicateOf}`,
  ].filter(Boolean);
}

/** @param {AccountStatus} account */
const countsOf = ({ requests, successes, errors, rateLimits, quotaErrors }) =>
  `req=${requests} ok=${successes} err=${errors} 429=${rateLimits} quota=${quotaErrors}`;

/** Of the process that shows them: it cannot see what waits in others. */
export function unsavedNote({ pendingUpdates, droppedUpdates, recoveredCorruptState, lastError }) {
  const parts = [
    pendingUpdates > 0 && `${pendingUpdates} update(s) waiting for the state lock`,
    droppedUpdates > 0 && `${droppedUpdates} update(s) lost`,
    recoveredCorruptState > 0 && "rebuilt a corrupt state.json",
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  return `Statistics of this process: ${parts.join(", ")}${lastError ? ` (last error: ${lastError})` : ""}`;
}

const headline = ({ pool, activeCount, authenticatedCount, totalConfigured }) =>
  `${pool}: ${activeCount} active / ${authenticatedCount} signed in / ${totalConfigured} configured`;

const moneyOf =
  ({ provider }) =>
  (/** @type {number} */ amount) =>
    providerOf(provider).format(amount);

export function statusText(/** @type {PoolStatus} */ status) {
  const money = moneyOf(status);
  const { strategy, rrCursor, totalSpend, spendSpread, persistence, accounts } = status;
  return [
    headline(status),
    `Strategy: ${strategy} (cursor=${rrCursor}, total=${money(totalSpend)}, spread=${money(spendSpread)})`,
    unsavedNote(persistence),
    accounts.length === 0 && "- (no accounts configured)",
    ...accounts.map((account) => {
      const identity = identityOf(account);
      const suffix = identity.length > 0 ? ` [${identity.join(", ")}]` : "";
      return `- ${account.name}: ${stateOf(account)} | ${spendOf(account, money)} | w=${account.weight} | ${countsOf(account)}${suffix}`;
    }),
  ]
    .filter(Boolean)
    .join("\n");
}

const AGES = /** @type {const} */ ([
  [60, 1, "s"],
  [3600, 60, "m"],
  [86_400, 3600, "h"],
  [Infinity, 86_400, "d"],
]);

function ageOf(time) {
  if (!time) return "never";
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  const [, unit, letter] = AGES.find(([below]) => seconds < below) ?? AGES[3];
  return `${Math.round(seconds / unit)}${letter} ago`;
}

function accountDetails(/** @type {AccountStatus} */ account, /** @type {Money} */ money) {
  const { name, weight, lastUsedAt, email, hasRefresh, costByTool, spendOffset, lastError } = account;
  const identity = [...identityOf(account), email, hasRefresh && "refresh:yes"].filter(Boolean).join(", ");
  const spend = Object.entries(costByTool).map(([tool, cost]) => `${tool}=${money(cost.spend)}(${cost.calls})`);
  if (spendOffset) spend.push(`offset=${spendOffset > 0 ? "+" : ""}${money(spendOffset)}`);
  return [
    `  - ${name.padEnd(14)} [${stateOf(account).toUpperCase()}] ${spendOf(account, money)} w=${weight} ${countsOf(account)} last=${ageOf(lastUsedAt)}${identity && ` (${identity})`}`,
    spend.length > 0 && `      spend detail: ${spend.join(", ")}`,
    lastError && `      lastError: ${lastError}`,
  ];
}

export function statusDetails(/** @type {PoolStatus} */ status) {
  const money = moneyOf(status);
  const { url, strategy, rrCursor, totalSpend, spendSpread, persistence, accounts } = status;
  return [
    `=== ${headline(status)} ===`,
    `URL: ${url}`,
    `Strategy: ${strategy}  Cursor: ${rrCursor}  Total spend: ${money(totalSpend)}  Spread: ${money(spendSpread)}`,
    unsavedNote(persistence),
    accounts.length === 0 && "  (no accounts configured)",
    ...accounts.flatMap((account) => accountDetails(account, money)),
  ]
    .filter(Boolean)
    .join("\n");
}
