import {
  JSON_RPC_ERROR_CODES,
  LATEST_PROTOCOL_VERSION,
  McpError,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "../../vendor/pi-mcp.mjs";
import { isRecord } from "../base/files.mjs";
import { redactKnownSecrets } from "../base/redact.mjs";
import { IDENTITY } from "../identity.mjs";
import { AccountPool } from "../pool/account-pool.mjs";
import { StdioRpc } from "./json-rpc.mjs";
import { callStatusTool, statusTool, statusToolName } from "./status-tool.mjs";

/** Short sessions may end without a search. Avoid connecting or refreshing tokens for them. */
const WARM_UP_AFTER_MS = 5_000;
const TOOLS_LAST_MS = 60 * 60_000;
const LOOK_FOR_ACCOUNTS_MS = 5_000;

function text(params, key) {
  const value = params[key];
  if (typeof value === "string" && value) return value;
  throw new McpError(JSON_RPC_ERROR_CODES.invalidParams, `Missing ${key}`);
}

const cursorIn = ({ cursor }) => (typeof cursor === "string" ? cursor : undefined);

function withPin(tool, accounts) {
  const schema = tool.inputSchema;
  if (schema?.type !== "object") return tool;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (Object.hasOwn(properties, "account")) return tool;
  const configured = accounts.length > 0 ? ` (configured: ${accounts.join(", ")})` : "";
  const account = {
    type: "string",
    description: `Optional: pin this call to a specific pool account name${configured}. Omit for automatic multi-account load balancing.`,
  };
  return { ...tool, inputSchema: { ...schema, properties: { ...properties, account } } };
}

class PoolServer {
  #pool;
  #rpc;
  #discovering = /** @type {Promise<void> | undefined} */ (undefined);
  #watch;
  #isReady = false;
  #hasNews = false;
  #isLeaving = false;

  /** @param {AccountPool} pool */
  constructor(pool) {
    this.#pool = pool;
    pool.catalog.onChange = () => this.#announceTools();
    this.#rpc = new StdioRpc({
      methods: {
        initialize: (params) => this.#initialize(params),
        ping: () => ({}),
        "tools/list": () => this.#listTools(),
        "tools/call": (params, signal) => this.#callTool(params, signal),
        "resources/list": (params, signal) => pool.resources.list(cursorIn(params), { signal }),
        "resources/templates/list": (params, signal) => pool.resources.listTemplates(cursorIn(params), { signal }),
        "resources/read": (params, signal) => pool.resources.read(text(params, "uri"), { signal }),
      },
      notifications: {
        "notifications/initialized": () => this.#ready(),
        "notifications/cancelled": (params) => this.#rpc.cancel(params?.requestId),
      },
    });
  }

  start() {
    this.#rpc.listen(() => void this.#leave());
  }

  async #initialize({ protocolVersion }) {
    const { name, catalog } = this.#pool;
    // Known tools answer at once, and the first connection brings the current ones.
    if (catalog.tools.length === 0) await this.#discover();
    const hint = `Multi-account load balancing is active for ${name}. Omit "account" for automatic load balancing with failover, or pass "account" to pin a specific account. Call ${statusToolName(name)} to inspect accounts and usage.`;
    return {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(protocolVersion)
        ? protocolVersion
        : LATEST_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: true }, ...(catalog.hasResources ? { resources: {} } : {}) },
      serverInfo: { name: `mcp-pool-${name}`, version: IDENTITY.version },
      instructions: catalog.instructions ? `${catalog.instructions}\n\n${hint}` : hint,
    };
  }

  #ready() {
    this.#isReady = true;
    if (this.#hasNews) this.#announceTools();
    setTimeout(() => this.#warmUp(), WARM_UP_AFTER_MS).unref();
  }

  #announceTools() {
    this.#hasNews = !this.#isReady;
    if (this.#isReady) this.#rpc.notify("notifications/tools/list_changed");
  }

  #warmUp() {
    if (this.#isLeaving) return;
    if (Date.now() - this.#pool.catalog.listedAt > TOOLS_LAST_MS) void this.#discover().catch(() => undefined);
    else this.#pool.warmUp();
  }

  #discover() {
    return (this.#discovering ??= this.#pool
      .discover()
      .then(() => this.#watchForAccounts())
      .finally(() => {
        this.#discovering = undefined;
      }));
  }

  /** While nobody could list any tools, a new sign-in or pool is what may bring them. */
  #watchForAccounts() {
    if (this.#pool.catalog.tools.length > 0 || this.#isLeaving) {
      clearInterval(this.#watch);
      this.#watch = undefined;
      return;
    }
    let seen = this.#pool.revision;
    this.#watch ??= setInterval(() => {
      const { revision } = this.#pool;
      if (revision === seen) return;
      seen = revision;
      void this.#discover().catch(() => undefined);
    }, LOOK_FOR_ACCOUNTS_MS).unref();
  }

  async #listTools() {
    this.#pool.refresh();
    const { name, catalog } = this.#pool;
    if (catalog.tools.length === 0) await this.#discover();
    return { tools: [...catalog.tools.map((tool) => withPin(tool, this.#pool.accountNames)), statusTool(name)] };
  }

  async #callTool(params, signal) {
    const tool = text(params, "name");
    const args = params.arguments ?? {};
    if (tool === statusToolName(this.#pool.name)) return callStatusTool(this.#pool, args);
    return this.#pool.callTool(tool, args, {
      signal,
      onProgress: this.#progress(params._meta?.progressToken),
    });
  }

  #progress(progressToken) {
    if (progressToken === undefined) return undefined;
    return ({ progress, total, message }) => {
      const said = message === undefined ? undefined : redactKnownSecrets(message);
      this.#rpc.notify("notifications/progress", { progressToken, progress, total, message: said });
    };
  }

  async #leave() {
    if (this.#isLeaving) return;
    this.#isLeaving = true;
    clearInterval(this.#watch);
    this.#rpc.cancelAll();
    await this.#pool.close({ leaving: true });
    process.exit(0);
  }
}

export function servePool(name) {
  new PoolServer(new AccountPool({ name, log: (message) => process.stderr.write(`${message}\n`) })).start();
}
