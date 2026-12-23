import { existsSync } from "node:fs";
import { isRecord } from "../base/files.mjs";
import { poolFiles, poolHome } from "../base/paths.mjs";
import { SharedJson } from "../base/shared-json.mjs";
import {
  accountName,
  accountSpec,
  assertOwnSignIn,
  DEFAULT_POOLS,
  defaultAuthServer,
  findAccount,
  hostTimeoutSeconds,
  poolSpec,
  sharedSignIns,
  strategyNamed,
  UnknownPoolError,
} from "./spec.mjs";

/** @import { ConfigFile } from "./types.d.mts" */

const LOCK = { staleMs: 10_000, waitMs: 15_000, retryMs: 10, keepFresh: false };

/** @returns {ConfigFile} */
function parse(file) {
  if (!file) return { version: 1, pools: structuredClone(DEFAULT_POOLS) };
  return { ...file, version: file.version ?? 1, pools: isRecord(file.pools) ? file.pools : {} };
}

function poolIn(/** @type {ConfigFile} */ config, name) {
  const pool = config.pools[name];
  if (!isRecord(pool)) throw new UnknownPoolError(name, Object.keys(config.pools));
  if (!Array.isArray(pool.accounts)) pool.accounts = [];
  return pool;
}

/** A field set to undefined is removed. */
function editAccount(config, poolName, name, patch, { add = false } = {}) {
  const { accounts } = poolIn(config, poolName);
  const known = findAccount(accounts, name);
  if (!known && !add) throw new Error(`Account "${name}" not found in pool "${poolName}".`);
  const entry = known ?? { name: accountName(name), authServer: undefined, enabled: true, weight: 1 };
  Object.assign(entry, patch);
  if (!known) {
    entry.authServer ||= defaultAuthServer(poolName, entry.name);
    accounts.push(entry);
  }
  if (!known || "authServer" in patch || "authType" in patch) assertOwnSignIn(config, poolName, entry);
  return entry;
}

export class PoolConfig {
  #file;

  constructor(home = poolHome()) {
    this.#file = new SharedJson(poolFiles(home).config, { lock: LOCK, parse });
  }

  get path() {
    return this.#file.path;
  }

  get exists() {
    return existsSync(this.path);
  }

  get poolNames() {
    return Object.keys(this.#file.read().pools);
  }

  /** Also for a pool whose other settings do not read. */
  get servers() {
    return Object.entries(this.#file.read().pools).map(([name, pool]) => ({
      name,
      timeoutSeconds: hostTimeoutSeconds(pool?.timeoutSeconds),
    }));
  }

  get sharedSignIns() {
    return sharedSignIns(this.#file.read());
  }

  pool(name) {
    return poolSpec(this.#file.read(), name);
  }

  /** The account that addAccount() would add, or the error it would throw. */
  planned(poolName, name) {
    return accountSpec(poolName, editAccount(this.#file.read(), poolName, name, {}, { add: true }));
  }

  addAccount(poolName, name, patch = {}) {
    return this.#file.change((config) => editAccount(config, poolName, name, patch, { add: true }));
  }

  changeAccount(poolName, name, patch) {
    return this.#file.change((config) => editAccount(config, poolName, name, patch));
  }

  removeAccount(poolName, name) {
    return this.#file.change((config) => {
      const pool = poolIn(config, poolName);
      const entry = findAccount(pool.accounts, name);
      pool.accounts = pool.accounts.filter((account) => account !== entry);
      return entry;
    });
  }

  async setStrategy(poolName, strategy) {
    const name = strategyNamed(strategy);
    return this.#file.change((config) => {
      poolIn(config, poolName).strategy = name;
      return name;
    });
  }

  replace(next, { overwrite = false } = {}) {
    return this.#file.change((config) => {
      if (this.exists && !overwrite) return false;
      for (const key of Object.keys(config)) delete config[key];
      Object.assign(config, next);
      return true;
    });
  }
}
