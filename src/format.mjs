// Text renderings of pool status shared by the CLI, the MCP status tool and the pi command.
import { formatCost } from "./cost.mjs";

export function accountStateLabel(account) {
  if (!account.enabled) {
    return "disabled";
  }
  if (!account.authenticated) {
    return "not-signed-in";
  }
  if (account.needsAuth) {
    return "needs-reauth";
  }
  if (account.cooldownRemainingSec > 0) {
    return `cooldown(${account.cooldownRemainingSec}s:${account.cooldownReason || "limit"})`;
  }
  return "ready";
}

/** "spend=…", the in-flight reservation and the remaining balance or budget. */
export function spendParts(account, provider) {
  const parts = [`spend=${formatCost(account.spend, provider)}`];
  if (account.inFlightSpend > 0) {
    parts.push(`+inFlight=${formatCost(account.inFlightSpend, provider)}`);
  }
  if (account.remainingBudget !== null && account.remainingBudget !== undefined) {
    const limit =
      account.budgetLimit === null || account.budgetLimit === undefined
        ? ""
        : `/${formatCost(account.budgetLimit, provider)}`;
    const source = account.remoteBalance ? "live" : "budget";
    parts.push(`rem=${formatCost(account.remainingBudget, provider)}${limit}(${source})`);
  }
  return parts;
}

/** Team, subject and duplicate markers that tell accounts apart. */
export function identityParts(account) {
  const parts = [];
  if (account.authType === "api-key") {
    parts.push("api-key");
  }
  if (account.teamInfo?.name) {
    parts.push(`team="${account.teamInfo.name}"`);
  } else if (account.teamId) {
    parts.push(`team=${account.teamId.slice(0, 10)}…`);
  }
  if (account.sub) {
    parts.push(`sub=${account.sub.slice(0, 10)}…`);
  }
  if (account.duplicateOf) {
    parts.push(`DUPLICATE_OF:${account.duplicateOf}`);
  }
  return parts;
}

function counters(account) {
  return `req=${account.requests} ok=${account.successes} err=${account.errors} 429=${account.rateLimits} quota=${account.quotaErrors}`;
}

export function poolHeadline(status) {
  return `${status.pool}: ${status.activeCount} active / ${status.authenticatedCount} signed in / ${status.totalConfigured} configured`;
}

/** Compact multi-line summary of one pool snapshot. */
export function formatPoolStatusText(status) {
  const total = formatCost(status.totalSpend, status.provider);
  const spread = formatCost(status.spendSpread, status.provider);
  const lines = [
    poolHeadline(status),
    `Strategy: ${status.strategy} (cursor=${status.rrCursor}, total=${total}, spread=${spread})`,
  ];
  if (status.accounts.length === 0) {
    lines.push("- (no accounts configured)");
  }
  for (const account of status.accounts) {
    const identity = identityParts(account);
    const suffix = identity.length > 0 ? ` [${identity.join(", ")}]` : "";
    const spend = spendParts(account, status.provider).join(" ");
    lines.push(
      `- ${account.name}: ${accountStateLabel(account)} | ${spend} | w=${account.weight} | ${counters(account)}${suffix}`
    );
  }
  return lines.join("\n");
}
