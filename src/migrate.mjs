// Import from the former pi-only mcp-pool (files under ~/.pi/agent) and removal of its leftovers.
import { cpSync, existsSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_POOLS, configExists, getPoolSpec, listPoolNames, savePoolConfig } from "./config.mjs";
import { PoolCredentialStore } from "./credentials.mjs";
import {
  ensureDir,
  errorMessage,
  isPlainObject,
  readJsonFile,
  readJsonFileLenient,
  writeJsonAtomic,
} from "./fsutil.mjs";
import { withLockSync } from "./lock.mjs";
import { displayPath, getPoolHome, getPoolPaths, sanitizeSlug } from "./paths.mjs";

export function getPiAgentDir(env = process.env) {
  return env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

export function legacyPiPaths(agentDir = getPiAgentDir()) {
  return {
    agentDir,
    configPath: join(agentDir, "mcp-pool.json"),
    authPath: join(agentDir, "mcp-auth.json"),
    statePath: join(agentDir, "mcp-pool-state.json"),
    cachePath: (poolName) => join(agentDir, "cache", `mcp-pool-${sanitizeSlug(poolName)}-cache.json`),
    mcpJsonPath: join(agentDir, "mcp.json"),
    launcherPath: join(agentDir, "bin", "mcp-pool"),
    sourceDir: join(agentDir, "local", "mcp-pool"),
    extensionPath: join(agentDir, "extensions", "mcp-pool.ts"),
  };
}

function expandHome(path) {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** Names of servers in pi's mcp.json that start the legacy launcher. */
function legacyMcpJsonServers(agentDir = getPiAgentDir()) {
  const legacy = legacyPiPaths(agentDir);
  const servers = readJsonFileLenient(legacy.mcpJsonPath).mcpServers;
  if (!isPlainObject(servers)) {
    return [];
  }
  const launcher = resolve(legacy.launcherPath);
  return Object.entries(servers)
    .filter(
      ([, server]) => typeof server?.command === "string" && resolve(agentDir, expandHome(server.command)) === launcher
    )
    .map(([name]) => name);
}

/** Removes mcp.json servers that start the legacy launcher; they would shadow the plugin's servers in pi. */
export function removeLegacyMcpJsonServers(agentDir = getPiAgentDir()) {
  const names = legacyMcpJsonServers(agentDir);
  if (names.length === 0) {
    return [];
  }
  const { mcpJsonPath } = legacyPiPaths(agentDir);
  const config = readJsonFile(mcpJsonPath);
  for (const name of names) {
    delete config.mcpServers[name];
  }
  writeJsonAtomic(mcpJsonPath, config, 0o644);
  return names;
}

export function findLegacyLeftovers(agentDir = getPiAgentDir()) {
  const legacy = legacyPiPaths(agentDir);
  const files = [
    legacy.configPath,
    legacy.statePath,
    legacy.launcherPath,
    legacy.sourceDir,
    legacy.extensionPath,
  ].filter((path) => existsSync(path));
  const servers = legacyMcpJsonServers(agentDir);
  return { files, servers };
}

function migrationConfig(legacyConfig) {
  const pools = isPlainObject(legacyConfig.pools) ? legacyConfig.pools : {};
  for (const [name, pool] of Object.entries(pools)) {
    if (isPlainObject(pool) && !pool.description && DEFAULT_POOLS[name]) {
      pool.description = DEFAULT_POOLS[name].description;
    }
  }
  return { ...legacyConfig, version: legacyConfig.version ?? 1, pools };
}

function importConfig(legacy, home, overwrite, report) {
  if (!existsSync(legacy.configPath)) {
    return;
  }
  if (configExists(home) && !overwrite) {
    report.push(`config: kept ${displayPath(getPoolPaths(home).configPath)} (pass --overwrite to replace it)`);
    return;
  }
  savePoolConfig(migrationConfig(readJsonFile(legacy.configPath)), home);
  report.push(`config: imported ${displayPath(legacy.configPath)}`);
}

/** OAuth states of the configured accounts, keyed as in the store. */
function poolAuthEntries(legacyStates, credentialStore, home) {
  const entries = {};
  for (const poolName of listPoolNames(home)) {
    const spec = getPoolSpec(poolName, home);
    for (const account of spec.accounts) {
      const key = credentialStore.storeKey(account.authServer, spec.url);
      if (legacyStates[key]) {
        entries[key] = legacyStates[key];
      }
    }
  }
  return entries;
}

function importAuth(legacy, home, overwrite, report) {
  if (!existsSync(legacy.authPath)) {
    return;
  }
  const credentialStore = PoolCredentialStore.create(home);
  const entries = poolAuthEntries(readJsonFile(legacy.authPath), credentialStore, home);
  const written = credentialStore.importStates(entries, { overwrite });
  report.push(
    `sign-ins: imported ${written.length} of ${Object.keys(entries).length} account(s) from ${displayPath(legacy.authPath)}`
  );
}

function importFile(source, target, label, overwrite, report) {
  if (!existsSync(source)) {
    return;
  }
  if (existsSync(target) && !overwrite) {
    report.push(`${label}: kept ${displayPath(target)}`);
    return;
  }
  ensureDir(dirname(target));
  cpSync(source, target);
  report.push(`${label}: imported ${displayPath(source)}`);
}

/** Deletes legacy pool sign-ins that the new store holds unchanged; keeps every other mcp-auth.json entry. */
function removeLegacyAuth(legacy, home, report) {
  if (!existsSync(legacy.authPath)) {
    return;
  }
  const credentialStore = PoolCredentialStore.create(home);
  const current = credentialStore.readStates();
  const removed = withLockSync(legacy.authPath, { staleMs: 10_000 }, () => {
    const states = readJsonFile(legacy.authPath);
    const keys = Object.keys(poolAuthEntries(states, credentialStore, home)).filter(
      (key) => JSON.stringify(current[key]) === JSON.stringify(states[key])
    );
    for (const key of keys) {
      delete states[key];
    }
    if (keys.length > 0) {
      writeJsonAtomic(legacy.authPath, states, 0o600);
    }
    return keys.length;
  });
  report.push(`sign-ins: removed ${removed} migrated account(s) from ${displayPath(legacy.authPath)}`);
}

function removeLegacyFiles(legacy, home, report) {
  removeLegacyAuth(legacy, home, report);
  const paths = [legacy.configPath, legacy.statePath, legacy.launcherPath, legacy.sourceDir, legacy.extensionPath];
  for (const poolName of listPoolNames(home)) {
    paths.push(legacy.cachePath(poolName));
  }
  for (const path of paths.filter((p) => existsSync(p))) {
    rmSync(path, { recursive: true, force: true });
    report.push(`removed ${displayPath(path)}`);
  }
  const servers = removeLegacyMcpJsonServers(legacy.agentDir);
  if (servers.length > 0) {
    report.push(`removed ${servers.join(", ")} from ${displayPath(legacy.mcpJsonPath)}`);
  }
}

/**
 * Imports pools, sign-ins, statistics and tool caches of the pi-only mcp-pool. Existing files are
 * kept unless `overwrite`.
 */
export function migrateFromPi({ home = getPoolHome(), agentDir = getPiAgentDir(), overwrite = false } = {}) {
  const legacy = legacyPiPaths(agentDir);
  const target = getPoolPaths(home);
  const report = [];
  try {
    importConfig(legacy, home, overwrite, report);
    importAuth(legacy, home, overwrite, report);
    importFile(legacy.statePath, target.statePath, "statistics", overwrite, report);
    for (const poolName of listPoolNames(home)) {
      importFile(legacy.cachePath(poolName), target.cachePath(poolName), `tool cache (${poolName})`, overwrite, report);
    }
  } catch (error) {
    report.push(`error: ${errorMessage(error)}`);
    return { ok: false, report };
  }
  if (report.length === 0) {
    report.push(`nothing to migrate from ${displayPath(agentDir)}`);
  }
  return { ok: true, report };
}

/** Deletes the legacy files after a migration: the pool sign-ins kept unchanged by the new store,
 * the legacy config, statistics, caches, launcher, source and extension, and its pi mcp.json servers. */
export function removeLegacyInstall({ home = getPoolHome(), agentDir = getPiAgentDir() } = {}) {
  const report = [];
  if (!configExists(home)) {
    return {
      ok: false,
      report: ["error: config.json does not exist yet; run mcp-pool migrate before --remove-legacy"],
    };
  }
  try {
    removeLegacyFiles(legacyPiPaths(agentDir), home, report);
  } catch (error) {
    report.push(`error: ${errorMessage(error)}`);
    return { ok: false, report };
  }
  if (report.length === 0) {
    report.push(`no legacy files in ${displayPath(agentDir)}`);
  }
  return { ok: true, report };
}

export function legacyInstallExists(agentDir = getPiAgentDir()) {
  const legacy = legacyPiPaths(agentDir);
  if (existsSync(legacy.configPath)) {
    return true;
  }
  return Object.keys(readJsonFileLenient(legacy.authPath)).some((key) => key.startsWith("mcp__"));
}
