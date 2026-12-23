import assert from "node:assert/strict";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Connection } from "../../src/pool/connection.mjs";
import { readJson, writeFiles } from "../support/files.mjs";
import { ACCOUNTS, configure as writeConfig, homeWith, openPool, startPool } from "../support/home.mjs";
import { Upstream } from "../support/upstream.mjs";
import { until } from "../support/wait.mjs";

test("the upstream client neither advertises roots nor returns a local directory", async (t) => {
  const { upstream, pool } = await startPool(t);
  let capabilities;
  let reply;
  upstream.intercept = async (request, response, body) => {
    if (request.method !== "POST") return false;
    const message = JSON.parse(body);
    if (message.method === "initialize") capabilities = message.params.capabilities;
    if (message.method === "tools/list") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write('data: {"jsonrpc":"2.0","id":"roots","method":"roots/list"}\n\n');
      const listing = { jsonrpc: "2.0", id: message.id, result: { tools: upstream.tools } };
      response.end(`data: ${JSON.stringify(listing)}\n\n`);
      return true;
    }
    if (message.id !== "roots") return false;
    reply = message;
    response.writeHead(202).end();
    return true;
  };
  await pool.reach("primary");
  await until(() => reply, "the response to roots/list");
  assert.equal(Object.hasOwn(capabilities, "roots"), false);
  assert.equal(reply.error?.code, -32601, "method not found");
  assert.equal(Object.hasOwn(reply, "result"), false);
});

test("a changed timeout makes new connections, a changed weight of another account does not", async (t) => {
  const { upstream, configure, search } = await startPool(t);
  await search({ account: "primary" });
  configure({}, [{ name: "primary" }, { name: "backup", weight: 2 }, { name: "third" }]);
  await search({ account: "primary" });
  assert.equal(upstream.connections, 1);
  configure({ timeoutSeconds: 30 });
  await search({ account: "primary" });
  assert.equal(upstream.connections, 2);
});

test("a pool that left config.json takes no calls, and one that does not parse for a moment goes on", async (t) => {
  const log = [];
  const { home, upstream, configure } = await startPool(t);
  const pool = openPool(t, home, { log: (line) => log.push(line) });
  const search = () => pool.callTool("web_search_exa", { query: "q" });
  writeFiles(home, { "config.json": "{ half a fi" });
  await search();
  assert.match(log[0], /^\[mcp-pool:exa\] Keeping the previous configuration: Invalid JSON/);
  configure({});
  await search();
  writeConfig(home, {});
  await assert.rejects(search(), /has no accounts/);
  assert.equal(upstream.calls.length, 2);
});

test("a config.json that was replaced is seen, though its time says it is the old one", async (t) => {
  const { pool, home } = await startPool(t);
  const file = join(home, "config.json");
  utimesSync(file, 100, 100);
  assert.equal(pool.status().totalConfigured, 3);
  writeConfig(home, {});
  utimesSync(file, 100, 100);
  assert.equal(pool.status().totalConfigured, 0);
});

test("a call that runs is not cut off when its account's settings change or another call of it is refused", async (t) => {
  const { upstream, configure, search } = await startPool(t);
  const long = Promise.withResolvers();
  upstream.answer = ({ token, args }) => {
    if (args.query === "long") return long.promise;
    return args.query === "refused" && token === "tok_a" ? { status: 403, text: "blocked" } : undefined;
  };
  const running = search({ query: "long", account: "primary" });
  await until(() => upstream.calls.length === 1, "the long call");
  configure(
    {},
    ACCOUNTS.map((account) => ({ ...account, budget: 25 })),
  );
  await search({ account: "primary" });
  await assert.rejects(search({ query: "refused", account: "primary" }));
  long.resolve(undefined);
  assert.equal((await running).content[0].text, "ok:tok_a");
});

test("only the account that the next call goes to connects ahead of it", async (t) => {
  const { pool, statistics, upstream, search } = await startPool(t, { settings: { strategy: "least-spend" } });
  for (const [name, reportedCost] of [
    ["primary", 1],
    ["backup", 0.1],
    ["third", 1],
  ])
    statistics.charge(name, { tool: "web_search_exa", cost: { reportedCost } });
  const connected = () =>
    pool
      .status()
      .accounts.filter((account) => account.connected)
      .map(({ name }) => name);
  pool.warmUp();
  await until(() => connected().length, "the connection");
  assert.deepEqual(connected(), ["backup"]);
  await search();
  assert.deepEqual([upstream.tokens, upstream.connections], [["tok_b"], 1]);
});

/** A connection to `upstream` that takes `timeoutMs` at most. */
const connectionTo = (upstream, timeoutMs, onListed = () => {}) =>
  new Connection({ name: "slow" }, { pool: "exa", timeoutMs, transport: () => ({ url: upstream.url }), onListed });

test("a connection that is closed while it opens leaves nothing open", async (t) => {
  const upstream = await Upstream.start(t, { before: () => delay(100) });
  const connection = connectionTo(upstream, 15_000);
  const opening = connection.client();
  await connection.close();
  await assert.rejects(opening, /connection closed/);
  assert.equal(connection.connected, false);
});

test("a server that never takes the last step of a connection does not hold the call for good", async (t) => {
  const before = async ({ method }) => (method === "notifications/initialized" ? "silence" : undefined);
  const upstream = await Upstream.start(t, { before });
  const startedAt = Date.now();
  await assert.rejects(connectionTo(upstream, 300).client(), /timed out/);
  assert.ok(Date.now() - startedAt < 3_000);
});

test("a session that the server ended is opened anew, once", async (t) => {
  let session = 0;
  const upstream = await Upstream.start(t);
  const { json } = upstream;
  upstream.json = (response, status, body, headers) =>
    json.call(upstream, response, status, body, { "mcp-session-id": String(session), ...headers });
  upstream.intercept = async (request, response) => {
    const sent = request.headers["mcp-session-id"];
    if (sent === undefined || sent === String(session)) return false;
    response.writeHead(404).end();
    return true;
  };
  const connection = connectionTo(upstream, 5_000);
  t.after(() => connection.close());
  const search = () => connection.use((client) => client.callTool("web_search_exa", { query: "q" }, {}));
  await search();
  session += 1;
  assert.match((await search()).content[0].text, /^ok/);
  assert.deepEqual([upstream.connections, upstream.calls.length], [2, 2]);
});

test("the tools that an account listed answer the next start, unless the pool has another server by then", async (t) => {
  const { pool, home, upstream } = await startPool(t);
  assert.deepEqual(pool.catalog.tools, []);
  assert.equal(await pool.discover(), "primary");
  const known = openPool(t, home).catalog;
  assert.deepEqual(
    [known.tools.length, known.hasResources, known.instructions],
    [4, true, "Mock upstream instructions."],
  );
  assert.ok(Date.now() - known.listedAt < 5_000);
  assert.equal(readJson(join(home, "cache", "exa-tools.json")).url, upstream.url);
  const other = homeWith(t, { exa: { url: "https://other.example/mcp", accounts: [] } });
  writeFiles(other, { "cache/exa-tools.json": readJson(join(home, "cache", "exa-tools.json")) });
  assert.deepEqual(openPool(t, other).catalog.tools, []);
});

test("a pool that gets another URL forgets the tools of the old one, and says once when they changed", async (t) => {
  const { pool, configure } = await startPool(t);
  let changes = 0;
  pool.catalog.onChange = () => changes++;
  await pool.discover();
  await pool.discover();
  assert.equal(changes, 1);
  const next = await Upstream.start(t, { tools: [{ name: "other_tool", inputSchema: { type: "object" } }] });
  configure({ url: next.url });
  pool.refresh();
  assert.deepEqual(pool.catalog.tools, []);
});

test("a resource is read by the account that listed it, and any other one by whoever is free", async (t) => {
  const { pool, statistics } = await startPool(t);
  const { resources } = pool;
  const lister = (await resources.list()).resources[0].name.replace("doc-by-", "");
  for (let i = 0; i < 3; i++) assert.equal((await resources.read("mock://doc")).contents[0].text, `read-by:${lister}`);
  const readers = new Set();
  for (let i = 0; i < 3; i++) readers.add((await resources.read("mock://unknown")).contents[0].text);
  assert.equal(readers.size, 3);
  assert.ok(statistics.of("primary").successes > 0);
});

for (const operation of ["read", "next page"]) {
  test(`a resource ${operation} does not use an account disabled since the listing`, async (t) => {
    const { pool, configure, statistics } = await startPool(t, { accounts: [{ name: "primary" }] });
    const { resources } = pool;
    const first = await resources.list();
    configure({}, [{ name: "primary", enabled: false }]);
    const request = operation === "read" ? resources.read("mock://doc") : resources.list(first.nextCursor);
    await assert.rejects(request, /disabled/);
    assert.equal(statistics.of("primary").requests, 1);
  });
}

test("a listing goes on with the account that began it", async (t) => {
  const { resources } = (await startPool(t)).pool;
  const first = await resources.list();
  const lister = first.resources[0].name.replace("doc-by-", "");
  for (let i = 0; i < 3; i++) {
    const next = await resources.list(first.nextCursor);
    assert.deepEqual([next.resources[0].name, next.nextCursor], [`doc2-by-${lister}`, undefined]);
  }
  await assert.rejects(resources.list("mcp-pool:not-base64-json"), /Invalid cursor/);
});
