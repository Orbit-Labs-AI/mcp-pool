import assert from "node:assert/strict";
import test from "node:test";
import { setEnv } from "../support/files.mjs";
import { startPool } from "../support/home.mjs";
import { until } from "../support/wait.mjs";

const TAVILY = "https://api.tavily.com/usage";
const EXA_CREDITS = "https://admin-api.exa.ai/team-management/credits";
const EXA_TEAM = "https://api.exa.ai/websets/v0/teams/me";

/** Answers the providers' own APIs in place of the network, and notes who asked. `answers` maps a URL to an answer. */
function stubApis(t, answers) {
  const asked = [];
  const { fetch } = globalThis;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (!Object.hasOwn(answers, String(url))) return fetch(url, init);
    asked.push({ url: String(url), headers: init.headers });
    const answer = answers[String(url)](init.headers);
    return typeof answer === "number" ? new Response("", { status: answer }) : Response.json(answer);
  });
  return asked;
}

test("a pool of Tavily compares accounts by the balance that Tavily tells, and what was spent since", async (t) => {
  setEnv(t, { KEY_A: "fixture-key-a", KEY_B: "fixture-key-b" });
  const left = { "Bearer fixture-key-a": 900, "Bearer fixture-key-b": 100 };
  const asked = stubApis(t, {
    [TAVILY]: ({ Authorization }) => ({
      account: {
        current_plan: "Researcher",
        plan_usage: left[Authorization],
        plan_limit: 1000,
        paygo_usage: 10,
        paygo_limit: 50,
      },
      key: { usage: 5, limit: null },
    }),
  });
  const accounts = [
    { name: "a", authType: "api-key", apiKeyEnv: "KEY_A" },
    { name: "b", authType: "api-key", apiKeyEnv: "KEY_B" },
  ];
  const { pool, account } = await startPool(t, { accounts, settings: { provider: "tavily", strategy: "least-spend" } });
  const synced = await pool.syncBalances();
  assert.deepEqual([synced.checkedAccounts, synced.balanceCount, synced.errors], [2, 2, []]);
  const { remaining, limit, used, plan, keyUsed } = account("a").remoteBalance;
  assert.deepEqual([remaining, limit, used, plan, keyUsed], [140, 1050, 910, "Researcher", 5]);
  assert.equal(account("b").remainingBudget, 940);
  const { _meta } = await pool.callTool("tavily_search", { query: "q" });
  assert.deepEqual([_meta.poolAccount, account("b").remainingBudget], ["b", 939]);
  assert.equal(asked.length, 2, "an answer that new is not asked for again");
});

test("a pool of Exa names its accounts' teams, and tells balances only to who has the key for them", async (t) => {
  setEnv(t, { EXA_SERVICE_KEY: "service-key-1", EXA_LOST_KEY: undefined });
  const asked = stubApis(t, {
    [EXA_CREDITS]: () => ({ credits_usd: "12.5", metadata: { generated_at: "2020-01-01" } }),
    [EXA_TEAM]: ({ Authorization }) => (Authorization === "Bearer tok_b" ? 500 : { id: "team_1", name: "Research" }),
  });
  const accounts = [
    { name: "primary", balanceApiKeyEnv: "EXA_SERVICE_KEY" },
    { name: "backup" },
    { name: "third", balanceApiKeyEnv: "EXA_LOST_KEY", enabled: false },
  ];
  const { pool, account } = await startPool(t, { accounts });
  const { balanceCount, teamInfoCount, errors } = await pool.syncBalances();
  assert.deepEqual([balanceCount, teamInfoCount, errors], [1, 1, []]);
  assert.deepEqual(
    asked.filter(({ url }) => url === EXA_CREDITS).map(({ headers }) => headers),
    [{ "x-api-key": "service-key-1" }],
  );
  assert.deepEqual([account("primary").remainingBudget, account("primary").teamInfo.name], [12.5, "Research"]);
  assert.deepEqual([account("backup").teamInfo, account("backup").canFetchRemoteBalance], [null, false]);
  asked.length = 0;
  for (let i = 0; i < 3; i++) await pool.callTool("web_search_exa", { query: "q", account: "primary" });
  assert.deepEqual(asked, [], "calls do not ask again while the answer is new");
});

test("a balance that cannot be read is said, and does not stand in the way of a call", async (t) => {
  setEnv(t, { KEY_A: "fixture-key-a" });
  stubApis(t, { [TAVILY]: () => 401 });
  const accounts = [{ name: "a", authType: "api-key", apiKeyEnv: "KEY_A" }];
  const { pool, account } = await startPool(t, { accounts, settings: { provider: "tavily" } });
  assert.deepEqual((await pool.syncBalances()).errors, [{ account: "a", error: "Tavily /usage: HTTP 401" }]);
  assert.equal((await pool.callTool("tavily_search", { query: "q" }))._meta.poolAccount, "a");
  assert.equal(account("a").remoteBalance, null);
});

test("a call renews a balance that is older than the pool allows, without waiting for it", async (t) => {
  setEnv(t, { KEY_A: "fixture-key-a" });
  let usage = 1;
  stubApis(t, { [TAVILY]: () => ({ account: { plan_usage: usage++, plan_limit: 10 } }) });
  const accounts = [{ name: "a", authType: "api-key", apiKeyEnv: "KEY_A" }];
  const { pool, statistics, account } = await startPool(t, { accounts, settings: { provider: "tavily" } });
  const search = () => pool.callTool("tavily_search", { query: "q" });
  await search();
  await until(() => account("a").remoteBalance?.used === 1, "the first balance");
  await search();
  statistics.told("a", { remoteBalance: { ...account("a").remoteBalance, fetchedAt: Date.now() } });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 301_000 });
  await search();
  t.mock.timers.reset();
  await until(() => account("a").remoteBalance?.used === 2, "the second balance");
});

test("an API key goes where the service expects it, or where the account says", async (t) => {
  setEnv(t, { KEY_A: "key-of-a" });
  const seen = [];
  const intercept = async ({ headers, url }) => {
    seen.push([headers["x-api-key"], headers.authorization, headers["x-mine"], new URL(url, "http://x").search]);
    return false;
  };
  const key = { authType: "api-key", apiKeyEnv: "KEY_A" };
  const accounts = [
    { name: "usual", ...key },
    { name: "bearer", ...key, apiKeyMode: "bearer" },
    { name: "own", ...key, apiKeyMode: "header", apiKeyHeader: "X-Mine" },
    { name: "query", ...key, apiKeyMode: "query" },
  ];
  const { search } = await startPool(t, { accounts, intercept });
  const sent = {};
  for (const { name } of accounts) {
    await search({ account: name });
    sent[name] = seen.at(-1);
  }
  assert.deepEqual(sent, {
    usual: ["key-of-a", undefined, undefined, ""],
    bearer: [undefined, "Bearer key-of-a", undefined, ""],
    own: [undefined, undefined, "key-of-a", ""],
    query: [undefined, undefined, undefined, "?exaApiKey=key-of-a"],
  });
});
