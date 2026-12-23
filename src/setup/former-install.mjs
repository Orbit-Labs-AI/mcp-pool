import { chmodSync, cpSync, existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ensureDir, isRecord, peekJson, readJson, writeJson } from "../base/files.mjs";
import { displayPath, expandHome, piAgentDir, poolFiles, slug } from "../base/paths.mjs";
import { errorMessage } from "../base/redact.mjs";
import { SharedJson } from "../base/shared-json.mjs";
import { PoolConfig } from "../store/config.mjs";
import { SignInStore } from "../store/sign-ins.mjs";
import { DEFAULT_POOLS, findAccount, listedAccounts } from "../store/spec.mjs";

/** @import { Outcome } from "./types.d.mts" */

const recordOf = (value) => (isRecord(value) ? value : {});

/** Each step adds lines to the report, up to the first that fails. @returns {Promise<Outcome>} */
async function reporting(work, nothing) {
  const report = [];
  try {
    await work(report);
  } catch (error) {
    return { ok: false, report: [...report, `error: ${errorMessage(error)}`] };
  }
  return { ok: true, report: report.length > 0 ? report : [nothing] };
}

/** The mcp-pool that only Pi had, before this package. */
export class FormerInstall {
  #folder;
  #files;

  constructor(folder = piAgentDir()) {
    this.#folder = folder;
    this.#files = {
      config: join(folder, "mcp-pool.json"),
      auth: join(folder, "mcp-auth.json"),
      state: join(folder, "mcp-pool-state.json"),
      servers: join(folder, "mcp.json"),
      launcher: join(folder, "bin", "mcp-pool"),
      source: join(folder, "local", "mcp-pool"),
      extension: join(folder, "extensions", "mcp-pool.ts"),
      tools: (pool) => join(folder, "cache", `mcp-pool-${slug(pool)}-cache.json`),
    };
  }

  get launcher() {
    return resolve(this.#files.launcher);
  }

  get exists() {
    return (
      existsSync(this.#files.config) || Object.keys(peekJson(this.#files.auth)).some((key) => key.startsWith("mcp__"))
    );
  }

  get leftovers() {
    const { config, state, launcher, source, extension } = this.#files;
    return [
      ...[config, state, launcher, source, extension].filter((path) => existsSync(path)).map(displayPath),
      ...this.#servers.map((name) => `mcp.json server "${name}"`),
    ];
  }

  get #servers() {
    const startsIt = (command) =>
      typeof command === "string" && resolve(this.#folder, expandHome(command)) === this.launcher;
    const { mcpServers } = peekJson(this.#files.servers);
    return Object.entries(recordOf(mcpServers)).flatMap(([name, server]) => (startsIt(server?.command) ? [name] : []));
  }

  /** mcp.json may hold the secrets of other servers: afterwards only its owner can read it. */
  removeServers() {
    const names = this.#servers;
    if (names.length === 0) return [];
    const config = recordOf(readJson(this.#files.servers));
    for (const name of names) delete config.mcpServers[name];
    writeJson(this.#files.servers, config);
    return names;
  }

  importInto(home, { overwrite = false } = {}) {
    const work = async (report) => {
      const config = new PoolConfig(home);
      const target = poolFiles(home);
      await this.#importConfig(config, overwrite, report);
      await this.#importSignIns(config, home, overwrite, report);
      this.#importFile(this.#files.state, target.state, "statistics", overwrite, report);
      for (const pool of config.poolNames)
        this.#importFile(this.#files.tools(pool), target.tools(pool), `tool cache (${pool})`, overwrite, report);
    };
    return reporting(work, `nothing to migrate from ${displayPath(this.#folder)}`);
  }

  async remove(home) {
    const config = new PoolConfig(home);
    if (!config.exists)
      return {
        ok: false,
        report: ["error: config.json does not exist yet; run mcp-pool migrate before --remove-legacy"],
      };
    return reporting((report) => this.#remove(config, home, report), `no legacy files in ${displayPath(this.#folder)}`);
  }

  async #importConfig(config, overwrite, report) {
    const former = readJson(this.#files.config);
    if (!former) return;
    const pools = recordOf(former.pools);
    for (const [name, pool] of Object.entries(pools))
      if (isRecord(pool)) pool.description ||= DEFAULT_POOLS[name]?.description;
    const isTaken = await config.replace({ ...former, version: former.version ?? 1, pools }, { overwrite });
    report.push(
      isTaken
        ? `config: imported ${displayPath(this.#files.config)}`
        : `config: kept ${displayPath(config.path)} (pass --overwrite to replace it)`,
    );
  }

  /** mcp-auth.json also holds the sign-ins of Pi's other servers. */
  #signInsIn(states, config, store) {
    const keys = config.poolNames.flatMap((name) => {
      const { accounts, url } = config.pool(name);
      return accounts.map(({ authServer }) => store.key(authServer, url));
    });
    return Object.fromEntries(keys.filter((key) => states[key]).map((key) => [key, states[key]]));
  }

  async #importSignIns(config, home, overwrite, report) {
    const former = readJson(this.#files.auth);
    if (!former) return;
    const store = SignInStore.in(home);
    const signIns = this.#signInsIn(former, config, store);
    const taken = await store.take(signIns, { overwrite });
    const all = Object.keys(signIns).length;
    report.push(`sign-ins: imported ${taken} of ${all} account(s) from ${displayPath(this.#files.auth)}`);
  }

  #importFile(source, target, label, overwrite, report) {
    if (!existsSync(source)) return;
    if (existsSync(target) && !overwrite) return void report.push(`${label}: kept ${displayPath(target)}`);
    ensureDir(dirname(target));
    cpSync(source, target);
    chmodSync(target, 0o600);
    report.push(`${label}: imported ${displayPath(source)}`);
  }

  async #remove(config, home, report) {
    await this.#removeSignIns(config, home, report);
    const { config: pools, state, launcher, source, extension, tools } = this.#files;
    const missing = this.#notTakenOver(config, home);
    if (missing.length > 0)
      report.push(
        `kept ${displayPath(pools)} and ${displayPath(state)}: ${missing.join(", ")} exist only there; migrate them first`,
      );
    const data = missing.length > 0 ? [] : [pools, state];
    for (const path of [...data, launcher, source, extension, ...config.poolNames.map(tools)]) {
      if (!existsSync(path)) continue;
      rmSync(path, { recursive: true, force: true });
      report.push(`removed ${displayPath(path)}`);
    }
    const servers = this.removeServers();
    if (servers.length > 0) report.push(`removed ${servers.join(", ")} from ${displayPath(this.#files.servers)}`);
  }

  /** Only those that the new store holds unchanged. */
  async #removeSignIns(config, home, report) {
    if (!existsSync(this.#files.auth)) return;
    const store = SignInStore.in(home);
    const file = new SharedJson(this.#files.auth, { lock: { staleMs: 10_000, waitMs: 10_000, keepFresh: false } });
    const removed = await file.change((states) => {
      const keys = Object.keys(this.#signInsIn(states, config, store)).filter((key) =>
        isDeepStrictEqual(store.states[key], states[key]),
      );
      for (const key of keys) delete states[key];
      return keys.length;
    });
    report.push(`sign-ins: removed ${removed} migrated account(s) from ${displayPath(this.#files.auth)}`);
  }

  /** What existed already was kept, not merged: some may be left in the former files only. */
  #notTakenOver(config, home) {
    const formerPools = Object.entries(recordOf(peekJson(this.#files.config).pools));
    const accounts = formerPools.flatMap(([name, pool]) => {
      if (!config.poolNames.includes(name)) return [name];
      const known = config.pool(name).accounts;
      return listedAccounts(pool).flatMap((account) =>
        findAccount(known, account.name) ? [] : [`${name}/${account.name}`],
      );
    });
    const saved = recordOf(peekJson(poolFiles(home).state).pools);
    const formerStatistics = Object.entries(recordOf(peekJson(this.#files.state).pools));
    const statistics = formerStatistics.flatMap(([name, pool]) => {
      const known = recordOf(recordOf(saved[name]).accounts);
      const only = Object.keys(recordOf(recordOf(pool).accounts)).filter((account) => !Object.hasOwn(known, account));
      return only.map((account) => `${name}/${account} statistics`);
    });
    return [...accounts, ...statistics];
  }
}
