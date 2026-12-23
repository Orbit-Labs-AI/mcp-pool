import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { signIn, startPool } from "../support/home.mjs";
import { fails, says } from "../support/upstream.mjs";

const RUN = "agent_run_sticky_777";
const ownerOf = (result) => result._meta.poolAccount;

test("calls take turns among the signed-in accounts, and a new sign-in joins them without a restart", async (t) => {
  const { pool, home, upstream, search } = await startPool(t, {
    accounts: [{ name: "primary" }, { name: "backup" }, { name: "late" }],
  });
  const owners = [];
  for (let i = 0; i < 3; i++) owners.push(ownerOf(await search()));
  assert.deepEqual(owners, ["primary", "backup", "primary"]);
  await signIn(home, "late", upstream.url, "tok_late");
  const seen = new Set();
  for (let i = 0; i < 6; i++) seen.add(ownerOf(await search()));
  assert.deepEqual([...seen].sort(), ["backup", "late", "primary"]);
  assert.deepEqual(pool.accountNames, ["primary", "backup", "late"]);
});

test("calls at the same time go to different accounts", async (t) => {
  const { upstream, search } = await startPool(t);
  upstream.answer = async () => void (await delay(60));
  const owners = (await Promise.all([1, 2, 3].map(() => search()))).map(ownerOf);
  assert.deepEqual(owners.sort(), ["backup", "primary", "third"]);
});

test("the account argument pins a call and is not passed on", async (t) => {
  const { upstream, search, configure } = await startPool(t);
  assert.equal(ownerOf(await search({ account: " THIRD " })), "third");
  assert.deepEqual(upstream.calls, [{ token: "tok_c", name: "web_search_exa", args: { query: "q" } }]);
  await assert.rejects(search({ account: "nobody" }), /"nobody" is not configured .* primary, backup, third/);
  await assert.rejects(search({ account: 7 }), /must be the name of a pool account/);
  configure({}, [{ name: "primary", enabled: false }, { name: "lost" }]);
  await assert.rejects(search({ account: "primary" }), /"primary" is disabled/);
  await assert.rejects(search({ account: "lost" }), /not signed in. Run "mcp-pool login exa lost"/);
});

test("a tool that has an account argument of its own gets it", async (t) => {
  const inputSchema = { type: "object", properties: { account: { type: "string" } } };
  const { pool, upstream } = await startPool(t, { tools: [{ name: "team_tool", inputSchema }] });
  await pool.discover();
  await pool.callTool("team_tool", { account: "acme-team" });
  assert.equal(upstream.calls[0].args.account, "acme-team");
});

test("a pinned call that meets a limit is not sent to another account", async (t) => {
  const { upstream, search, account } = await startPool(t);
  upstream.answer = () => fails("Monthly credit limit exceeded");
  assert.equal((await search({ account: "third" })).isError, true);
  assert.deepEqual(upstream.tokens, ["tok_c"]);
  assert.equal(account("third").cooldownReason, "quota");
});

/** Exa's Agent runs: only the account that started one can see it, and only a finished one says what it cost. */
function exaRuns(upstream) {
  const runs = new Map();
  const answer = (id, { done }) =>
    says(done ? "report" : "still running, check it with agent_run_status", {
      structuredContent: {
        id,
        status: done ? "completed" : "running",
        ...(done ? { costDollars: { total: 0.4 } } : {}),
      },
    });
  upstream.answer = ({ token, name, args }) => {
    const run = runs.get(args.runId);
    if (run)
      return run.owner === token ? answer(args.runId, run) : fails("Run not found or not visible to this API key.");
    if (name !== "agent_run") return undefined;
    const id = `agent_run_01k${runs.size}`;
    runs.set(id, { owner: token, done: false });
    return answer(id, runs.get(id));
  };
  return runs;
}

test("whatever tool names an Exa run goes to the account that started it, and the run is charged once", async (t) => {
  const { pool, upstream, account, search } = await startPool(t);
  const runs = exaRuns(upstream);
  const started = await pool.callTool("agent_run", { query: "research", effort: "low" });
  const { id } = started.structuredContent;
  for (const tool of ["agent_run_status", "agent_run", "agent_run_status", "agent_cancel_run"]) {
    await search();
    const looked = await pool.callTool(tool, { runId: id });
    assert.equal(looked.isError, undefined, `${tool}: ${looked.content[0].text}`);
    assert.equal(ownerOf(looked), ownerOf(started));
  }
  runs.get(id).done = true;
  for (const tool of ["agent_run_status", "agent_run_status", "agent_run"]) await pool.callTool(tool, { runId: id });
  const { costByTool } = account(ownerOf(started));
  const tools = ["agent_run", "agent_run_status", "agent_cancel_run"];
  assert.equal(
    tools.reduce((sum, tool) => sum + costByTool[tool].spend, 0),
    0.4,
  );
});

test("a lost run status reply is not charged on top of the run's reported total", async (t) => {
  const { pool, upstream, account } = await startPool(t);
  const answers = [
    says("running", { structuredContent: { id: RUN, status: "running" } }),
    { status: 504 },
    says("done", { structuredContent: { id: RUN, status: "completed", costDollars: 0.4 } }),
  ];
  upstream.answer = () => answers.shift();
  const owner = ownerOf(await pool.callTool("agent_run", { query: "research" }));
  const poll = () => pool.callTool("agent_run_status", { runId: RUN });
  await assert.rejects(poll(), /504/);
  await poll();
  const { spend, reportedSpend, estimatedSpend } = account(owner);
  assert.deepEqual([spend, reportedSpend, estimatedSpend], [0.4, 0.4, 0]);
});

test("a failed run reporting zero clears the estimate on the tool that started it", async (t) => {
  const { pool, upstream, account } = await startPool(t);
  upstream.answer = ({ args }) =>
    args.runId
      ? fails("Run failed", { structuredContent: { id: RUN, status: "failed", costDollars: 0 } })
      : says("queued", { structuredContent: { id: RUN, status: "queued" } });
  const owner = ownerOf(await pool.callTool("agent_run", { query: "research" }));
  assert.ok(account(owner).estimatedSpend > 0);
  await pool.callTool("agent_run_status", { runId: RUN });
  const { spend, estimatedSpend, costByTool } = account(owner);
  assert.deepEqual([spend, estimatedSpend, costByTool.agent_run.spend], [0, 0, 0]);
});

test("a follow-up goes to the run's account too", async (t) => {
  const { pool, statistics, upstream } = await startPool(t);
  statistics.ownsRun("third", RUN);
  await pool.callTool("agent_run", { previousRunId: RUN, query: "more" });
  assert.deepEqual(upstream.tokens, ["tok_c"]);
});

test("a run whose account cannot take the call is not looked for on another one", async (t) => {
  const { pool, statistics, upstream, configure } = await startPool(t);
  const look = () => pool.callTool("agent_run", { runId: RUN });
  statistics.ownsRun("third", RUN);
  upstream.answer = () => ({ status: 429, text: "rate limit" });
  await assert.rejects(look(), /Only account "third" .* can see this run, and it failed \(rate_limit: .*cooling down/);
  assert.deepEqual(upstream.tokens, ["tok_c"]);
  configure({}, [{ name: "primary" }, { name: "third", enabled: false }]);
  await assert.rejects(look(), /belongs to account "third" .* cannot take calls now. third is disabled/);
  configure({}, [{ name: "primary" }]);
  await assert.rejects(look(), /It is no longer in the pool/);
  assert.deepEqual(upstream.tokens, ["tok_c"], "nobody was asked again");
});

test("a run that failed at once is still looked up at the account that started it", async (t) => {
  const { pool, upstream } = await startPool(t);
  upstream.answer = ({ args }) =>
    args.runId ? undefined : fails("Run failed", { structuredContent: { id: RUN, status: "failed" } });
  const started = await pool.callTool("agent_run", { query: "q" });
  assert.deepEqual([started.isError, started._meta.poolCost], [true, 0]);
  for (let i = 0; i < 3; i++) assert.equal(ownerOf(await pool.callTool("agent_run", { runId: RUN })), ownerOf(started));
});

test("a run that failed adds only what it had not reported before", async (t) => {
  const { pool, upstream, account } = await startPool(t);
  const report = (status, cost, more) =>
    says(status, { _meta: { "ai.exa/usage": { costDollars: cost } }, structuredContent: { id: RUN, status }, ...more });
  const answers = [report("running", 0.1), report("failed", 0.3, { isError: true })];
  upstream.answer = () => answers.shift();
  const owner = ownerOf(await pool.callTool("agent_run", { query: "q" }));
  await pool.callTool("agent_run", { runId: RUN });
  assert.ok(Math.abs(account(owner).spend - 0.3) < 1e-9, `the run cost $0.30, counted ${account(owner).spend}`);
});

test("least-spend lets the other accounts catch up after an expensive call", async (t) => {
  const { pool, upstream, search } = await startPool(t, { settings: { strategy: "least-spend" } });
  const costs = (dollars) => says("ok", { _meta: { "ai.exa/usage": { costDollars: dollars } } });
  upstream.answer = ({ args }) => costs(args.query === "deep" ? 0.07 : 0.007);
  const deep = await search({ query: "deep" });
  assert.deepEqual(
    [deep._meta.poolCost, deep._meta.poolCostUnit, deep._meta.poolCostSource],
    [0.07, "usd", "reported"],
  );
  const owners = [];
  for (let i = 0; i < 20; i++) owners.push(ownerOf(await search()));
  assert.equal(owners.includes(ownerOf(deep)), false);
  assert.ok(pool.status().spendSpread <= 0.0071);
});

test("the service is asked for the cost of a call where its tool can say it", async (t) => {
  const { pool, upstream } = await startPool(t, { settings: { provider: "tavily" } });
  await pool.callTool("tavily_extract", { urls: ["https://example.com"] });
  await pool.callTool("tavily_extract", { urls: ["https://example.com"], include_usage: false });
  await pool.callTool("tavily_search", { query: "hello" });
  assert.deepEqual(
    upstream.calls.map(({ args }) => args.include_usage),
    [true, false, undefined],
  );
});

test("an account rests, spends and is refused under the names that scripts read", async (t) => {
  const { pool, search } = await startPool(t);
  await search();
  const { accounts, ...status } = pool.status();
  assert.deepEqual(Object.keys(status).sort(), [
    "activeCount",
    "authenticatedCount",
    "balanceAvailableCount",
    "costUnit",
    "persistence",
    "pool",
    "provider",
    "rrCursor",
    "spendSpread",
    "strategy",
    "totalConfigured",
    "totalSpend",
    "url",
  ]);
  assert.deepEqual(Object.keys(accounts[0]).sort(), [
    "authServer",
    "authType",
    "authenticated",
    "budget",
    "budgetLimit",
    "canFetchRemoteBalance",
    "connected",
    "cooldownReason",
    "cooldownRemainingSec",
    "costByTool",
    "duplicateOf",
    "eligible",
    "email",
    "enabled",
    "errors",
    "estimatedSpend",
    "expiresInSec",
    "hasRefresh",
    "inFlight",
    "inFlightSpend",
    "lastError",
    "lastUsedAt",
    "name",
    "needsAuth",
    "quotaErrors",
    "rateLimits",
    "remainingBudget",
    "remoteBalance",
    "reportedSpend",
    "requests",
    "spend",
    "spendOffset",
    "sub",
    "successes",
    "teamId",
    "teamInfo",
    "trackedSpend",
    "weight",
  ]);
});
