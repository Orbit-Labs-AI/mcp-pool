import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { McpAccountPool } from "../src/balancer.mjs";
import { savePoolConfig, setPoolStrategy } from "../src/config.mjs";
import { PoolCredentialStore } from "../src/credentials.mjs";
import { makeTempDir, signIn, startMockUpstream, testPool } from "./helpers.mjs";

const calls = [];
let mode = "normal";
let upstream;
let tmp;
let pool;
let credentials;

function exaResult(token, args) {
  return {
    _meta: { "ai.exa/usage": { costDollars: 0.007 } },
    content: [{ type: "text", text: `ok:${token}:${args.query}` }],
  };
}

function agentRunResult(token, args) {
  if (mode === "spend-sync") {
    return {
      _meta: { "ai.exa/usage": { costDollars: 0.07 } },
      content: [{ type: "text", text: `expensive-agent:by:${token}` }],
      structuredContent: { id: `agent_run_cost_${calls.length}`, status: "completed", costDollars: { total: 0.07 } },
    };
  }
  if (args.runId) {
    return {
      content: [{ type: "text", text: `resumed:${args.runId}:by:${token}` }],
      structuredContent: { id: args.runId, status: "completed" },
    };
  }
  if (args.previousRunId) {
    return {
      content: [{ type: "text", text: `continued:by:${token}` }],
      structuredContent: { id: "agent_run_followup_1", status: "completed" },
    };
  }
  return {
    content: [{ type: "text", text: `started:by:${token}` }],
    structuredContent: { id: "agent_run_sticky_777", status: "running" },
  };
}

function tavilyExtractResult(args) {
  const urls = Array.isArray(args.urls) ? args.urls : [];
  const payload = { results: urls.map((url) => ({ url, raw_content: "ok" })), failed_results: [] };
  if (args.include_usage) {
    payload.usage = { credits: urls.length >= 5 ? 1 : 0 };
  }
  return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload };
}

const FAILURES = {
  "failover-429": (token) => (token === "tok_a" ? { httpStatus: 429, errorText: "rate limit" } : undefined),
  "failover-quota": (token) =>
    token === "tok_b"
      ? { result: { isError: true, content: [{ type: "text", text: "Monthly credit limit exceeded" }] } }
      : undefined,
  "client-error": () => ({
    result: { isError: true, content: [{ type: "text", text: "Invalid query parameter: empty" }] },
  }),
};

async function behavior({ token, name, args }) {
  calls.push({ token, name, args });
  if (mode === "concurrent") {
    await sleep(80);
    return { result: { content: [{ type: "text", text: `ok:${token}` }] } };
  }
  const failure = FAILURES[mode]?.(token);
  if (failure) {
    return failure;
  }
  if (name === "agent_run") {
    return { result: agentRunResult(token, args) };
  }
  if (name === "tavily_extract") {
    return { result: tavilyExtractResult(args) };
  }
  if (name === "tavily_search") {
    return { result: { content: [{ type: "text", text: JSON.stringify({ query: args.query, results: [] }) }] } };
  }
  return { result: exaResult(token, args) };
}

before(async () => {
  upstream = await startMockUpstream(behavior);
  tmp = makeTempDir("mcp-pool-pool-");
  const accounts = [
    { name: "primary", authServer: "exa", enabled: true, weight: 1 },
    { name: "babylon", authServer: "exa-babylon", enabled: true, weight: 1 },
    { name: "third", authServer: "exa-third", enabled: true, weight: 1 },
  ];
  savePoolConfig({ version: 1, pools: { exa: testPool(upstream.url, accounts) } }, tmp.dir);
  credentials = PoolCredentialStore.create(tmp.dir);
  signIn(credentials, "exa", upstream.url, "tok_a");
  signIn(credentials, "exa-babylon", upstream.url, "tok_b");
  pool = McpAccountPool.create({ poolName: "exa", home: tmp.dir });
});

after(async () => {
  await pool?.close();
  await upstream?.close();
  tmp?.remove();
});

test("round-robin uses signed-in accounts only", async () => {
  const owners = [];
  for (const query of ["q1", "q2", "q3"]) {
    owners.push((await pool.callTool("web_search_exa", { query }))._meta.poolAccount);
  }
  assert.deepEqual(owners, ["primary", "babylon", "primary"]);
});

test("a new sign-in joins the pool without a restart", async () => {
  await sleep(20);
  signIn(credentials, "exa-third", upstream.url, "tok_c");
  const seen = new Set();
  for (let i = 0; i < 6; i++) {
    seen.add((await pool.callTool("web_search_exa", { query: `hot-${i}` }))._meta.poolAccount);
  }
  assert.deepEqual([...seen].sort(), ["babylon", "primary", "third"]);
});

test("parallel calls spread across all accounts", async () => {
  mode = "concurrent";
  const results = await Promise.all(["p1", "p2", "p3"].map((query) => pool.callTool("web_search_exa", { query })));
  mode = "normal";
  assert.deepEqual(results.map((r) => r._meta.poolAccount).sort(), ["babylon", "primary", "third"]);
});

test("the account argument pins a call and is not forwarded", async () => {
  calls.length = 0;
  const result = await pool.callTool("web_search_exa", { query: "pinned", account: "third" });
  assert.equal(result._meta.poolAccount, "third");
  assert.equal(calls[0].token, "tok_c");
  assert.equal("account" in calls[0].args, false);
  await assert.rejects(pool.callTool("web_search_exa", { query: "x", account: "nobody" }), /not configured/);
});

test("agent_run polls and follow-ups stay on the creating account", async () => {
  const owner = (await pool.callTool("agent_run", { query: "research" }))._meta.poolAccount;
  for (let i = 0; i < 3; i++) {
    assert.equal((await pool.callTool("agent_run", { runId: "agent_run_sticky_777" }))._meta.poolAccount, owner);
  }
  assert.equal(
    (await pool.callTool("agent_run", { previousRunId: "agent_run_sticky_777", query: "more" }))._meta.poolAccount,
    owner
  );
});

test("HTTP 429 and quota results fail over and start cooldowns", async () => {
  mode = "failover-429";
  assert.notEqual((await pool.callTool("web_search_exa", { query: "f1" }))._meta.poolAccount, "primary");
  mode = "failover-quota";
  assert.equal((await pool.callTool("web_search_exa", { query: "f2" }))._meta.poolAccount, "third");
  const accounts = pool.getStatusSnapshot().accounts;
  const babylon = accounts.find((a) => a.name === "babylon");
  assert.ok(babylon.cooldownRemainingSec > 0);
  assert.ok(babylon.quotaErrors >= 1);
  pool.stateStore.resetPoolStats("exa");
  mode = "normal";
});

test("a client error result is returned without failover", async () => {
  calls.length = 0;
  mode = "client-error";
  const result = await pool.callTool("web_search_exa", { query: "" });
  mode = "normal";
  assert.equal(result.isError, true);
  assert.equal(calls.length, 1);
});

test("least-spend lets the other accounts catch up after an expensive call", async () => {
  pool.stateStore.resetPoolStats("exa");
  setPoolStrategy("exa", "least-spend", tmp.dir);
  await sleep(20);
  mode = "spend-sync";
  const heavy = await pool.callTool("agent_run", { query: "deep task" });
  assert.equal(heavy._meta.poolCost, 0.07);
  const owners = [];
  for (let i = 0; i < 20; i++) {
    owners.push((await pool.callTool("web_search_exa", { query: `catchup-${i}` }))._meta.poolAccount);
  }
  mode = "normal";
  assert.equal(owners.includes(heavy._meta.poolAccount), false);
  const snapshot = pool.getStatusSnapshot();
  assert.equal(snapshot.strategy, "least-spend");
  assert.ok(snapshot.spendSpread <= 0.0071, `spread ${snapshot.spendSpread}`);
});

test("include_usage is added only where the tool schema declares it", async () => {
  await pool.discoverMetadata();
  calls.length = 0;
  await pool.callTool("tavily_extract", { urls: ["https://example.com"] });
  await pool.callTool("tavily_search", { query: "hello" });
  assert.equal(calls.find((c) => c.name === "tavily_extract").args.include_usage, true);
  assert.equal("include_usage" in calls.find((c) => c.name === "tavily_search").args, false);
});

test("resources go through the pool", async () => {
  const listed = await pool.callResourceOp("resources/list", (client) => client.listResourcesPage(undefined, {}));
  assert.equal(listed.resources.length, 1);
  const read = await pool.callResourceOp("resources/read", (client) => client.readResource("mock://doc", {}));
  assert.match(read.contents[0].text, /^read-by:tok_/);
});
