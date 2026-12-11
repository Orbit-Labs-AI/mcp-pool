// Multi-account pool: one upstream MCP connection per account, account selection, failover with
// cooldowns, spend accounting, and hot reload of config.json and auth.json.
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { classifyFailure, extractRunIdFromResult } from "./classify.mjs";
import { getPoolSpec } from "./config.mjs";
import { estimatePreCallCost, extractPostCallCost, getPoolCostMeta, roundSpend } from "./cost.mjs";
import { PoolCredentialStore, resolveAccountApiKey } from "./credentials.mjs";
import { errorMessage, getFileMtimeMs } from "./fsutil.mjs";
import { McpClient, McpSessionExpiredError, StreamableHttpTransport } from "../vendor/pi-mcp.mjs";
import { createPoolAuthProvider } from "./oauth.mjs";
import { PACKAGE_VERSION, getPoolHome, getPoolPaths } from "./paths.mjs";
import { selectCandidateAccount } from "./select.mjs";
import { PoolStateStore, loadToolsCache, saveToolsCache } from "./state.mjs";
import { canFetchRemoteBalance, fetchAccountRemoteTelemetry } from "./telemetry.mjs";

const API_KEY_DEFAULTS = {
  exa: { mode: "header", header: "x-api-key", queryParam: "exaApiKey" },
  tavily: { mode: "bearer", header: "Authorization", queryParam: "tavilyApiKey" },
};
const COUNTER_FIELDS = ["requests", "successes", "errors", "rateLimits", "quotaErrors", "lastUsedAt"];

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** URL and headers that carry an account's API key, by provider convention unless configured. */
function apiKeyTransportConfig(provider, baseUrl, account) {
  const apiKey = resolveAccountApiKey(account);
  const defaults = API_KEY_DEFAULTS[provider] ?? API_KEY_DEFAULTS.tavily;
  const url = URL.parse(baseUrl);
  if (!url) {
    throw new Error(`Invalid server URL for account "${account.name}": ${baseUrl}`);
  }
  const mode = account.apiKeyMode || defaults.mode;
  if (mode === "query") {
    url.searchParams.set(account.apiKeyQueryParam || defaults.queryParam, apiKey);
    return { url: url.href, headers: {} };
  }
  if (mode === "header") {
    const header = account.apiKeyHeader || defaults.header;
    const value = header.toLowerCase() === "authorization" ? `Bearer ${apiKey}` : apiKey;
    return { url: url.href, headers: { [header]: value } };
  }
  return { url: url.href, headers: { Authorization: `Bearer ${apiKey}` } };
}

function remainingBudget(account, stats, effectiveSpend) {
  const balance = stats.remoteBalance;
  if (isFiniteNumber(balance?.remaining)) {
    const limit = isFiniteNumber(balance.limit) && balance.limit > 0 ? balance.limit : account.budget;
    const remaining = roundSpend(Math.max(0, balance.remaining - Number(stats.postBalanceSpend || 0)));
    return { remaining, limit };
  }
  if (isFiniteNumber(account.budget) && account.budget > 0) {
    return { remaining: roundSpend(Math.max(0, account.budget - effectiveSpend)), limit: account.budget };
  }
  return { remaining: null, limit: null };
}

function usageCounters(stats) {
  return Object.fromEntries(COUNTER_FIELDS.map((field) => [field, Number(stats[field] || 0)]));
}

function spendBreakdown(stats) {
  return {
    trackedSpend: roundSpend(stats.spend || 0),
    reportedSpend: roundSpend(stats.reportedSpend || 0),
    estimatedSpend: roundSpend(stats.estimatedSpend || 0),
    spendOffset: Number(stats.spendOffset || 0),
    costByTool: stats.costByTool || {},
  };
}

function identityFields(auth) {
  return {
    sub: auth.sub || null,
    teamId: auth.teamId || null,
    email: auth.email || null,
    hasRefresh: auth.hasRefresh ?? null,
    expiresInSec: auth.expiresInSec ?? null,
  };
}

function describeRemoteBalance(stats) {
  const balance = stats.remoteBalance;
  if (!balance) {
    return null;
  }
  const postBalanceSpend = Number(stats.postBalanceSpend || 0);
  const effectiveRemaining =
    typeof balance.remaining === "number" ? roundSpend(Math.max(0, balance.remaining - postBalanceSpend)) : null;
  return { ...balance, postBalanceSpend: roundSpend(postBalanceSpend), effectiveRemaining };
}

/** The first account to show an identity owns it; later accounts with the same identity are duplicates. */
function claimIdentity(owners, identityKey, accountName) {
  if (!identityKey) {
    return null;
  }
  if (owners.has(identityKey)) {
    return owners.get(identityKey);
  }
  owners.set(identityKey, accountName);
  return null;
}

function splitAccountArgument(rawArgs) {
  const args = rawArgs && typeof rawArgs === "object" ? { ...rawArgs } : {};
  const requestedAccount = nonEmptyString(args.account);
  delete args.account;
  return { args, requestedAccount };
}

class UpstreamAccountConnection {
  constructor({ pool, account }) {
    this.pool = pool;
    this.account = account;
    this.client = undefined;
    this.opening = undefined;
    this.tools = [];
    this.instructions = undefined;
    this.hasResources = false;
    this.closed = false;
  }

  async getClient() {
    if (this.closed) {
      throw new Error(`Account "${this.account.name}" connection closed`);
    }
    if (this.client?.connectionState === "connected") {
      return this.client;
    }
    this.opening ??= this.open().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  createTransport() {
    const { spec, credentialStore } = this.pool;
    if (this.account.authType === "api-key") {
      return new StreamableHttpTransport(apiKeyTransportConfig(spec.provider, spec.url, this.account));
    }
    const authProvider = createPoolAuthProvider({
      serverUrl: spec.url,
      authServer: this.account.authServer,
      credentialStore,
      oauthSettings: spec.oauth,
    });
    return new StreamableHttpTransport({ url: spec.url, authProvider });
  }

  async open() {
    const { poolName, spec, cwd } = this.pool;
    const client = new McpClient({
      name: `mcp-pool-${poolName}`,
      version: PACKAGE_VERSION,
      requestTimeoutMs: spec.timeoutSeconds * 1000,
      roots: [{ uri: pathToFileURL(cwd).href, name: basename(cwd) }],
    });
    try {
      await client.connect(this.createTransport());
      client.onClose(() => {
        if (this.client === client) {
          this.client = undefined;
        }
      });
      this.instructions = client.instructions;
      this.hasResources = Boolean(client.serverCapabilities?.resources);
      this.tools = client.serverCapabilities?.tools ? await client.listTools() : [];
      this.client = client;
      return client;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  /** Runs `fn` with a connected client, reconnecting once when the upstream session expired. */
  async withClient(fn) {
    for (let attempt = 1; ; attempt++) {
      const client = await this.getClient();
      try {
        return await fn(client);
      } catch (error) {
        if (!(error instanceof McpSessionExpiredError) || attempt > 1) {
          throw error;
        }
        if (this.client === client) {
          this.client = undefined;
        }
        await client.close().catch(() => undefined);
      }
    }
  }

  async close() {
    this.closed = true;
    const client = this.client;
    this.client = undefined;
    if (client) {
      await client.close().catch(() => undefined);
    }
  }
}

export class McpAccountPool {
  constructor({ poolName, home, cwd, credentialStore, stateStore, log }) {
    this.poolName = poolName;
    this.home = home;
    this.cwd = cwd;
    this.credentialStore = credentialStore;
    this.stateStore = stateStore;
    this.log = log;
    this.paths = getPoolPaths(home);
    this.spec = getPoolSpec(poolName, home);
    this.configMtimeMs = getFileMtimeMs(this.paths.configPath);
    this.authMtimeMs = getFileMtimeMs(this.paths.authPath);
    this.connections = new Map();
    this.inFlight = new Map();
    this.inFlightSpend = new Map();
    this.balanceSyncInFlight = false;
    const cache = loadToolsCache(poolName, home);
    this.cachedTools = cache?.tools;
    this.cachedInstructions = cache?.instructions;
    this.cachedHasResources = cache?.hasResources;
  }

  static create({ poolName, home = getPoolHome(), cwd = process.cwd(), log = () => {} }) {
    const credentialStore = PoolCredentialStore.create(home);
    const stateStore = PoolStateStore.create(home);
    return new McpAccountPool({ poolName, home, cwd, credentialStore, stateStore, log });
  }

  /** Picks up config.json and auth.json changes made by other processes. */
  syncFromDisk() {
    this.reloadConfigIfChanged();
    this.clearAuthFailuresIfAuthChanged();
  }

  reloadConfigIfChanged() {
    const mtime = getFileMtimeMs(this.paths.configPath);
    if (mtime === this.configMtimeMs) {
      return;
    }
    this.configMtimeMs = mtime;
    let next;
    try {
      next = getPoolSpec(this.poolName, this.home);
    } catch (error) {
      this.log(`[mcp-pool:${this.poolName}] Keeping the previous configuration: ${errorMessage(error)}`);
      return;
    }
    const nextAccounts = new Map(next.accounts.filter((a) => a.enabled).map((a) => [a.name, JSON.stringify(a)]));
    for (const [name, conn] of this.connections) {
      const unchanged = nextAccounts.get(name) === JSON.stringify(conn.account) && next.url === this.spec.url;
      if (!unchanged) {
        this.dropConnection(name);
      }
    }
    this.spec = next;
  }

  /** A new sign-in (auth.json changed after the failure) lifts an account's auth failure. */
  clearAuthFailuresIfAuthChanged() {
    const mtime = getFileMtimeMs(this.paths.authPath);
    if (mtime === this.authMtimeMs) {
      return;
    }
    this.authMtimeMs = mtime;
    const snap = this.stateStore.getPoolSnapshot(this.poolName);
    for (const account of this.spec.accounts) {
      const stats = snap.accounts?.[account.name];
      if (!stats?.needsAuth || mtime <= (stats.authMtimeAtFailure || 0)) {
        continue;
      }
      this.stateStore.clearAccountHealth(this.poolName, account.name);
      this.dropConnection(account.name);
    }
  }

  dropConnection(name) {
    const conn = this.connections.get(name);
    if (!conn) {
      return;
    }
    this.connections.delete(name);
    void conn.close();
  }

  getConnection(account) {
    let conn = this.connections.get(account.name);
    if (!conn || conn.closed) {
      conn = new UpstreamAccountConnection({ pool: this, account });
      this.connections.set(account.name, conn);
    }
    return conn;
  }

  isSignedIn(account) {
    return Boolean(this.credentialStore.inspectAccountAuth(account, this.spec.url).authenticated);
  }

  /** An account whose credentials failed stays out until auth.json changes. */
  awaitsReauth(stats) {
    return Boolean(stats?.needsAuth) && this.authMtimeMs <= (stats.authMtimeAtFailure || 0);
  }

  /** Enabled accounts with credentials that have not failed authentication since the last sign-in. */
  getAuthenticatedAccounts() {
    this.syncFromDisk();
    const snap = this.stateStore.getPoolSnapshot(this.poolName);
    return this.spec.accounts.filter(
      (account) => account.enabled && this.isSignedIn(account) && !this.awaitsReauth(snap.accounts?.[account.name])
    );
  }

  /** Candidates split into healthy ones and cooling-down ones, soonest recovery first. */
  getEligibleCandidates(excludeNames = new Set()) {
    const accounts = this.getAuthenticatedAccounts().filter((a) => !excludeNames.has(a.name));
    const snap = this.stateStore.getPoolSnapshot(this.poolName);
    const now = Date.now();
    const healthy = [];
    const coolingDown = [];
    for (const account of accounts) {
      const until = snap.accounts?.[account.name]?.cooldownUntil || 0;
      if (until > now) {
        coolingDown.push({ account, until });
      } else {
        healthy.push(account);
      }
    }
    coolingDown.sort((a, b) => a.until - b.until);
    return { healthy, coolingDown: coolingDown.map((entry) => entry.account) };
  }

  spendStatsFor(account, stats = {}) {
    const effectiveSpend = roundSpend(Math.max(0, Number(stats.spend || 0) + Number(stats.spendOffset || 0)));
    const inFlightSpend = roundSpend(this.inFlightSpend.get(account.name) || 0);
    return { effectiveSpend, inFlightSpend, ...remainingBudget(account, stats, effectiveSpend) };
  }

  pickAccount(excludeNames = new Set()) {
    const { healthy, coolingDown } = this.getEligibleCandidates(excludeNames);
    if (healthy.length === 0) {
      return coolingDown[0];
    }
    const options = { strategy: this.spec.strategy };
    if (this.spec.strategy === "least-spend") {
      const snap = this.stateStore.getPoolSnapshot(this.poolName);
      options.spendStatsMap = new Map(healthy.map((a) => [a.name, this.spendStatsFor(a, snap.accounts?.[a.name])]));
    }
    const nextSlot = (totalWeight) => this.stateStore.nextRoundRobinSlot(this.poolName, totalWeight);
    return selectCandidateAccount(healthy, this.inFlight, nextSlot, options);
  }

  /** Asks for usage telemetry automatically when the upstream tool supports `include_usage`. */
  prepareToolArgs(toolName, args, conn) {
    const toolList = conn?.tools?.length ? conn.tools : this.cachedTools || [];
    const properties = toolList.find((tool) => tool.name === toolName)?.inputSchema?.properties;
    if (properties && Object.hasOwn(properties, "include_usage") && args.include_usage === undefined) {
      return { ...args, include_usage: true };
    }
    return args;
  }

  recordCallCost(toolName, args, result, accountName) {
    const costInfo = extractPostCallCost(this.spec.provider, toolName, args, result);
    const runId = toolName === "agent_run" ? extractRunIdFromResult(result) || nonEmptyString(args.runId) : undefined;
    const recorded = this.stateStore.recordSpend(this.poolName, accountName, {
      toolName,
      reportedCost: costInfo.reportedCost,
      estimatedCost: costInfo.estimatedCost,
      meter: costInfo.meter,
      runId,
    });
    return { cost: recorded.addedSpend, unit: getPoolCostMeta(this.spec.provider).unit, source: costInfo.source };
  }

  maybeRefreshRemoteBalancesInBackground() {
    if (this.balanceSyncInFlight) {
      return;
    }
    const accounts = this.getAuthenticatedAccounts().filter((a) => canFetchRemoteBalance(this.spec.provider, a));
    if (accounts.length === 0) {
      return;
    }
    const snap = this.stateStore.getPoolSnapshot(this.poolName);
    const now = Date.now();
    const ttlMs = Math.max(60_000, Number(this.spec.balanceRefreshSeconds || 300) * 1000);
    const stale = accounts.some((a) => now - (snap.accounts?.[a.name]?.remoteBalance?.fetchedAt || 0) >= ttlMs);
    if (!stale) {
      return;
    }
    this.balanceSyncInFlight = true;
    void this.syncRemoteInfo({ force: false })
      .catch(() => undefined)
      .finally(() => {
        this.balanceSyncInFlight = false;
      });
  }

  async syncAccountTelemetry(account, snap, force, totals) {
    const telemetry = await fetchAccountRemoteTelemetry({
      provider: this.spec.provider,
      account,
      serverUrl: this.spec.url,
      credentialStore: this.credentialStore,
      previousBalance: snap.accounts?.[account.name]?.remoteBalance ?? null,
      force,
      refreshSeconds: this.spec.balanceRefreshSeconds,
    });
    if (telemetry.remoteBalance !== undefined) {
      totals.balanceCount += 1;
    }
    if (telemetry.teamInfo !== undefined) {
      totals.teamInfoCount += 1;
    }
    if (telemetry.remoteBalance !== undefined || telemetry.teamInfo !== undefined) {
      this.stateStore.saveAccountTelemetry(this.poolName, account.name, telemetry);
    }
    for (const error of telemetry.errors) {
      totals.errors.push({ account: account.name, error });
    }
  }

  async syncRemoteInfo({ force = false } = {}) {
    const accounts = this.getAuthenticatedAccounts();
    const snap = this.stateStore.getPoolSnapshot(this.poolName);
    const totals = { balanceCount: 0, teamInfoCount: 0, errors: [] };
    await Promise.allSettled(accounts.map((account) => this.syncAccountTelemetry(account, snap, force, totals)));
    return { pool: this.poolName, checkedAccounts: accounts.length, ...totals };
  }

  async discoverFrom(account) {
    const conn = this.getConnection(account);
    await conn.getClient();
    this.cachedTools = conn.tools;
    this.cachedInstructions = conn.instructions;
    this.cachedHasResources = conn.hasResources;
    saveToolsCache(
      this.poolName,
      { tools: conn.tools, instructions: conn.instructions, hasResources: conn.hasResources },
      this.home
    );
    return {
      tools: conn.tools,
      instructions: conn.instructions,
      hasResources: conn.hasResources,
      sourceAccount: account.name,
    };
  }

  /** Tools, instructions and capabilities from the first account that connects, else from the cache. */
  async discoverMetadata() {
    const tried = new Set();
    let lastError;
    for (let account = this.pickAccount(tried); account; account = this.pickAccount(tried)) {
      tried.add(account.name);
      try {
        return await this.discoverFrom(account);
      } catch (error) {
        lastError = error;
        const classified = this.classify({ error });
        if (classified.kind !== "client_error") {
          this.recordAccountFailure(account, classified);
        }
        this.log(`[mcp-pool:${this.poolName}] Discovery failed on "${account.name}": ${errorMessage(error)}`);
      }
    }
    return {
      tools: this.cachedTools ?? [],
      instructions: this.cachedInstructions,
      hasResources: this.cachedHasResources ?? false,
      sourceAccount: null,
      fromCache: Boolean(this.cachedTools),
      lastError,
    };
  }

  /** Connects the remaining signed-in accounts in the background so that parallel calls start fast. */
  warmAllAccounts() {
    for (const account of this.getAuthenticatedAccounts()) {
      if (this.connections.get(account.name)?.client?.connectionState === "connected") {
        continue;
      }
      this.getConnection(account)
        .getClient()
        .catch((error) => {
          this.log(
            `[mcp-pool:${this.poolName}] Background warm-up failed for "${account.name}": ${errorMessage(error)}`
          );
        });
    }
  }

  findAccountByName(name) {
    const needle = String(name).trim().toLowerCase();
    return this.spec.accounts.find((a) => a.name.toLowerCase() === needle);
  }

  classify({ error, result }) {
    return classifyFailure({
      error,
      result,
      cooldownSeconds: this.spec.cooldownSeconds,
      quotaCooldownSeconds: this.spec.quotaCooldownSeconds,
    });
  }

  recordAccountFailure(account, classified) {
    this.stateStore.recordFailure(this.poolName, account.name, {
      kind: classified.kind,
      cooldownMs: classified.cooldownMs,
      reason: classified.message,
      authMtimeMs: this.authMtimeMs,
    });
  }

  /** Counts an in-flight call and its reserved cost; returns the function that releases both. */
  reserve(name, cost) {
    this.inFlight.set(name, (this.inFlight.get(name) || 0) + 1);
    if (cost > 0) {
      this.inFlightSpend.set(name, roundSpend((this.inFlightSpend.get(name) || 0) + cost));
    }
    return () => {
      const count = (this.inFlight.get(name) || 1) - 1;
      if (count <= 0) {
        this.inFlight.delete(name);
      } else {
        this.inFlight.set(name, count);
      }
      if (cost <= 0) {
        return;
      }
      const rest = roundSpend(Math.max(0, (this.inFlightSpend.get(name) || 0) - cost));
      if (rest <= 1e-9) {
        this.inFlightSpend.delete(name);
      } else {
        this.inFlightSpend.set(name, rest);
      }
    };
  }

  settleResult(account, result, label, started) {
    const classified = this.classify({ result });
    const elapsed = Date.now() - started;
    if (classified?.retryable) {
      this.recordAccountFailure(account, classified);
      this.log(`[mcp-pool:${this.poolName}] ${label} -> ${account.name} (${elapsed}ms, ${classified.kind}, failover)`);
      return { ok: false, retryable: true, classified, result };
    }
    this.stateStore.recordSuccess(this.poolName, account.name);
    this.log(`[mcp-pool:${this.poolName}] ${label} -> ${account.name} (${elapsed}ms, ok)`);
    return { ok: true, result };
  }

  settleError(account, error, label, started) {
    const classified = this.classify({ error });
    if (classified.kind !== "client_error") {
      this.recordAccountFailure(account, classified);
      if (classified.kind === "auth") {
        this.dropConnection(account.name);
      }
    }
    const elapsed = Date.now() - started;
    this.log(
      `[mcp-pool:${this.poolName}] ${label} -> ${account.name} (${elapsed}ms, ${classified.kind}: ${errorMessage(error)})`
    );
    return { ok: false, retryable: classified.retryable, classified, error };
  }

  async executeOnAccount(account, operation, label, { reservedCost = 0 } = {}) {
    const started = Date.now();
    const release = this.reserve(account.name, roundSpend(reservedCost));
    this.stateStore.recordAttemptStart(this.poolName, account.name);
    try {
      const conn = this.getConnection(account);
      const result = await conn.withClient((client) => operation(client, conn));
      return this.settleResult(account, result, label, started);
    } catch (error) {
      return this.settleError(account, error, label, started);
    } finally {
      release();
    }
  }

  finalizeSuccess(toolName, accountName, result, usedArgs) {
    if (toolName === "agent_run") {
      const runId = extractRunIdFromResult(result);
      if (runId) {
        this.stateStore.setRunAffinity(this.poolName, runId, accountName);
      }
    }
    const cost = this.recordCallCost(toolName, usedArgs, result, accountName);
    return {
      ...result,
      _meta: {
        ...result._meta,
        poolAccount: accountName,
        poolCost: cost.cost,
        poolCostUnit: cost.unit,
        poolCostSource: cost.source,
      },
    };
  }

  async attemptToolCall(account, call, label) {
    let usedArgs = call.args;
    const operation = (client, conn) => {
      usedArgs = this.prepareToolArgs(call.toolName, call.args, conn);
      return client.callTool(call.toolName, usedArgs, call.requestOptions);
    };
    const attempt = await this.executeOnAccount(account, operation, label, { reservedCost: call.reservedCost });
    if (attempt.ok) {
      attempt.result = this.finalizeSuccess(call.toolName, account.name, attempt.result, usedArgs);
    }
    return attempt;
  }

  requirePinnedAccount(name) {
    const target = this.findAccountByName(name);
    if (!target) {
      const signedIn = this.getAuthenticatedAccounts().map((a) => a.name);
      throw new Error(
        `Account "${name}" is not configured in pool "${this.poolName}". Authenticated accounts: ${signedIn.join(", ") || "(none)"}.`
      );
    }
    if (!target.enabled) {
      throw new Error(`Account "${target.name}" is disabled in pool "${this.poolName}".`);
    }
    if (!this.isSignedIn(target)) {
      throw new Error(
        `Account "${target.name}" is not signed in. Run "mcp-pool login ${this.poolName} ${target.name}".`
      );
    }
    return target;
  }

  /** A pinned call goes to exactly that account, without silent failover to another one. */
  async callPinned(call, requestedAccount) {
    const attempt = await this.attemptToolCall(
      this.requirePinnedAccount(requestedAccount),
      call,
      `${call.toolName}[pinned]`
    );
    if (attempt.ok || attempt.result) {
      return attempt.result;
    }
    throw attempt.error;
  }

  /** Exa agent_run polls and follow-ups go back to the account that created the run. */
  findStickyAccount(call) {
    if (call.toolName !== "agent_run") {
      return undefined;
    }
    const runId = nonEmptyString(call.args.runId) || nonEmptyString(call.args.previousRunId);
    const owner = runId ? this.stateStore.getRunAffinity(this.poolName, runId) : undefined;
    const account = owner ? this.findAccountByName(owner) : undefined;
    return account?.enabled && this.isSignedIn(account) ? account : undefined;
  }

  /** { value } ends the call (success or a non-retryable result); undefined fails over. */
  async tryAccount(account, call, label, failures) {
    const attempt = await this.attemptToolCall(account, call, label);
    if (attempt.ok) {
      return { value: attempt.result };
    }
    if (!attempt.retryable) {
      if (attempt.result) {
        return { value: attempt.result };
      }
      throw attempt.error;
    }
    failures.push({
      account: account.name,
      kind: attempt.classified?.kind || "error",
      reason: attempt.classified?.message || errorMessage(attempt.error),
    });
    return undefined;
  }

  exhaustedError(toolName, failures) {
    if (failures.length === 0) {
      return new Error(
        `No authenticated accounts available in pool "${this.poolName}". Run "mcp-pool login ${this.poolName}" to sign in.`
      );
    }
    const summary = failures.map((f) => `${f.account} (${f.kind}: ${f.reason})`).join("; ");
    return new Error(`All ${failures.length} account(s) in pool "${this.poolName}" failed for ${toolName}: ${summary}`);
  }

  async callWithFailover(call) {
    const tried = new Set();
    const failures = [];
    const sticky = this.findStickyAccount(call);
    if (sticky) {
      tried.add(sticky.name);
      const outcome = await this.tryAccount(sticky, call, `${call.toolName}[affinity]`, failures);
      if (outcome) {
        return outcome.value;
      }
    }
    for (let account = this.pickAccount(tried); account; account = this.pickAccount(tried)) {
      if (call.requestOptions.signal?.aborted) {
        throw new Error("Tool call aborted");
      }
      tried.add(account.name);
      const outcome = await this.tryAccount(account, call, call.toolName, failures);
      if (outcome) {
        return outcome.value;
      }
    }
    throw this.exhaustedError(call.toolName, failures);
  }

  /** Calls an upstream tool with load balancing, failover and spend accounting. */
  async callTool(toolName, rawArgs = {}, options = {}) {
    this.syncFromDisk();
    const { args, requestedAccount } = splitAccountArgument(rawArgs);
    this.maybeRefreshRemoteBalancesInBackground();
    const call = {
      toolName,
      args,
      reservedCost: estimatePreCallCost(this.spec.provider, toolName, args),
      requestOptions: {
        signal: options.signal,
        timeoutMs: this.spec.timeoutSeconds * 1000,
        onProgress: options.onProgress,
      },
    };
    return requestedAccount ? this.callPinned(call, requestedAccount) : this.callWithFailover(call);
  }

  async callResourceOp(label, operation) {
    this.syncFromDisk();
    const tried = new Set();
    const failures = [];
    for (let account = this.pickAccount(tried); account; account = this.pickAccount(tried)) {
      tried.add(account.name);
      const attempt = await this.executeOnAccount(account, operation, label);
      if (attempt.ok) {
        return attempt.result;
      }
      if (!attempt.retryable) {
        throw attempt.error;
      }
      failures.push(`${account.name}: ${attempt.classified?.message || errorMessage(attempt.error)}`);
    }
    if (failures.length === 0) {
      throw new Error(`No authenticated accounts available in pool "${this.poolName}".`);
    }
    throw new Error(`All accounts failed for ${label}: ${failures.join("; ")}`);
  }

  describeAccount(account, stats, { now, identityOwners }) {
    const auth = this.credentialStore.inspectAccountAuth(account, this.spec.url);
    const spend = this.spendStatsFor(account, stats);
    const cooldownRemainingSec = stats.cooldownUntil > now ? Math.ceil((stats.cooldownUntil - now) / 1000) : 0;
    const needsAuth = this.awaitsReauth(stats);
    const authenticated = Boolean(auth.authenticated);
    return {
      name: account.name,
      authServer: account.authServer,
      authType: account.authType,
      enabled: account.enabled,
      weight: account.weight,
      budget: account.budget,
      authenticated,
      eligible: account.enabled && authenticated && !needsAuth,
      needsAuth,
      connected: this.connections.get(account.name)?.client?.connectionState === "connected",
      inFlight: this.inFlight.get(account.name) || 0,
      inFlightSpend: spend.inFlightSpend,
      cooldownRemainingSec,
      cooldownReason: cooldownRemainingSec > 0 ? stats.cooldownReason : null,
      ...usageCounters(stats),
      lastError: stats.lastError ?? null,
      spend: spend.effectiveSpend,
      ...spendBreakdown(stats),
      remainingBudget: spend.remaining,
      budgetLimit: spend.limit,
      remoteBalance: describeRemoteBalance(stats),
      canFetchRemoteBalance: canFetchRemoteBalance(this.spec.provider, account),
      teamInfo: stats.teamInfo ?? null,
      ...identityFields(auth),
      duplicateOf: claimIdentity(identityOwners, auth.identityKey, account.name),
    };
  }

  getStatusSnapshot() {
    this.syncFromDisk();
    const snap = this.stateStore.getPoolSnapshot(this.poolName);
    const context = { now: Date.now(), identityOwners: new Map() };
    const accounts = this.spec.accounts.map((account) =>
      this.describeAccount(account, snap.accounts?.[account.name] ?? {}, context)
    );
    const eligibleSpends = accounts.filter((a) => a.eligible).map((a) => a.spend);
    const spendSpread = eligibleSpends.length > 1 ? Math.max(...eligibleSpends) - Math.min(...eligibleSpends) : 0;
    return {
      pool: this.poolName,
      provider: this.spec.provider,
      url: this.spec.url,
      strategy: this.spec.strategy,
      costUnit: getPoolCostMeta(this.spec.provider).unit,
      totalSpend: roundSpend(accounts.reduce((sum, a) => sum + a.spend, 0)),
      spendSpread: roundSpend(spendSpread),
      rrCursor: snap.rrCursor || 0,
      activeCount: accounts.filter((a) => a.eligible && a.cooldownRemainingSec === 0).length,
      authenticatedCount: accounts.filter((a) => a.authenticated).length,
      totalConfigured: accounts.length,
      balanceAvailableCount: accounts.filter((a) => a.remainingBudget !== null).length,
      accounts,
    };
  }

  async close() {
    const connections = [...this.connections.values()];
    this.connections.clear();
    await Promise.allSettled(connections.map((conn) => conn.close()));
  }
}
