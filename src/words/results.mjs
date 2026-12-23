import { providerOf } from "../providers/index.mjs";
import { shortId } from "./status.mjs";

/** @import { Words } from "./types.d.mts" */

const signed = (amount, format) => `${amount < 0 ? "" : "+"}${format(amount)}`;

/** @type {Words} */
export const WORDS = {
  strategy: ({ pool, strategy }) =>
    `Set the strategy of "${pool}" to "${strategy}". Running servers reload it automatically.`,

  weight: ({ pool, account, weight }) => `Set the weight of ${pool}/${account} to ${weight}.`,

  budget: ({ pool, account, budget, provider }) =>
    budget === undefined
      ? `Cleared the budget of ${pool}/${account}.`
      : `Set the budget of ${pool}/${account} to ${providerOf(provider).format(budget)}.`,

  spend({ pool, account, provider, spend, spendOffset, effectiveSpend }) {
    const money = (amount) => providerOf(provider).format(amount);
    return `Calibrated ${pool}/${account} to ${money(effectiveSpend)} (tracked=${money(spend)}, offset=${signed(spendOffset, money)}).`;
  },

  enabled: ({ pool, account, enabled }) =>
    enabled
      ? `Enabled ${pool}/${account}; its cooldown and sign-in failure are cleared.`
      : `Disabled ${pool}/${account}.`,

  key: ({ pool, account, source }) => `Configured API-key account ${pool}/${account} (${source}).`,

  signedOut: ({ pool, account, wasSignedIn }) =>
    wasSignedIn ? `Signed out ${pool}/${account}.` : `No stored OAuth tokens for ${pool}/${account}.`,

  removed: ({ pool, account }) => `Removed ${pool}/${account}, its stored credentials and its statistics.`,

  reset: ({ pool }) => `Reset statistics and cooldowns of ${pool ?? "all pools"}.`,

  synced: ({ pool, checkedAccounts, balanceCount, teamInfoCount, errors }) =>
    [
      `[${pool}] synced ${checkedAccounts} account(s): ${balanceCount} live balance(s), ${teamInfoCount} team profile(s).`,
      ...errors.map(({ account, error }) => `  - ${account}: ${error}`),
    ].join("\n"),

  tested: ({ pool, accounts }) =>
    [`=== Testing ${pool} ===`, ...accounts.map((account) => `  - ${account.name}: ${testedAccount(account)}`)].join(
      "\n",
    ),

  problems: (problems) => `Problems: ${problems.join("; ")}`,

  signedIn({ pool, account, renewed, sub, teamId, duplicateOf }) {
    const ids = [sub && `sub=${sub}`, teamId && `team=${teamId}`].filter(Boolean).join(", ");
    const done = `[${pool}/${account}] ✓ ${renewed ? "Refreshed the existing session" : "Signed in"}${ids && ` (${ids})`}. Running sessions use it by themselves.`;
    if (!duplicateOf) return done;
    return `${done}\n⚠️ This sign-in has the same identity as "${duplicateOf}", so both slots would share one quota. Sign in with another account in a private window: mcp-pool login ${pool} ${account} --force --no-browser`;
  },

  lost(lost) {
    const who =
      lost.length === 1
        ? "an account has no valid sign-in and gets"
        : `${lost.length} accounts have no valid sign-in and get`;
    const commands = lost.map(({ pool, account }) => `/mcp-pool login ${pool} ${account}`);
    return [`mcp-pool: ${who} no calls. To sign in again:`, ...commands].join("\n");
  },

  approve: (label, { url, callbackUrl, others }) =>
    [
      others.length > 0 &&
        `[${label}] Already signed in: ${others.join(", ")}. Open the link below in a private window, or switch accounts on the sign-in page, so that you do not authorize the same account twice.`,
      `[${label}] Authorization URL:\n  ${url}`,
      `[${label}] Callback URI: ${callbackUrl}`,
    ]
      .filter(Boolean)
      .join("\n"),
};

function testedAccount({ skipped, error, ms, tools, sub, duplicateOf }) {
  if (skipped) return `skipped (${skipped})`;
  if (error) return `✗ FAILED (${error})`;
  const notes = [
    `${ms}ms`,
    `${tools} tools`,
    sub && `sub:${shortId(sub)}`,
    duplicateOf && `⚠️ DUPLICATE OF ${duplicateOf}`,
  ];
  return `✓ OK (${notes.filter(Boolean).join(", ")})`;
}
