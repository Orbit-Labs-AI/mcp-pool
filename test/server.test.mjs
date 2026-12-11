import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { savePoolConfig } from "../src/config.mjs";
import { PoolCredentialStore } from "../src/credentials.mjs";
import { ROOT, makeTempDir, signIn, startMockUpstream, testPool } from "./helpers.mjs";

/** A line-delimited JSON-RPC client for `mcp-pool serve <pool>`. */
function startServer(home, poolName) {
  const child = spawn(join(ROOT, "bin", "mcp-pool"), ["serve", poolName], {
    env: { ...process.env, MCP_POOL_HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  const notifications = [];
  let buffer = "";
  let nextId = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) {
        continue;
      }
      const message = JSON.parse(line);
      if (pending.has(message.id)) {
        pending.get(message.id)(message);
      } else {
        notifications.push(message);
      }
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  return {
    notifications,
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        send({ jsonrpc: "2.0", id, method, params });
      });
    },
    notify: (method, params) => send({ jsonrpc: "2.0", method, params }),
    close: () =>
      new Promise((resolve) => {
        child.on("exit", resolve);
        child.stdin.end();
      }),
  };
}

let upstream;
let tmp;
let server;

before(async () => {
  upstream = await startMockUpstream(async ({ token, args }) => ({
    result: {
      _meta: { "ai.exa/usage": { costDollars: 0.007 } },
      content: [{ type: "text", text: `ok:${token}:${args.query}` }],
    },
  }));
  tmp = makeTempDir("mcp-pool-server-");
  const accounts = [
    { name: "primary", authServer: "exa", enabled: true, weight: 1 },
    { name: "babylon", authServer: "exa-babylon", enabled: true, weight: 1 },
  ];
  savePoolConfig({ version: 1, pools: { exa: testPool(upstream.url, accounts) } }, tmp.dir);
  const credentials = PoolCredentialStore.create(tmp.dir);
  signIn(credentials, "exa", upstream.url, "tok_a");
  signIn(credentials, "exa-babylon", upstream.url, "tok_b");
  server = startServer(tmp.dir, "exa");
});

after(async () => {
  await server?.close();
  await upstream?.close();
  tmp?.remove();
});

test("initialize advertises tools, resources and the pool instructions", async () => {
  const { result } = await server.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  server.notify("notifications/initialized");
  assert.equal(result.protocolVersion, "2025-11-25");
  assert.equal(result.serverInfo.name, "mcp-pool-exa");
  assert.ok(result.capabilities.tools.listChanged);
  assert.ok(result.capabilities.resources);
  assert.match(result.instructions, /Mock upstream instructions/);
  assert.match(result.instructions, /exa_pool_status/);
});

test("tools/list adds the account argument and the status tool", async () => {
  const { result } = await server.request("tools/list", {});
  const names = result.tools.map((tool) => tool.name);
  assert.ok(names.includes("web_search_exa"));
  assert.ok(names.includes("exa_pool_status"));
  const search = result.tools.find((tool) => tool.name === "web_search_exa");
  assert.match(search.inputSchema.properties.account.description, /primary, babylon/);
});

test("tools/call routes through the pool and reports the account", async () => {
  const { result } = await server.request("tools/call", {
    name: "web_search_exa",
    arguments: { query: "via-stdio", account: "babylon" },
  });
  assert.equal(result.content[0].text, "ok:tok_b:via-stdio");
  assert.equal(result._meta.poolAccount, "babylon");
  const status = await server.request("tools/call", { name: "exa_pool_status", arguments: {} });
  assert.equal(status.result.structuredContent.activeCount, 2);
  assert.equal(status.result.structuredContent.costUnit, "usd");
  assert.match(status.result.content[0].text, /babylon: ready/);
});

test("resources and errors follow JSON-RPC", async () => {
  const listed = await server.request("resources/list", {});
  assert.equal(listed.result.resources.length, 1);
  const missing = await server.request("tools/call", { arguments: {} });
  assert.equal(missing.error.code, -32602);
  const unknown = await server.request("bogus/method", {});
  assert.equal(unknown.error.code, -32601);
});
