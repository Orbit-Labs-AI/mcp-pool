import { JSON_RPC_ERROR_CODES, McpError } from "../../vendor/pi-mcp.mjs";

const CURSOR = "mcp-pool:";
const MAX_OWNERS = 1000;

const cursorOf = (account, cursor) =>
  `${CURSOR}${Buffer.from(JSON.stringify([account, cursor])).toString("base64url")}`;

function parseCursor(cursor) {
  if (!cursor?.startsWith(CURSOR)) return { cursor };
  try {
    const [account, inner] = JSON.parse(Buffer.from(cursor.slice(CURSOR.length), "base64url").toString("utf8"));
    if (typeof account === "string" && typeof inner === "string") return { account, cursor: inner };
  } catch {
    // Not one of ours after all.
  }
  throw new McpError(JSON_RPC_ERROR_CODES.invalidParams, "Invalid cursor");
}

/** @import { ResourcesParts } from "./types.d.mts" */

// A listing goes on only with the account that began it, so its cursor names that account, and what it listed is read
// through the same one.
export class Resources {
  #requests;
  #roster;
  #statistics;
  /** Which account listed a resource, by its URI. */
  #owners = /** @type {Map<string, string>} */ (new Map());

  constructor(/** @type {ResourcesParts} */ { requests, roster, statistics }) {
    this.#requests = requests;
    this.#roster = roster;
    this.#statistics = statistics;
  }

  forget() {
    this.#owners.clear();
  }

  async list(from, options) {
    const { page, account } = await this.#page("resources/list", from, (client, cursor) =>
      client.listResourcesPage(cursor, options),
    );
    for (const resource of Array.isArray(page.resources) ? page.resources : []) {
      this.#owners.delete(resource?.uri);
      this.#owners.set(resource?.uri, account);
    }
    for (const uri of [...this.#owners.keys()].slice(0, -MAX_OWNERS)) this.#owners.delete(uri);
    return page;
  }

  async listTemplates(from, options) {
    const { page } = await this.#page("resources/templates/list", from, (client, cursor) =>
      client.listResourceTemplatesPage(cursor, options),
    );
    return page;
  }

  /** By the account that listed it while that one can take calls, else by any. */
  async read(uri, options) {
    const owner = this.#roster.find(this.#owners.get(uri));
    const account = owner?.enabled && this.#roster.isSignedIn(owner) ? owner.name : undefined;
    const { result } = await this.#request("resources/read", account, (client) => client.readResource(uri, options));
    return result;
  }

  async #page(label, from, list) {
    const { account, cursor } = parseCursor(from);
    const answer = await this.#request(label, account, (client) => list(client, cursor));
    const { result: page } = answer;
    const { name } = answer.account;
    const next = typeof page?.nextCursor === "string" ? { nextCursor: cursorOf(name, page.nextCursor) } : {};
    return { page: { ...page, ...next }, account: name };
  }

  async #request(label, account, run) {
    const round = this.#requests.begin();
    const ask = async (turn) => {
      const answer = await this.#requests.ask(turn, run, { round, label });
      if (!answer.error) this.#statistics.answered(answer.account.name, { startedAt: answer.startedAt });
      else if (account || !answer.failure?.asksNext) throw answer.error;
      else round.failures.push({ account: answer.account, failure: answer.failure });
      return answer.error ? undefined : answer;
    };
    try {
      const answer = await (account ? ask(this.#requests.turnOf(account)) : this.#requests.inTurn(round, ask));
      if (answer) return answer;
      throw this.#requests.noAnswer(round, label);
    } finally {
      round.settle();
    }
  }
}
