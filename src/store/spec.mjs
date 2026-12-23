import { isRecord } from "../base/files.mjs";
import { slug } from "../base/paths.mjs";

/** @import { ConfigFile, PoolSpec } from "./types.d.mts" */

export const DEFAULT_POOLS = {
  exa: {
    url: "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run",
    description: "Search the web, read pages, and run multi-step research with Exa (multi-account load-balanced pool).",
    strategy: "least-spend",
    cooldownSeconds: 120,
    quotaCooldownSeconds: 1800,
    timeoutSeconds: 900,
    accounts: [],
  },
  tavily: {
    url: "https://mcp.tavily.com/mcp/",
    description:
      "Search, extract, map, crawl, and research web content with Tavily (multi-account load-balanced pool).",
    strategy: "least-spend",
    cooldownSeconds: 120,
    quotaCooldownSeconds: 1800,
    timeoutSeconds: 120,
    accounts: [],
  },
};

const DEFAULT_TIMEOUT_SECONDS = 120;
// Answered only when their work is done. Tavily gives a research task up to 15 minutes, Exa an Agent call up to 13, and a
// shorter limit spends the credits and loses the report.
const LONG_TOOLS = /research|^agent_run/;
const LONG_TOOL_SECONDS = 960;
/** What a host waits on top: for the connection, and for an account that fails before the one that answers. */
const HOST_MARGIN_SECONDS = 60;

const ROUND_ROBIN = "least-in-flight-rr";
const LEAST_SPEND = "least-spend";
export const STRATEGIES = [LEAST_SPEND, ROUND_ROBIN];
const STRATEGY_NAMES = new Map([
  ...STRATEGIES.map((name) => /** @type {const} */ ([name, name])),
  ["spend-balanced", LEAST_SPEND],
  ["cost-balanced", LEAST_SPEND],
  ["cost", LEAST_SPEND],
  ["rr", ROUND_ROBIN],
  ["round-robin", ROUND_ROBIN],
]);

const POOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const ACCOUNT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export class UnknownPoolError extends Error {
  constructor(name, known) {
    super(`Unknown pool "${name}". Configured pools: ${known.join(", ") || "(none)"}`);
  }
}

export function strategyNamed(name) {
  const strategy = STRATEGY_NAMES.get(String(name).trim().toLowerCase());
  if (!strategy) throw new Error(`Unsupported strategy "${name}". Supported strategies: ${STRATEGIES.join(", ")}.`);
  return strategy;
}

export function accountName(name) {
  const trimmed = String(name ?? "").trim();
  if (ACCOUNT_NAME.test(trimmed)) return trimmed;
  throw new Error(`Invalid account name "${name}". Use letters, digits, '.', '_', or '-' (1-64 chars).`);
}

export function findAccount(accounts, name) {
  const wanted = String(name ?? "")
    .trim()
    .toLowerCase();
  return accounts.find((account) => String(account?.name).toLowerCase() === wanted);
}

/** Every call sends the account's token or key to this URL, so only this machine may be reached without encryption. */
export function poolUrl(value, label = "URL") {
  const url = URL.parse(value);
  const local = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url && (url.protocol === "https:" || local)) return url.href;
  throw new Error(`Invalid ${label}: ${JSON.stringify(value)} (use https://, or http:// only for localhost)`);
}

export const listedAccounts = (pool) =>
  Array.isArray(pool?.accounts) ? pool.accounts.filter((account) => isRecord(account) && account.name) : [];

export function defaultAuthServer(poolName, name) {
  const account = slug(name);
  return account === "primary" ? poolName : `${poolName}-${account}`;
}

/** The MCP client's key for a sign-in, to which "-" and "_" are the same. Its bundle is too large to load for this. */
export const signInNamespace = (authServer) => `mcp__${authServer.replaceAll("-", "_")}`;

function signInsOf(/** @type {ConfigFile} */ config) {
  return Object.entries(config.pools).flatMap(([pool, settings]) =>
    listedAccounts(settings)
      .filter(({ authType }) => authType !== "api-key")
      .map((entry) => ({
        pool,
        entry,
        id: `${pool}/${entry.name}`,
        key: signInNamespace(String(entry.authServer || defaultAuthServer(pool, entry.name))),
      })),
  );
}

// Two such accounts would read, refresh and remove each other's tokens. Only a config edited by hand still has them.
export function sharedSignIns(/** @type {ConfigFile} */ config) {
  const owners = /** @type {Map<string, string>} */ (new Map());
  return signInsOf(config).flatMap(({ entry, id, key }) => {
    const owner = owners.get(key);
    if (owner) return [{ entry, id, owner }];
    owners.set(key, id);
    return [];
  });
}

/** Such as "a-b" and "a_b", or exa's "x" and the first account of exa-x. */
export function assertOwnSignIn(config, poolName, account) {
  if (account.authType === "api-key") return;
  const key = signInNamespace(account.authServer || defaultAuthServer(poolName, account.name));
  const other = signInsOf(config).find((signIn) => signIn.key === key && signIn.entry !== account);
  if (other)
    throw new Error(`Account "${account.name}" would share its sign-in with ${other.id}; choose another name.`);
}

function positive(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

export function accountSpec(poolName, entry) {
  return {
    ...entry,
    enabled: entry.enabled !== false,
    weight: Math.max(1, Math.floor(Number(entry.weight ?? 1) || 1)),
    budget: positive(entry.budget, null),
    authType: entry.authType || "oauth",
    authServer: entry.authServer || defaultAuthServer(poolName, entry.name),
  };
}

/** @param {ConfigFile} config @param {string} name @returns {PoolSpec} */
export function poolSpec(config, name) {
  if (!POOL_NAME.test(name))
    throw new Error(`Invalid pool name "${name}". Use letters, digits, '_' or '-' (1-48 chars).`);
  const pool = config.pools[name];
  if (!isRecord(pool) || !pool.url) throw new UnknownPoolError(name, Object.keys(config.pools));
  const shared = sharedSignIns(config);
  return {
    name,
    provider: String(pool.provider || name).toLowerCase(),
    url: poolUrl(pool.url, `URL of pool "${name}"`),
    description:
      pool.description || DEFAULT_POOLS[name]?.description || `${name} (multi-account load-balanced MCP pool)`,
    strategy: STRATEGY_NAMES.get(String(pool.strategy).trim().toLowerCase()) ?? ROUND_ROBIN,
    cooldownSeconds: positive(pool.cooldownSeconds, 120),
    quotaCooldownSeconds: positive(pool.quotaCooldownSeconds, 1800),
    timeoutSeconds: positive(pool.timeoutSeconds, DEFAULT_TIMEOUT_SECONDS),
    balanceRefreshSeconds: positive(pool.balanceRefreshSeconds, 300),
    oauth: isRecord(pool.oauth) ? pool.oauth : {},
    exposure: pool.exposure,
    accounts: listedAccounts(pool).map((entry) => {
      const account = accountSpec(name, entry);
      const owner = shared.find((signIn) => signIn.entry === entry)?.owner;
      return owner ? { ...account, enabled: false, sharedSignInWith: owner } : account;
    }),
  };
}

export const toolTimeoutSeconds = ({ timeoutSeconds }, tool) =>
  LONG_TOOLS.test(tool) ? Math.max(timeoutSeconds, LONG_TOOL_SECONDS) : timeoutSeconds;

/** How long a host waits for a call of a pool, whatever the tool: the pool itself ends the quick ones sooner. */
export const hostTimeoutSeconds = (timeoutSeconds) =>
  Math.ceil(Math.max(positive(timeoutSeconds, DEFAULT_TIMEOUT_SECONDS), LONG_TOOL_SECONDS)) + HOST_MARGIN_SECONDS;
