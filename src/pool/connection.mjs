import { McpClient, McpSessionExpiredError, McpTimeoutError, StreamableHttpTransport } from "../../vendor/pi-mcp.mjs";
import { IDENTITY } from "../identity.mjs";

/** @import { Account, ConnectionOptions } from "./types.d.mts" */

function withinTime(work, ms, giveUp) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      giveUp();
      reject(new McpTimeoutError(ms));
    }, ms).unref();
  });
  work.catch(() => undefined);
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

export class Connection {
  #options;
  #client;
  #transport;
  #opening = /** @type {Promise<any> | undefined} */ (undefined);
  #closed = false;
  #retired = false;
  #running = 0;
  tools = /** @type {any[]} */ ([]);

  constructor(/** @type {Account} */ account, /** @type {ConnectionOptions} */ options) {
    this.account = account;
    this.#options = options;
  }

  get closed() {
    return this.#closed;
  }

  get connected() {
    return this.#client?.connectionState === "connected";
  }

  /** None for an account with an API key. */
  get lastToken() {
    return this.#transport?.lastToken;
  }

  async client() {
    this.#assertOpen();
    if (this.connected) return this.#client;
    this.#opening ??= this.#open().finally(() => {
      this.#opening = undefined;
    });
    return this.#opening;
  }

  async use(run) {
    this.#running += 1;
    try {
      for (let again = false; ; again = true) {
        const client = await this.client();
        try {
          return await run(client);
        } catch (error) {
          if (again || !(error instanceof McpSessionExpiredError)) throw error;
          if (this.#client === client) this.#client = undefined;
          await client.close().catch(() => undefined);
        }
      }
    } finally {
      this.#running -= 1;
      if (this.#retired) this.retire();
    }
  }

  /** Closes when nothing runs on it any more: a paid call that is cut off loses its result. */
  retire() {
    this.#retired = true;
    if (this.#running === 0) void this.close();
  }

  async close() {
    this.#closed = true;
    const client = this.#client;
    this.#client = undefined;
    await client?.close().catch(() => undefined);
  }

  #assertOpen() {
    if (this.#closed) throw new Error(`Account "${this.account.name}" connection closed`);
  }

  async #open() {
    const { pool, timeoutMs, transport, onListed } = this.#options;
    const client = new McpClient({
      name: `mcp-pool-${pool}`,
      version: IDENTITY.version,
      requestTimeoutMs: timeoutMs,
    });
    const setUp = async () => {
      this.#transport = new StreamableHttpTransport(transport());
      await client.connect(this.#transport);
      return client.serverCapabilities?.tools ? client.listTools() : [];
    };
    try {
      // The client sets no limit to the last step, a notification: an upstream that never took it held the call for good.
      this.tools = await withinTime(setUp(), timeoutMs, () => void client.close().catch(() => undefined));
      this.#assertOpen();
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
    client.onClose(() => {
      if (this.#client === client) this.#client = undefined;
    });
    this.#client = client;
    const { instructions, serverCapabilities } = client;
    onListed({ tools: this.tools, instructions, hasResources: Boolean(serverCapabilities?.resources) });
    return client;
  }
}

export class Connections {
  #all = /** @type {Map<string, Connection>} */ (new Map());
  #create;

  constructor(/** @type {(account: Account) => Connection} */ create) {
    this.#create = create;
  }

  of(account) {
    const known = this.#all.get(account.name);
    if (known && !known.closed) return known;
    const connection = this.#create(account);
    this.#all.set(account.name, connection);
    return connection;
  }

  isConnected(name) {
    return this.#all.get(name)?.connected ?? false;
  }

  /** The calls that run finish on the old one. */
  drop(name) {
    this.#all.get(name)?.retire();
    this.#all.delete(name);
  }

  dropUnless(fits) {
    for (const [name, { account }] of this.#all) if (!fits(account)) this.drop(name);
  }

  async close() {
    const connections = [...this.#all.values()];
    this.#all.clear();
    await Promise.allSettled(connections.map((connection) => connection.close()));
  }
}
