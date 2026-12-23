import { isDeepStrictEqual } from "node:util";
import { revisionOf } from "../base/files.mjs";
import { poolFiles, poolHome } from "../base/paths.mjs";
import { errorMessage, redactData, redactKnownSecrets, redactSecrets } from "../base/redact.mjs";
import { PoolConfig } from "../store/config.mjs";
import { refreshesSettled } from "../store/refresh-lock.mjs";
import { SignInStore } from "../store/sign-ins.mjs";
import { Statistics } from "../store/statistics.mjs";
import { Balances } from "./balances.mjs";
import { ToolCatalog } from "./catalog.mjs";
import { Connection, Connections } from "./connection.mjs";
import { LiveSpec } from "./live-spec.mjs";
import { Load } from "./load.mjs";
import { Picker } from "./picker.mjs";
import { Requests } from "./requests.mjs";
import { Resources } from "./resources.mjs";
import { Roster } from "./roster.mjs";
import { statusOf } from "./status.mjs";
import { ToolCalls } from "./tool-calls.mjs";

/** @import { Account, CallOptions, PoolOptions } from "./types.d.mts" */

/** Any other setting can change under a connection. */
const connectionSettings = ({ url, provider, timeoutSeconds, oauth }) => [url, provider, timeoutSeconds, oauth];

export class AccountPool {
  #live;
  #files;
  #parts;
  #requests;
  #calls;
  #log;

  constructor(/** @type {PoolOptions} */ { name, home = poolHome(), log = () => {} }) {
    this.name = name;
    this.#log = (message) => void log(redactSecrets(`[mcp-pool:${name}] ${message}`));
    this.#files = poolFiles(home);
    this.#live = new LiveSpec(new PoolConfig(home), name, this.#log);
    const spec = () => this.#live.current;
    const statistics = new Statistics(home).pool(name);
    const roster = new Roster({ spec, signIns: SignInStore.in(home), statistics });
    const load = new Load();
    const picker = new Picker({ spec, roster, statistics, load });
    const balances = new Balances({ spec, roster, statistics });
    this.catalog = new ToolCatalog(this.#files.tools(name), spec().url);
    const connections = new Connections(
      (account) =>
        new Connection(account, {
          pool: name,
          timeoutMs: spec().timeoutSeconds * 1000,
          transport: () => roster.credential(account).transport(),
          onListed: (listing) => this.catalog.update(redactData(listing, redactKnownSecrets)),
        }),
    );
    this.#parts = { spec, statistics, roster, load, picker, balances, connections };
    this.#requests = new Requests({ ...this.#parts, refresh: () => this.refresh(), log: this.#log });
    this.#calls = new ToolCalls({ spec, requests: this.#requests, roster, catalog: this.catalog, statistics });
    this.resources = new Resources({ requests: this.#requests, roster, statistics });
  }

  get accountNames() {
    return this.#parts.roster.accounts.filter(({ enabled }) => enabled).map(({ name }) => name);
  }

  /** Changes when somebody changes the pools, or signs in or out. */
  get revision() {
    return `${revisionOf(this.#files.config)}|${revisionOf(this.#files.auth)}`;
  }

  refresh() {
    const { connections, roster } = this.#parts;
    const before = this.#live.current;
    if (this.#live.refresh()) {
      const now = this.#live.current;
      const isSame = isDeepStrictEqual(connectionSettings(before), connectionSettings(now));
      connections.dropUnless(
        (account) => isSame && now.accounts.some((other) => other.enabled && isDeepStrictEqual(other, account)),
      );
      if (before.url !== now.url) this.resources.forget();
      this.catalog.moveTo(now.url);
    }
    for (const { name } of roster.takeUpSignIns()) connections.drop(name);
  }

  callTool(tool, args = {}, /** @type {CallOptions} */ options = {}) {
    this.refresh();
    this.#parts.balances.refreshSoon();
    return this.#calls.call(tool, args, options);
  }

  /** Says which account was let in. */
  async discover() {
    const round = this.#requests.begin();
    try {
      const connect = async () => true;
      const request = { round, label: "discovery", counts: false };
      return await this.#requests.inTurn(
        round,
        async (turn) => ((await this.#requests.ask(turn, connect, request)).error ? undefined : turn.account.name),
        { evenResting: true },
      );
    } finally {
      round.settle();
    }
  }

  warmUp() {
    const account = this.#parts.picker.upcoming;
    if (!account) return;
    this.reach(account.name).catch((error) => {
      this.#log(`warm-up of "${account.name}" failed: ${errorMessage(error)}`);
    });
  }

  async reach(name) {
    const { roster, connections } = this.#parts;
    const connection = connections.of(/** @type {Account} */ (roster.find(name)));
    await connection.client();
    return connection.tools;
  }

  syncBalances() {
    this.refresh();
    return this.#parts.balances.sync({ force: true });
  }

  status() {
    this.refresh();
    return statusOf(this.#parts);
  }

  noticeSignedOut(name) {
    return this.#parts.statistics.noticeSignedOut(name);
  }

  /** `leaving`: the process exits next, so token refreshes under way finish first and no other one starts. */
  async close({ leaving = false } = {}) {
    const { connections, statistics } = this.#parts;
    await Promise.allSettled([
      connections.close(),
      statistics.flush({ waitMs: 3_000 }),
      ...(leaving ? [refreshesSettled({ last: true })] : []),
    ]);
  }
}
