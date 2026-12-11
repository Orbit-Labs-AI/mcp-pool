// Remote account telemetry: live balances (when a usage or service key is configured) and Exa team info.
import { DEFAULT_BALANCE_REFRESH_SECONDS, parseFiniteNonNegative, roundSpend } from "./cost.mjs";
import { resolveAccountApiKey, resolveOptionalKey } from "./credentials.mjs";
import { errorMessage } from "./fsutil.mjs";

const MIN_TAVILY_USAGE_REFRESH_MS = 300_000; // Tavily allows 10 /usage requests per 10 minutes.
const TAVILY_USAGE_URL = "https://api.tavily.com/usage";
const EXA_CREDITS_URL = "https://admin-api.exa.ai/team-management/credits";
const EXA_TEAM_URL = "https://api.exa.ai/websets/v0/teams/me";

export function canFetchRemoteBalance(provider, account) {
  switch (String(provider ?? "").toLowerCase()) {
    case "tavily":
      return Boolean(account.authType === "api-key" || account.usageApiKeyEnv || account.usageKeychainService);
    case "exa":
      return Boolean(account.balanceApiKeyEnv || account.balanceKeychainService);
    default:
      return false;
  }
}

async function fetchJson(url, headers, timeoutMs) {
  const res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  return { ok: true, status: res.status, data: await res.json() };
}

function numberOrNull(value) {
  return typeof value === "number" ? value : null;
}

function tavilyBalanceFromUsage(data, now) {
  const account = data.account || {};
  const key = data.key || {};
  const planUsed = Number(account.plan_usage ?? 0) || 0;
  const planLimit = numberOrNull(account.plan_limit);
  const paygoUsed = Number(account.paygo_usage ?? 0) || 0;
  const paygoLimit = numberOrNull(account.paygo_limit);
  const paygoExtra = paygoLimit !== null && paygoLimit > 0 ? paygoLimit : 0;
  const paygoRemaining = paygoExtra > 0 ? Math.max(0, paygoExtra - paygoUsed) : 0;
  const hasPlanLimit = planLimit !== null;
  return {
    provider: "tavily",
    unit: "credits",
    plan: account.current_plan || null,
    used: roundSpend(planUsed + paygoUsed),
    limit: hasPlanLimit ? roundSpend(planLimit + paygoExtra) : null,
    remaining: hasPlanLimit ? roundSpend(Math.max(0, planLimit - planUsed) + paygoRemaining) : null,
    planUsed,
    planLimit,
    paygoUsed,
    paygoLimit,
    keyUsed: numberOrNull(key.usage),
    keyLimit: numberOrNull(key.limit),
    fetchedAt: now,
  };
}

function exaBalanceFromCredits(data, now) {
  const remaining = parseFiniteNonNegative(data.credits_usd);
  return {
    provider: "exa",
    unit: "usd",
    remaining: remaining === undefined ? null : roundSpend(remaining),
    limit: null,
    used: null,
    expiringCredits: Array.isArray(data.expiring_credits) ? data.expiring_credits : [],
    generatedAt: data.metadata?.generated_at || null,
    fetchedAt: now,
  };
}

function isRecentlyFetched(previousBalance, now, minIntervalMs) {
  return Boolean(previousBalance?.fetchedAt) && now - previousBalance.fetchedAt < minIntervalMs;
}

function tavilyUsageKey(account, out) {
  if (account.authType !== "api-key") {
    return resolveOptionalKey(account, "usageApiKeyEnv", "usageKeychainService");
  }
  try {
    return resolveAccountApiKey(account);
  } catch (error) {
    out.errors.push(errorMessage(error));
    return undefined;
  }
}

async function fetchTavilyTelemetry({ account, previousBalance, force, minIntervalMs, now }, out) {
  const apiKey = tavilyUsageKey(account, out);
  if (!apiKey || (!force && isRecentlyFetched(previousBalance, now, minIntervalMs))) {
    return;
  }
  try {
    const res = await fetchJson(TAVILY_USAGE_URL, { Authorization: `Bearer ${apiKey}` }, 10_000);
    if (res.ok) {
      out.remoteBalance = tavilyBalanceFromUsage(res.data, now);
    } else {
      out.errors.push(`Tavily /usage HTTP ${res.status}`);
    }
  } catch (error) {
    out.errors.push(`Tavily /usage failed: ${errorMessage(error)}`);
  }
}

async function fetchExaCredits({ account, previousBalance, force, minIntervalMs, now }, out) {
  const serviceKey = resolveOptionalKey(account, "balanceApiKeyEnv", "balanceKeychainService");
  if (!serviceKey || (!force && isRecentlyFetched(previousBalance, now, minIntervalMs))) {
    return;
  }
  try {
    const res = await fetchJson(EXA_CREDITS_URL, { "x-api-key": serviceKey }, 10_000);
    if (res.ok) {
      out.remoteBalance = exaBalanceFromCredits(res.data, now);
    } else {
      out.errors.push(`Exa /team-management/credits HTTP ${res.status}`);
    }
  } catch (error) {
    out.errors.push(`Exa credits failed: ${errorMessage(error)}`);
  }
}

function exaBearer(account, serverUrl, credentialStore) {
  if (account.authType !== "api-key") {
    return credentialStore?.peekTokens(account.authServer, serverUrl)?.access_token;
  }
  try {
    return resolveAccountApiKey(account);
  } catch {
    return undefined;
  }
}

/** Exa's /websets/v0/teams/me accepts the OAuth bearer token and names the team behind an account. */
async function fetchExaTeam({ account, serverUrl, credentialStore, now }, out) {
  const bearer = exaBearer(account, serverUrl, credentialStore);
  if (!bearer) {
    return;
  }
  try {
    const res = await fetchJson(EXA_TEAM_URL, { Authorization: `Bearer ${bearer}` }, 8_000);
    if (!res.ok) {
      return;
    }
    const { data } = res;
    out.teamInfo = {
      id: data.id || null,
      name: data.name || null,
      concurrency: data.concurrency || null,
      limits: data.limits || null,
      fetchedAt: now,
    };
  } catch {
    // Team info is optional metadata.
  }
}

/** Returns { remoteBalance?, teamInfo?, errors[] } for one account. */
export async function fetchAccountRemoteTelemetry({
  provider,
  account,
  serverUrl,
  credentialStore,
  previousBalance = null,
  force = false,
  refreshSeconds = DEFAULT_BALANCE_REFRESH_SECONDS,
}) {
  const p = String(provider ?? "").toLowerCase();
  const now = Date.now();
  const floorMs = p === "tavily" ? MIN_TAVILY_USAGE_REFRESH_MS : 60_000;
  const minIntervalMs = Math.max(floorMs, Math.floor(Number(refreshSeconds || DEFAULT_BALANCE_REFRESH_SECONDS) * 1000));
  const ctx = { account, serverUrl, credentialStore, previousBalance, force, minIntervalMs, now };
  const out = { remoteBalance: undefined, teamInfo: undefined, errors: [] };
  if (p === "tavily") {
    await fetchTavilyTelemetry(ctx, out);
  } else if (p === "exa") {
    await fetchExaCredits(ctx, out);
    await fetchExaTeam(ctx, out);
  }
  return out;
}
