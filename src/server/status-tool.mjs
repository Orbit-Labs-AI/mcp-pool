import { redactSecrets } from "../base/redact.mjs";
import { shortId, statusText } from "../words/status.mjs";

export const statusToolName = (pool) => `${pool}_pool_status`;

export const statusTool = (pool) => ({
  name: statusToolName(pool),
  description: `Inspect the multi-account load-balancing pool status for ${pool}: strategy, per-account spend/budget, active/cooldown state, request counts, remote team/balance telemetry, and duplicate-identity warnings. With sync, it first asks the provider for team info and balances.`,
  inputSchema: {
    type: "object",
    properties: {
      sync: {
        type: "boolean",
        description:
          "Optional: refresh remote team info and (when API/service keys are configured) live balance before returning status.",
      },
    },
    additionalProperties: false,
  },
  // With sync it reaches the provider: not a closed world.
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
});

// Without emails, full IDs, raw errors and the query of the URL: what a model sees goes to its provider and into the
// session file.
export function statusForModel(status) {
  const url = URL.parse(status.url);
  return {
    ...status,
    url: url && `${url.origin}${url.pathname}`,
    accounts: status.accounts.map(({ email: _email, teamInfo, sub, teamId, lastError, ...account }) => ({
      ...account,
      team: teamInfo?.name ?? null,
      teamId: teamId && shortId(teamId),
      sub: sub && shortId(sub),
      lastError: lastError && redactSecrets(lastError),
    })),
  };
}

export async function callStatusTool(pool, args) {
  const sync = args?.sync === true ? { sync: await pool.syncBalances() } : {};
  const status = pool.status();
  return {
    content: [{ type: "text", text: statusText(status) }],
    structuredContent: { ...statusForModel(status), ...sync },
  };
}
