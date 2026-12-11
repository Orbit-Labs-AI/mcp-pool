// Pool configuration (config.json): upstream servers, strategy, and accounts.
import { existsSync } from "node:fs";
import { DEFAULT_BALANCE_REFRESH_SECONDS, normalizeStrategy } from "./cost.mjs";
import { isPlainObject, normalizeUrl, readJsonFile, writeJsonAtomic } from "./fsutil.mjs";
import { getPoolHome, getPoolPaths, sanitizeSlug } from "./paths.mjs";

const CONFIG_VERSION = 1;

/** Pools used until config.json exists. Accounts are added by `mcp-pool login`. */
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

const POOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const ACCOUNT_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function validatePoolName(name) {
  const trimmed = String(name ?? "").trim();
  if (!POOL_NAME_PATTERN.test(trimmed)) {
    throw new Error(`Invalid pool name "${name}". Use letters, digits, '_' or '-' (1-48 chars).`);
  }
  return trimmed;
}

function validateAccountName(name) {
  const trimmed = String(name ?? "").trim();
  if (!ACCOUNT_NAME_PATTERN.test(trimmed)) {
    throw new Error(`Invalid account name "${name}". Use letters, digits, '.', '_', or '-' (1-64 chars).`);
  }
  return trimmed;
}

/** OAuth credential key of an account: the pool name for "primary", else "<pool>-<account>". */
function defaultAuthServerName(poolName, accountName) {
  const slug = sanitizeSlug(accountName);
  return slug === "primary" ? poolName : `${poolName}-${slug}`;
}

export function configExists(home = getPoolHome()) {
  return existsSync(getPoolPaths(home).configPath);
}

function loadPoolConfig(home = getPoolHome()) {
  const { configPath } = getPoolPaths(home);
  if (!existsSync(configPath)) {
    return { version: CONFIG_VERSION, pools: structuredClone(DEFAULT_POOLS) };
  }
  const parsed = readJsonFile(configPath);
  return {
    ...parsed,
    version: parsed.version ?? CONFIG_VERSION,
    pools: isPlainObject(parsed.pools) ? parsed.pools : {},
  };
}

export function savePoolConfig(config, home = getPoolHome()) {
  writeJsonAtomic(getPoolPaths(home).configPath, config, 0o600);
}

export function listPoolNames(home = getPoolHome()) {
  return Object.keys(loadPoolConfig(home).pools);
}

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function normalizeAccount(poolName, account) {
  const budget = Number(account.budget);
  return {
    ...account,
    enabled: account.enabled !== false,
    weight: Math.max(1, Math.floor(Number(account.weight ?? 1) || 1)),
    budget: Number.isFinite(budget) && budget > 0 ? budget : null,
    authType: account.authType || "oauth",
    authServer: account.authServer || defaultAuthServerName(poolName, account.name),
  };
}

function safeStrategy(strategy) {
  try {
    return normalizeStrategy(strategy);
  } catch {
    return "least-in-flight-rr";
  }
}

/** The normalized definition of one pool, with defaults applied. */
export function getPoolSpec(poolName, home = getPoolHome()) {
  validatePoolName(poolName);
  const config = loadPoolConfig(home);
  const spec = config.pools[poolName];
  if (!isPlainObject(spec) || !spec.url) {
    const known = Object.keys(config.pools);
    throw new Error(`Unknown pool "${poolName}". Configured pools: ${known.length ? known.join(", ") : "(none)"}`);
  }
  const accounts = Array.isArray(spec.accounts) ? spec.accounts.filter((a) => isPlainObject(a) && a.name) : [];
  return {
    name: poolName,
    provider: String(spec.provider || poolName).toLowerCase(),
    url: normalizeUrl(spec.url, `URL of pool "${poolName}"`),
    description:
      spec.description || DEFAULT_POOLS[poolName]?.description || `${poolName} (multi-account load-balanced MCP pool)`,
    strategy: safeStrategy(spec.strategy),
    cooldownSeconds: positiveNumber(spec.cooldownSeconds, 120),
    quotaCooldownSeconds: positiveNumber(spec.quotaCooldownSeconds, 1800),
    timeoutSeconds: positiveNumber(spec.timeoutSeconds, 120),
    balanceRefreshSeconds: positiveNumber(spec.balanceRefreshSeconds, DEFAULT_BALANCE_REFRESH_SECONDS),
    oauth: isPlainObject(spec.oauth) ? spec.oauth : {},
    exposure: spec.exposure,
    accounts: accounts.map((account) => normalizeAccount(poolName, account)),
  };
}

function findAccountEntry(pool, accountName) {
  const needle = String(accountName).toLowerCase();
  return (pool.accounts ?? []).find((a) => String(a.name).toLowerCase() === needle);
}

function requirePool(config, poolName) {
  const pool = config.pools[poolName];
  if (!isPlainObject(pool)) {
    throw new Error(`Unknown pool "${poolName}".`);
  }
  pool.accounts = Array.isArray(pool.accounts) ? pool.accounts : [];
  return pool;
}

export function ensureAccountInConfig(poolName, accountName, patch = {}, home = getPoolHome()) {
  const validName = validateAccountName(accountName);
  const config = loadPoolConfig(home);
  const pool = requirePool(config, poolName);
  const existing = findAccountEntry(pool, validName);
  if (existing) {
    Object.assign(existing, patch);
    savePoolConfig(config, home);
    return existing;
  }
  const entry = {
    name: validName,
    authServer: patch.authServer || defaultAuthServerName(poolName, validName),
    enabled: true,
    weight: 1,
    ...patch,
  };
  pool.accounts.push(entry);
  savePoolConfig(config, home);
  return entry;
}

export function removeAccountFromConfig(poolName, accountName, home = getPoolHome()) {
  const config = loadPoolConfig(home);
  const pool = requirePool(config, poolName);
  const entry = findAccountEntry(pool, accountName);
  if (!entry) {
    return undefined;
  }
  pool.accounts = pool.accounts.filter((a) => a !== entry);
  savePoolConfig(config, home);
  return entry;
}

export function setPoolStrategy(poolName, strategy, home = getPoolHome()) {
  const normalized = normalizeStrategy(strategy);
  const config = loadPoolConfig(home);
  requirePool(config, poolName).strategy = normalized;
  savePoolConfig(config, home);
  return normalized;
}

/** Applies `patch` to an account; a field set to undefined is removed. */
export function setAccountPatchInConfig(poolName, accountName, patch, home = getPoolHome()) {
  const config = loadPoolConfig(home);
  const entry = findAccountEntry(requirePool(config, poolName), accountName);
  if (!entry) {
    throw new Error(`Account "${accountName}" not found in pool "${poolName}".`);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete entry[key];
    } else {
      entry[key] = value;
    }
  }
  savePoolConfig(config, home);
  return entry;
}

/** "primary" for an empty pool, then "account-2", "account-3", ... */
export function nextAutoAccountName(poolName, home = getPoolHome()) {
  const names = new Set(getPoolSpec(poolName, home).accounts.map((a) => a.name.toLowerCase()));
  if (!names.has("primary")) {
    return "primary";
  }
  for (let i = 2; i < 1000; i++) {
    if (!names.has(`account-${i}`)) {
      return `account-${i}`;
    }
  }
  return `account-${Date.now()}`;
}
