// Terminal output helpers for the CLI.
import { formatCost } from "./cost.mjs";
import { accountStateLabel, identityParts, poolHeadline, spendParts } from "./format.mjs";

export function print(...lines) {
  process.stdout.write(`${lines.flat().join("\n")}\n`);
}

function formatAge(timestamp) {
  if (!timestamp) {
    return "never";
  }
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)}m ago`;
  }
  if (seconds < 86_400) {
    return `${Math.round(seconds / 3600)}h ago`;
  }
  return `${Math.round(seconds / 86_400)}d ago`;
}

function spendDetail(account, provider) {
  const parts = Object.entries(account.costByTool || {}).map(
    ([tool, info]) => `${tool}=${formatCost(info.spend, provider)}(${info.calls})`
  );
  if (account.spendOffset !== 0) {
    const sign = account.spendOffset > 0 ? "+" : "";
    parts.push(`offset=${sign}${formatCost(account.spendOffset, provider)}`);
  }
  return parts.join(", ");
}

function accountLines(account, provider) {
  const identity = identityParts(account);
  if (account.email) {
    identity.push(account.email);
  }
  if (account.hasRefresh === true) {
    identity.push("refresh:yes");
  }
  const identityText = identity.length > 0 ? ` (${identity.join(", ")})` : "";
  const counters = `req=${account.requests} ok=${account.successes} err=${account.errors} 429=${account.rateLimits} quota=${account.quotaErrors}`;
  const lines = [
    `  - ${account.name.padEnd(14)} [${accountStateLabel(account).toUpperCase()}] ${spendParts(account, provider).join(" ")} w=${account.weight} ${counters} last=${formatAge(account.lastUsedAt)}${identityText}`,
  ];
  const detail = spendDetail(account, provider);
  if (detail) {
    lines.push(`      spend detail: ${detail}`);
  }
  if (account.lastError) {
    lines.push(`      lastError: ${account.lastError}`);
  }
  return lines;
}

export function printPoolStatus(status) {
  const total = formatCost(status.totalSpend, status.provider);
  const spread = formatCost(status.spendSpread, status.provider);
  const lines = [
    "",
    `=== ${poolHeadline(status)} ===`,
    `URL: ${status.url}`,
    `Strategy: ${status.strategy}  Cursor: ${status.rrCursor}  Total spend: ${total}  Spread: ${spread}`,
  ];
  if (status.accounts.length === 0) {
    lines.push("  (no accounts configured)");
  }
  for (const account of status.accounts) {
    lines.push(...accountLines(account, status.provider));
  }
  print(lines);
}
