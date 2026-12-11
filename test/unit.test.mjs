import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyFailure, extractRunIdFromResult } from "../src/classify.mjs";
import { estimatePreCallCost, extractPostCallCost, normalizeStrategy } from "../src/cost.mjs";
import { inspectTokenClaims } from "../src/credentials.mjs";
import { McpHttpError } from "../vendor/pi-mcp.mjs";
import { selectCandidateAccount } from "../src/select.mjs";
import { PoolStateStore } from "../src/state.mjs";
import { makeFakeJwt, makeTempDir } from "./helpers.mjs";

function roundRobin() {
  let cursor = 0;
  return (totalWeight) => cursor++ % totalWeight;
}

function spendMap(entries) {
  return new Map(
    entries.map(([name, effectiveSpend, inFlightSpend, remaining, limit]) => [
      name,
      { effectiveSpend, inFlightSpend, remaining, limit },
    ])
  );
}

test("least-in-flight-rr prefers the least loaded account, then weighted round-robin", () => {
  const accounts = [
    { name: "a", weight: 2 },
    { name: "b", weight: 1 },
    { name: "c", weight: 1 },
  ];
  const nextSlot = roundRobin();
  const inFlight = new Map();
  const sequence = Array.from({ length: 8 }, () => selectCandidateAccount(accounts, inFlight, nextSlot).name);
  assert.deepEqual(sequence, ["a", "a", "b", "c", "a", "a", "b", "c"]);
  inFlight.set("a", 1);
  assert.ok(["b", "c"].includes(selectCandidateAccount(accounts, inFlight, nextSlot).name));
});

test("least-spend balances spend, weights, in-flight reservations and budgets", () => {
  const accounts = [
    { name: "a", weight: 1 },
    { name: "b", weight: 1 },
    { name: "c", weight: 2 },
  ];
  const pick = (map) =>
    selectCandidateAccount(accounts, new Map(), roundRobin(), { strategy: "least-spend", spendStatsMap: map }).name;
  assert.equal(
    pick(
      spendMap([
        ["a", 0.5, 0, null, null],
        ["b", 0.1, 0, null, null],
        ["c", 0.16, 0, null, null],
      ])
    ),
    "c"
  );
  assert.equal(
    pick(
      spendMap([
        ["a", 0.5, 0, null, null],
        ["b", 0.1, 0, null, null],
        ["c", 0.16, 0.2, null, null],
      ])
    ),
    "b"
  );
  assert.equal(
    pick(
      spendMap([
        ["a", 500, 0, 500, 1000],
        ["b", 200, 0, 800, 1000],
        ["c", 3000, 0, 1000, 4000],
      ])
    ),
    "b"
  );
  assert.equal(
    pick(
      spendMap([
        ["a", 0, 0, 3, null],
        ["b", 0, 0, 8.5, null],
        ["c", 0, 0, 10, null],
      ])
    ),
    "b"
  );
});

test("inspectTokenClaims reads JWT identity claims", () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const first = inspectTokenClaims({
    access_token: makeFakeJwt({ sub: "user_1", "exa:team_id": "team_1", exp }),
    refresh_token: "r1",
  });
  const second = inspectTokenClaims({
    access_token: makeFakeJwt({ sub: "user_2", "exa:team_id": "team_2", exp }),
    refresh_token: "r2",
  });
  assert.equal(first.sub, "user_1");
  assert.equal(first.teamId, "team_1");
  assert.equal(first.hasRefresh, true);
  assert.notEqual(first.identityKey, second.identityKey);
  assert.deepEqual(inspectTokenClaims(undefined), { authenticated: false });
  assert.equal(inspectTokenClaims({ access_token: "opaque" }).authenticated, true);
});

test("classifyFailure separates quota, rate limit, auth, transient and client errors", () => {
  const text = (value) => ({ isError: true, content: [{ type: "text", text: value }] });
  assert.equal(classifyFailure({ result: text("Insufficient credits remaining") }).kind, "quota");
  assert.equal(classifyFailure({ result: text("429 Too Many Requests - rate limit") }).kind, "rate_limit");
  assert.equal(classifyFailure({ result: text("Invalid URL format") }).kind, "client_error");
  assert.equal(classifyFailure({ error: new McpHttpError(429, "rate limit") }).kind, "rate_limit");
  assert.equal(classifyFailure({ error: new McpHttpError(402, "pay") }).kind, "quota");
  assert.equal(classifyFailure({ error: new McpHttpError(401, "unauthorized") }).kind, "auth");
  assert.equal(classifyFailure({ error: new McpHttpError(403, "monthly limit reached") }).kind, "quota");
  assert.equal(classifyFailure({ error: new McpHttpError(503, "unavailable") }).kind, "transient");
  assert.equal(classifyFailure({ error: new McpHttpError(400, "bad argument") }).retryable, false);
  assert.equal(classifyFailure({ error: new TypeError("fetch failed") }).kind, "transient");
  assert.equal(classifyFailure({ result: { content: [] } }), undefined);
});

test("extractRunIdFromResult finds structured and text run ids", () => {
  assert.equal(
    extractRunIdFromResult({ structuredContent: { id: "agent_run_xyz123" }, content: [] }),
    "agent_run_xyz123"
  );
  assert.equal(
    extractRunIdFromResult({ content: [{ type: "text", text: "Started agent_run_abc999 now" }] }),
    "agent_run_abc999"
  );
  assert.equal(extractRunIdFromResult({ content: [{ type: "text", text: "no run" }] }), undefined);
});

test("extractPostCallCost reads Exa costs and Tavily usage or formulas", () => {
  assert.equal(normalizeStrategy("cost-balanced"), "least-spend");
  assert.equal(normalizeStrategy("rr"), "least-in-flight-rr");
  assert.throws(() => normalizeStrategy("random"), /Unsupported strategy/);

  const exaMeta = extractPostCallCost(
    "exa",
    "web_search_exa",
    {},
    { _meta: { "ai.exa/usage": { costDollars: 0.007 } } }
  );
  assert.equal(exaMeta.reportedCost, 0.007);
  assert.equal(exaMeta.source, "reported");
  const exaAgent = extractPostCallCost(
    "exa",
    "agent_run",
    {},
    { structuredContent: { status: "completed", costDollars: { total: 0.125 } } }
  );
  assert.equal(exaAgent.reportedCost, 0.125);
  const exaPoll = extractPostCallCost("exa", "agent_run", {}, { structuredContent: { status: "running" } });
  assert.equal(exaPoll.reportedCost, undefined);
  assert.equal(exaPoll.estimatedCost, 0);

  const basic = extractPostCallCost(
    "tavily",
    "tavily_search",
    { search_depth: "fast" },
    { content: [{ type: "text", text: "{}" }] }
  );
  assert.deepEqual([basic.estimatedCost, basic.source], [1, "formula"]);
  const advanced = extractPostCallCost(
    "tavily",
    "tavily_search",
    {},
    {
      content: [{ type: "text", text: JSON.stringify({ auto_parameters: { search_depth: "advanced" } }) }],
    }
  );
  assert.equal(advanced.estimatedCost, 2);
  const research = extractPostCallCost(
    "tavily",
    "tavily_research",
    { model: "pro" },
    {
      content: [{ type: "text", text: JSON.stringify({ usage: { credits: 42 } }) }],
    }
  );
  assert.deepEqual([research.reportedCost, research.source], [42, "reported"]);
  assert.ok(
    estimatePreCallCost("exa", "agent_run", { effort: "high" }) > estimatePreCallCost("exa", "web_search_exa", {})
  );
  assert.equal(estimatePreCallCost("tavily", "tavily_extract", { urls: ["a", "b", "c", "d", "e"] }), 1);
});

test("PoolStateStore deduplicates agent_run cost and reconciles Tavily credit fractions", (t) => {
  const tmp = makeTempDir("mcp-pool-state-");
  t.after(tmp.remove);
  const store = PoolStateStore.create(tmp.dir);
  for (const cost of [0, 0.05, 0.12, 0.12]) {
    store.recordSpend("exa", "primary", { toolName: "agent_run", reportedCost: cost, runId: "agent_run_dedup" });
  }
  const exa = store.getPoolSnapshot("exa").accounts.primary;
  assert.deepEqual([exa.spend, exa.reportedSpend], [0.12, 0.12]);

  for (let i = 0; i < 4; i++) {
    store.recordSpend("tavily", "primary", {
      toolName: "tavily_extract",
      reportedCost: 0,
      estimatedCost: 0.2,
      meter: "extract",
    });
  }
  assert.equal(store.getPoolSnapshot("tavily").accounts.primary.spend, 0.8);
  store.recordSpend("tavily", "primary", {
    toolName: "tavily_extract",
    reportedCost: 1,
    estimatedCost: 0.2,
    meter: "extract",
  });
  let tavily = store.getPoolSnapshot("tavily").accounts.primary;
  assert.deepEqual(
    [tavily.spend, tavily.reportedSpend, tavily.estimatedSpend, tavily.unbilledAccrual.extract],
    [1, 1, 0, 0]
  );

  store.recordSpend("tavily", "primary", {
    toolName: "tavily_extract",
    reportedCost: 1,
    estimatedCost: 1.4,
    meter: "extract",
  });
  store.recordSpend("tavily", "primary", {
    toolName: "tavily_extract",
    reportedCost: 1,
    estimatedCost: 0.6,
    meter: "extract",
  });
  tavily = store.getPoolSnapshot("tavily").accounts.primary;
  assert.deepEqual([tavily.spend, tavily.reportedSpend, tavily.estimatedSpend], [3, 3, 0]);
  assert.equal(tavily.costByTool.tavily_extract.calls, 7);

  assert.equal(store.setAccountSpend("exa", "primary", 2.5).effectiveSpend, 2.5);
  store.resetPoolStats("exa");
  assert.equal(store.getPoolSnapshot("exa").accounts.primary, undefined);
});
