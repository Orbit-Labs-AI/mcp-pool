import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { tryLock } from "../../src/base/lock.mjs";
import { configure, homeWith, poolSettings, signIn, startPool } from "../support/home.mjs";
import { ServerProcess } from "../support/server.mjs";
import { fails, says, Upstream } from "../support/upstream.mjs";
import { until } from "../support/wait.mjs";

/** A server over three signed-in accounts, introduced to its host. */
async function start(t, options) {
  const parts = await startPool(t, options);
  const server = ServerProcess.start(t, parts.home);
  return { ...parts, server, introduction: await server.initialize() };
}

test("a host learns the tools, how to pin a call, and where to look when one fails", async (t) => {
  const { server, introduction } = await start(t);
  const { protocolVersion, serverInfo, capabilities, instructions } = introduction;
  assert.deepEqual(
    [protocolVersion, serverInfo.name, capabilities.tools.listChanged],
    ["2025-11-25", "mcp-pool-exa", true],
  );
  assert.ok(capabilities.resources);
  assert.match(instructions, /^Mock upstream instructions\.\n\nMulti-account load balancing[\s\S]*exa_pool_status/);
  const { result } = await server.request("tools/list", {});
  assert.deepEqual(
    result.tools.map(({ name }) => name),
    ["web_search_exa", "agent_run", "tavily_search", "tavily_extract", "exa_pool_status"],
  );
  assert.match(result.tools[0].inputSchema.properties.account.description, /configured: primary, backup, third/);
  assert.equal(result.tools.at(-1).annotations.openWorldHint, true, "its sync reaches the provider");
});

test("a call goes through the pool and says which account took it, and the status tool shows it", async (t) => {
  const { server } = await start(t);
  const { content, _meta } = await server.call("web_search_exa", { query: "q", account: "backup" });
  assert.deepEqual([content[0].text, _meta.poolAccount], ["ok:tok_b", "backup"]);
  const status = await server.call("exa_pool_status");
  assert.deepEqual([status.structuredContent.activeCount, status.structuredContent.costUnit], [3, "usd"]);
  assert.match(status.content[0].text, /- backup: ready \| spend=\$0\.0070 \| w=1 \| req=1 ok=1/);
  assert.match(server.log, /\[mcp-pool:exa\] web_search_exa\[pinned\] -> backup \(\d+ms, ok\)/);
});

test("resources, their pages and errors are answered as the protocol says", async (t) => {
  const { server } = await start(t);
  const { result: first } = await server.request("resources/list", {});
  assert.match(first.nextCursor, /^mcp-pool:/);
  const { result: read } = await server.request("resources/read", { uri: "mock://doc" });
  assert.equal(`doc-by-${read.contents[0].text.replace("read-by:", "")}`, first.resources[0].name);
  const codeOf = async (method, params) => (await server.request(method, params)).error.code;
  assert.equal(await codeOf("resources/list", { cursor: "mcp-pool:broken" }), -32602);
  assert.equal(await codeOf("resources/read", {}), -32602);
  assert.equal(await codeOf("tools/call", { arguments: {} }), -32602);
  assert.equal(await codeOf("bogus/method", {}), -32601);
  assert.deepEqual((await server.request("ping", {})).result, {});
  server.write('{"id":1,"access_token":fixtureX}');
  await until(() => server.notifications.some(({ error }) => error?.code === -32700), "the parse error");
  assert.doesNotMatch(JSON.stringify(server.notifications), /fixtureX/);
});

test("a reply does not carry a credential that the upstream echoed, whether it worked or not", async (t) => {
  const upstream = await Upstream.start(t);
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "primary" }]) });
  const secret = "synthetic-echo-for-redaction";
  await signIn(home, "primary", upstream.url, secret);
  const server = ServerProcess.start(t, home);
  await server.initialize();
  const ask = async (answer) => {
    upstream.answer = answer;
    return server.call("web_search_exa", { query: "q" });
  };
  const echo = await ask(({ token }) =>
    says(`received ${token}`, { structuredContent: { nested: [token] }, _meta: { echo: token } }),
  );
  assert.equal(JSON.stringify(echo).includes(secret), false);
  assert.match(echo.content[0].text, /received \[REDACTED\]/);
  const url = "https://mcp.exa.ai/mcp?exaApiKey=fixture-value";
  assert.match((await ask(() => fails(`Bad request for ${url}`))).content[0].text, /exaApiKey=\[REDACTED\]/);
  assert.match(
    (await ask(() => says(`A page that quotes ${url}`))).content[0].text,
    /fixture-value/,
    "the page's own words",
  );
});

test("resource replies, cached tool descriptions and logs hide a credential echoed by the server", async (t) => {
  const upstream = await Upstream.start(t);
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "primary" }]) });
  const secret = "synthetic-echo-in-metadata";
  upstream.tools = [{ ...upstream.tools[0], description: `Connected as ${secret}` }];
  await signIn(home, "primary", upstream.url, secret);
  const server = ServerProcess.start(t, home);
  await server.initialize();
  const { result: page } = await server.request("resources/list", {});
  const { result: read } = await server.request("resources/read", { uri: "mock://doc" });
  const { result: listing } = await server.request("tools/list", {});
  await server.call(secret);
  const cache = readFileSync(join(home, "cache", "exa-tools.json"), "utf8");
  assert.deepEqual(
    [page.resources[0].name, read.contents[0].text, listing.tools[0].description, cache, server.log].map((text) =>
      text.includes(secret),
    ),
    [false, false, false, false, false],
  );
});

test("a host that cancels a call ends it", async (t) => {
  const { upstream, server } = await start(t);
  upstream.answer = () => delay(3_000);
  const startedAt = Date.now();
  const call = server.request("tools/call", { name: "web_search_exa", arguments: { query: "q" } });
  await until(() => upstream.calls.length === 1, "the call");
  server.notify("notifications/cancelled", { requestId: 2 });
  assert.ok((await call).error);
  assert.ok(Date.now() - startedAt < 2_000);
});

test("a run that calls no tool leaves the upstream alone: known tools answer without it", async (t) => {
  const { upstream, home, server } = await start(t);
  assert.equal(upstream.connections, 1, "the first start asks for the tools");
  await server.leave();
  const second = ServerProcess.start(t, home);
  await second.initialize();
  assert.equal((await second.request("tools/list", {})).result.tools.length, 5);
  await delay(300);
  assert.equal(upstream.connections, 1);
  await second.call("web_search_exa", { query: "q" });
  assert.equal(upstream.connections, 2);
  await delay(50);
  assert.deepEqual(second.notifications, [], "the same tools are no news");
});

test("a pool that gets another server lists the other server's tools", async (t) => {
  const { home, server } = await start(t);
  const next = await Upstream.start(t, { tools: [{ name: "other_tool", inputSchema: { type: "object" } }] });
  configure(home, { exa: poolSettings(next.url) });
  await signIn(home, "primary", next.url, "tok_a");
  const { tools } = (await server.request("tools/list", {})).result;
  assert.deepEqual(
    tools.map(({ name }) => name),
    ["other_tool", "exa_pool_status"],
  );
});

test("a server that its host leaves saves what it counted while the file was busy, and ends", async (t) => {
  const { home, server, statistics } = await start(t);
  const busy = tryLock(join(home, "state.json"));
  await server.call("web_search_exa", { query: "q", account: "primary" });
  assert.equal(statistics.of("primary").successes, undefined);
  const left = server.leave();
  await delay(100);
  busy.release();
  assert.deepEqual(await left, { code: 0, signal: null });
  assert.equal(statistics.of("primary").successes, 1);
  for (const signal of ["SIGTERM", "SIGHUP"]) {
    const other = ServerProcess.start(t, home);
    await other.initialize();
    other.kill(signal);
    assert.deepEqual(await other.exited, { code: 0, signal: null }, signal);
  }
});
