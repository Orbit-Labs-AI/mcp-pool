// Stdio MCP server for one pool. It exposes the upstream tools (with an optional `account` argument)
// plus a <pool>_pool_status tool, and routes every call through the balancer.
import { createInterface } from "node:readline";
import { McpAccountPool } from "./balancer.mjs";
import { formatPoolStatusText } from "./format.mjs";
import { errorMessage, getFileMtimeMs } from "./fsutil.mjs";
import { JSON_RPC_ERROR_CODES, LATEST_PROTOCOL_VERSION, McpError, SUPPORTED_PROTOCOL_VERSIONS } from "../vendor/pi-mcp.mjs";
import { PACKAGE_VERSION, getPoolHome } from "./paths.mjs";

const REDISCOVERY_INTERVAL_MS = 5_000;
const HANDLERS = {
  initialize: "handleInitialize",
  ping: "handlePing",
  "tools/list": "handleToolsList",
  "tools/call": "handleToolsCall",
  "resources/list": "handleResourcesList",
  "resources/templates/list": "handleResourceTemplatesList",
  "resources/read": "handleResourcesRead",
};

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** Adds the optional `account` argument that pins a call to one account. */
function withAccountParameter(tool, accountNames) {
  const schema = tool.inputSchema;
  if (schema?.type !== "object") {
    return tool;
  }
  const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  if (Object.hasOwn(properties, "account")) {
    return tool;
  }
  const configured = accountNames.length > 0 ? ` (configured: ${accountNames.join(", ")})` : "";
  const account = {
    type: "string",
    description: `Optional: pin this call to a specific pool account name${configured}. Omit for automatic multi-account load balancing.`,
  };
  return { ...tool, inputSchema: { ...schema, properties: { ...properties, account } } };
}

function statusTool(poolName) {
  return {
    name: `${poolName}_pool_status`,
    description: `Inspect the multi-account load-balancing pool status for ${poolName}: strategy, per-account spend/budget, active/cooldown state, request counts, remote team/balance telemetry, and duplicate-identity warnings.`,
    inputSchema: {
      type: "object",
      properties: {
        sync: {
          type: "boolean",
          description:
            "Optional: refresh remote team info and (when API/service keys are configured) live balance before returning status.",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  };
}

function toolSignature(tools) {
  return JSON.stringify((tools ?? []).map((tool) => [tool.name, tool.description, tool.inputSchema]));
}

function stringParam(params, key) {
  const value = params?.[key];
  if (typeof value !== "string" || !value) {
    throw new McpError(JSON_RPC_ERROR_CODES.invalidParams, `Missing ${key}`);
  }
  return value;
}

function optionalCursor(params) {
  return typeof params?.cursor === "string" ? params.cursor : undefined;
}

class PoolStdioServer {
  constructor(pool) {
    this.pool = pool;
    this.poolName = pool.poolName;
    this.statusToolName = `${pool.poolName}_pool_status`;
    this.requests = new Map();
    this.discovered = {
      tools: pool.cachedTools ?? [],
      instructions: pool.cachedInstructions,
      hasResources: pool.cachedHasResources ?? false,
    };
    this.clientInitialized = false;
    this.listChangedPending = false;
    this.refreshing = undefined;
    this.rediscoveryTimer = undefined;
    this.shuttingDown = false;
  }

  start() {
    process.on("SIGTERM", () => void this.shutdown());
    process.on("SIGINT", () => void this.shutdown());
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.on("line", (line) => this.onLine(line));
    lines.on("close", () => void this.shutdown());
  }

  sendResult(id, result) {
    writeMessage({ jsonrpc: "2.0", id, result });
  }

  sendError(id, code, message, data) {
    const error = { code, message };
    if (data !== undefined) {
      error.data = data;
    }
    writeMessage({ jsonrpc: "2.0", id, error });
  }

  sendNotification(method, params) {
    writeMessage(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  }

  onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch (error) {
      this.sendError(null, JSON_RPC_ERROR_CODES.parseError, `Parse error: ${errorMessage(error)}`);
      return;
    }
    if (typeof message?.method !== "string") {
      return;
    }
    if (message.id === undefined || message.id === null) {
      this.onNotification(message);
    } else {
      void this.onRequest(message);
    }
  }

  async onRequest({ id, method, params }) {
    const handler = HANDLERS[method];
    if (!handler) {
      this.sendError(id, JSON_RPC_ERROR_CODES.methodNotFound, `Unsupported method: ${method}`);
      return;
    }
    const controller = new AbortController();
    this.requests.set(id, controller);
    try {
      this.sendResult(id, await this[handler](params ?? {}, controller.signal));
    } catch (error) {
      if (error instanceof McpError) {
        this.sendError(id, error.code, error.message, error.data);
      } else {
        this.sendError(id, JSON_RPC_ERROR_CODES.internalError, errorMessage(error));
      }
    } finally {
      this.requests.delete(id);
    }
  }

  onNotification({ method, params }) {
    if (method === "notifications/initialized") {
      this.clientInitialized = true;
      if (this.listChangedPending) {
        this.notifyToolsChanged();
      }
      this.pool.warmAllAccounts();
    } else if (method === "notifications/cancelled" && params?.requestId !== undefined) {
      this.requests.get(params.requestId)?.abort();
    }
  }

  notifyToolsChanged() {
    if (!this.clientInitialized) {
      this.listChangedPending = true;
      return;
    }
    this.listChangedPending = false;
    this.sendNotification("notifications/tools/list_changed");
  }

  instructions() {
    const hint = `Multi-account load balancing is active for ${this.poolName}. Omit "account" for automatic load balancing with failover, or pass "account" to pin a specific account. Call ${this.statusToolName} to inspect accounts and usage.`;
    return this.discovered.instructions ? `${this.discovered.instructions}\n\n${hint}` : hint;
  }

  refreshMetadata() {
    this.refreshing ??= this.discover().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  async discover() {
    const meta = await this.pool.discoverMetadata();
    if (meta.tools.length > 0 || this.discovered.tools.length === 0) {
      const changed = toolSignature(meta.tools) !== toolSignature(this.discovered.tools);
      this.discovered = meta;
      if (changed) {
        this.notifyToolsChanged();
      }
    }
    this.watchForAccounts();
  }

  /** Without any tools yet (no signed-in account), re-discover once config.json or auth.json changes. */
  watchForAccounts() {
    if (this.discovered.tools.length > 0 || this.shuttingDown) {
      clearInterval(this.rediscoveryTimer);
      this.rediscoveryTimer = undefined;
      return;
    }
    if (this.rediscoveryTimer) {
      return;
    }
    const { authPath, configPath } = this.pool.paths;
    const signature = () => `${getFileMtimeMs(authPath)}:${getFileMtimeMs(configPath)}`;
    let seen = signature();
    this.rediscoveryTimer = setInterval(() => {
      const current = signature();
      if (current === seen) {
        return;
      }
      seen = current;
      void this.refreshMetadata();
    }, REDISCOVERY_INTERVAL_MS);
    this.rediscoveryTimer.unref();
  }

  async handleInitialize(params) {
    const requested = params.protocolVersion;
    const protocolVersion =
      typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : LATEST_PROTOCOL_VERSION;
    // With cached tools, answer at once and refresh in the background; otherwise discover first.
    if (this.discovered.tools.length > 0) {
      void this.refreshMetadata().catch(() => undefined);
    } else {
      await this.refreshMetadata();
    }
    const capabilities = { tools: { listChanged: true } };
    if (this.discovered.hasResources) {
      capabilities.resources = {};
    }
    return {
      protocolVersion,
      capabilities,
      serverInfo: { name: `mcp-pool-${this.poolName}`, version: PACKAGE_VERSION },
      instructions: this.instructions(),
    };
  }

  handlePing() {
    return {};
  }

  async handleToolsList() {
    if (this.discovered.tools.length === 0) {
      await this.refreshMetadata();
    }
    this.pool.syncFromDisk();
    const accountNames = this.pool.spec.accounts.filter((a) => a.enabled).map((a) => a.name);
    const tools = this.discovered.tools.map((tool) => withAccountParameter(tool, accountNames));
    return { tools: [...tools, statusTool(this.poolName)] };
  }

  async handleStatusTool(args) {
    const sync = args?.sync === true ? await this.pool.syncRemoteInfo({ force: true }) : undefined;
    const status = this.pool.getStatusSnapshot();
    return {
      content: [{ type: "text", text: formatPoolStatusText(status) }],
      structuredContent: sync ? { ...status, sync } : status,
    };
  }

  progressReporter(progressToken) {
    if (progressToken === undefined) {
      return undefined;
    }
    return (progress) => {
      const params = { progressToken, progress: progress.progress };
      if (progress.total !== undefined) {
        params.total = progress.total;
      }
      if (progress.message !== undefined) {
        params.message = progress.message;
      }
      this.sendNotification("notifications/progress", params);
    };
  }

  async handleToolsCall(params, signal) {
    const name = stringParam(params, "name");
    const args = params.arguments ?? {};
    if (name === this.statusToolName) {
      return this.handleStatusTool(args);
    }
    return this.pool.callTool(name, args, { signal, onProgress: this.progressReporter(params._meta?.progressToken) });
  }

  handleResourcesList(params, signal) {
    const cursor = optionalCursor(params);
    return this.pool.callResourceOp("resources/list", (client) => client.listResourcesPage(cursor, { signal }));
  }

  handleResourceTemplatesList(params, signal) {
    const cursor = optionalCursor(params);
    return this.pool.callResourceOp("resources/templates/list", (client) =>
      client.listResourceTemplatesPage(cursor, { signal })
    );
  }

  handleResourcesRead(params, signal) {
    const uri = stringParam(params, "uri");
    return this.pool.callResourceOp("resources/read", (client) => client.readResource(uri, { signal }));
  }

  async shutdown() {
    if (this.shuttingDown) {
      return;
    }
    this.shuttingDown = true;
    clearInterval(this.rediscoveryTimer);
    for (const controller of this.requests.values()) {
      controller.abort();
    }
    this.requests.clear();
    await this.pool.close();
    process.exit(0);
  }
}

/** Serves one pool over stdio until stdin closes. */
export function runStdioServer(
  poolName,
  { home = getPoolHome(), log = (msg) => process.stderr.write(`${msg}\n`) } = {}
) {
  const pool = McpAccountPool.create({ poolName, home, cwd: process.cwd(), log });
  new PoolStdioServer(pool).start();
}
