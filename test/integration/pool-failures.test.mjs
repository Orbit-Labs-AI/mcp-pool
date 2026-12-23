import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { ACCOUNTS, homeWith, openPool, poolSettings, signIn, startPool } from "../support/home.mjs";
import { fails, Upstream } from "../support/upstream.mjs";

const BLOCK_PAGE = "<html><title>Attention Required! | Cloudflare</title>Sorry, you have been blocked</html>";
const RATE_LIMIT = { status: 429, text: "rate limit" };
const REFUSED = { status: 401, text: "unauthorized" };
const only = (token, answer) => (call) => (call.token === token ? answer : undefined);
/** Gives this answer to whoever asks first, and to nobody else. */
const limitedBy = (answer) => {
  let first;
  return ({ token }) => (token === (first ??= token) ? answer : undefined);
};
const resting = (pool) =>
  pool
    .status()
    .accounts.filter(({ cooldownRemainingSec }) => cooldownRemainingSec > 0)
    .map(({ name }) => name);
/** The error of a call that no account answers. */
const messageOf = (call) =>
  call.then(
    () => assert.fail("the call was answered"),
    (error) => error.message,
  );

test("a limited account rests as long as its limit says, and the call goes to the next one", async (t) => {
  const { pool, upstream, search, account } = await startPool(t);
  upstream.answer = only("tok_a", RATE_LIMIT);
  assert.notEqual((await search())._meta.poolAccount, "primary");
  upstream.answer = only("tok_c", fails("Monthly credit limit exceeded"));
  upstream.calls = [];
  for (let i = 0; i < 3; i++) assert.equal((await search())._meta.poolAccount, "backup");
  assert.deepEqual(resting(pool), ["primary", "third"]);
  const [limited, spent] = [account("primary"), account("third")];
  assert.ok(limited.cooldownRemainingSec <= 60 && limited.rateLimits === 1);
  assert.ok(spent.cooldownRemainingSec > 60 && spent.quotaErrors === 1);
  assert.deepEqual(
    upstream.tokens.filter((token) => token !== "tok_b"),
    ["tok_c"],
    "neither is asked again",
  );
});

test("a mistake of the caller is returned, and is neither a success nor a failure nor paid", async (t) => {
  const { upstream, search, account } = await startPool(t);
  upstream.answer = () => fails("Invalid query parameter: empty");
  const result = await search();
  assert.equal(result.isError, true);
  assert.equal(upstream.calls.length, 1);
  const { successes, errors, spend, requests } = account(result._meta.poolAccount);
  assert.deepEqual([successes, errors, spend, requests], [0, 0, 0, 1]);
});

test("the same limit from a second account ends the call: the site it was for is limited, not the accounts", async (t) => {
  const { pool, upstream, search } = await startPool(t);
  upstream.answer = () => fails("Too many requests, slow down");
  assert.equal((await search()).isError, true);
  assert.equal(upstream.calls.length, 2);
  assert.deepEqual(resting(pool), []);
  assert.equal(
    pool.status().accounts.reduce((sum, { errors }) => sum + errors, 0),
    0,
  );
});

test("a limit that nobody is named with is the account's when others answer, or say something else", async (t) => {
  const { pool, statistics, upstream, search } = await startPool(t);
  upstream.answer = limitedBy(fails("Too many requests, slow down"));
  await search();
  assert.equal(resting(pool).length, 1, "the next account was let through");
  for (const { name } of ACCOUNTS) statistics.recovered(name);
  upstream.calls = [];
  upstream.answer = () =>
    upstream.calls.length < 3 ? fails(`Rate limit of address 10.0.0.${upstream.calls.length} reached`) : undefined;
  assert.equal((await search()).isError, undefined);
  assert.equal(resting(pool).length, 2, "two limits, not one of the site");
});

test("accounts with limits of their own do not hide behind each other, and what they reported is paid", async (t) => {
  const { pool, upstream, search } = await startPool(t);
  const cost = { _meta: { "ai.exa/usage": { costDollars: 0.03 } } };
  upstream.answer = () =>
    upstream.calls.length < 3 ? fails(`Quota exceeded for account ${upstream.calls.length}`, cost) : undefined;
  assert.equal((await search()).isError, undefined);
  assert.equal(new Set(upstream.tokens).size, 3);
  const paid = pool.status().accounts.filter(({ cooldownRemainingSec }) => cooldownRemainingSec > 0);
  assert.deepEqual(
    paid.map(({ reportedSpend }) => reportedSpend),
    [0.03, 0.03],
  );
});

for (const { limit, text } of [
  {
    limit: "a used-up plan",
    text: 'Tavily API error: {"error":"This request exceeds your plan\'s set usage limit. Please upgrade your plan or contact support@example.com"}',
  },
  {
    limit: "a limit on parallel runs",
    text: "agent_run error (429): Concurrency exceeded.\n\nRate or concurrency limit reached. Wait for active Agent runs to finish and avoid submitting duplicate runs.",
  },
])
  test(`two accounts at ${limit} are put aside and the third answers, though both say the same`, async (t) => {
    const { pool, statistics, upstream, search } = await startPool(t, { settings: { strategy: "least-spend" } });
    statistics.charge("third", { tool: "web_search_exa", cost: { reportedCost: 1 } });
    upstream.answer = ({ token }) => (token === "tok_c" ? undefined : fails(text));
    for (let i = 0; i < 3; i++) assert.equal((await search())._meta.poolAccount, "third");
    assert.deepEqual(resting(pool), ["primary", "backup"]);
    assert.equal(upstream.calls.length, 5);
  });

test("while every account rests a call is refused with the time of the first one, and reaches nobody", async (t) => {
  const { upstream, statistics, search } = await startPool(t);
  for (const { name } of ACCOUNTS) statistics.failed(name, { kind: "rate_limit", cooldownMs: 60_000, message: "429" });
  await assert.rejects(search(), /cooling down \(rate_limit\).*available again in \d+s/);
  assert.equal(upstream.calls.length, 0);
});

test("a refusal that meets every account pauses them briefly, says so, and is over with the next call", async (t) => {
  const { pool, upstream, search } = await startPool(t);
  upstream.answer = () => ({ status: 403, text: BLOCK_PAGE });
  const message = await messageOf(search());
  assert.match(message, /^The provider refused every account.*: primary, \w+, \w+ \(.*status 403.*usually a firewall/s);
  assert.doesNotMatch(message, /mcp-pool login|signed out/, "a new sign-in would not help");
  for (const { needsAuth, cooldownRemainingSec } of pool.status().accounts)
    assert.ok(!needsAuth && cooldownRemainingSec > 0 && cooldownRemainingSec <= 15);
  upstream.calls = [];
  await messageOf(search());
  assert.equal(upstream.calls.length, 1, "one account tells whether the block is over");
  upstream.answer = () => undefined;
  assert.match((await search()).content[0].text, /^ok:/);
});

test("a block page that meets a pool at its start takes no account out", async (t) => {
  const upstream = await Upstream.start(t, {
    intercept: async (_request, response) => response.writeHead(403).end(BLOCK_PAGE),
  });
  const home = homeWith(t, { exa: poolSettings(upstream.url) });
  for (const { name } of ACCOUNTS) await signIn(home, name, upstream.url, `tok_${name}`);
  const pool = openPool(t, home);
  assert.equal(await pool.discover(), undefined);
  assert.deepEqual(
    pool.status().accounts.map(({ errors, needsAuth, requests }) => [errors, needsAuth, requests]),
    [
      [1, false, 0],
      [1, false, 0],
      [1, false, 0],
    ],
  );
});

test("a call that no account can take says what brings each of them back", async (t) => {
  const { statistics, upstream, search, configure } = await startPool(t);
  for (const name of ["primary", "backup"]) statistics.failed(name, { kind: "rate_limit", cooldownMs: 30_000 });
  upstream.answer = () => RATE_LIMIT;
  const limited = await messageOf(search());
  assert.match(limited, /No account of pool "exa" answered web_search_exa: third \(rate_limit: /);
  assert.match(
    limited,
    /primary, backup, third are cooling down \(rate_limit\); "primary" is available again in (30|29)s/,
  );

  upstream.answer = only("tok_a", REFUSED);
  statistics.recovered("primary");
  statistics.recovered("backup");
  await search();
  const keyed = { name: "keyed", authType: "api-key", apiKeyEnv: "MCP_POOL_TEST_UNSET" };
  configure({}, [{ name: "lost" }, { name: "primary" }, { name: "off", enabled: false }, keyed]);
  const mixed = await messageOf(search());
  assert.match(mixed, /The provider refused primary; "mcp-pool enable exa primary" tries/);
  assert.match(mixed, /lost is signed out; "mcp-pool login exa --all"/);
  assert.match(mixed, /The API key of keyed cannot be read/, "no sign-in would help it");
  assert.doesNotMatch(mixed, /\boff\b/);
  configure({}, []);
  assert.match(await messageOf(search()), /has no accounts yet; "mcp-pool login exa"/);
  configure({}, [{ name: "off", enabled: false }]);
  assert.match(await messageOf(search()), /off is disabled; "mcp-pool enable exa off"/);
});

test("an account refused while another is let in stays out until its own credentials change", async (t) => {
  const { home, upstream, search, account } = await startPool(t);
  upstream.answer = only("tok_a", REFUSED);
  assert.notEqual((await search())._meta.poolAccount, "primary");
  const isBack = () => account("primary").eligible;
  assert.equal(isBack(), false);
  await signIn(home, "backup", upstream.url, "tok_b2");
  assert.equal(isBack(), false, "another account's refresh says nothing about this one");
  await signIn(home, "primary", upstream.url, "tok_a", { tokensExpireAt: Date.now() + 7_200_000 });
  assert.equal(isBack(), false, "a refresh that brought the very token that was refused");
  await signIn(home, "primary", upstream.url, "tok_a2");
  assert.equal(isBack(), true);
  assert.equal(account("primary").lastError, null);
});

test("a sign-in made while nobody watched brings the account back in the next process", async (t) => {
  const { home, pool, upstream, search } = await startPool(t);
  upstream.answer = only("tok_a", REFUSED);
  await search();
  await pool.close();
  await signIn(home, "primary", upstream.url, "tok_a2");
  assert.equal(openPool(t, home).status().accounts[0].needsAuth, false);
});

test("a refused account is tried again after an hour: providers refuse valid credentials in an outage too", async (t) => {
  const { home, upstream, search, account } = await startPool(t);
  await signIn(home, "primary", upstream.url, "tok_a", { tokensExpireAt: Date.now() + 7_200_000 });
  upstream.answer = only("tok_a", REFUSED);
  await search();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3_590_000 });
  assert.equal(account("primary").eligible, false);
  t.mock.timers.setTime(Date.now() + 20_000);
  assert.equal(account("primary").eligible, true);
  upstream.answer = () => undefined;
  assert.equal((await search({ account: "primary" }))._meta.poolAccount, "primary");
  assert.equal(account("primary").lastError, null);
});

test("a dropped network is tried again by the next call, a limit is not", async (t) => {
  const { upstream, search, statistics } = await startPool(t);
  const asked = async (call) => {
    upstream.calls = [];
    await assert.rejects(call);
    return upstream.calls.length;
  };
  upstream.answer = () => ({ status: 503, text: "unavailable" });
  assert.equal(await asked(search()), 3);
  assert.equal(await asked(search()), 1, "one try tells whether the network is back");
  upstream.answer = () => undefined;
  assert.match((await search()).content[0].text, /^ok:/);
  for (const { name } of ACCOUNTS) statistics.recovered(name);
  upstream.answer = () => RATE_LIMIT;
  assert.equal(await asked(search()), 3);
  assert.equal(await asked(search()), 0);
});

test("a call that may still run upstream is not sent to the other accounts, and its estimate is paid", async (t) => {
  const { pool, statistics, upstream, search } = await startPool(t);
  const estimated = () => pool.status().accounts.map(({ estimatedSpend }) => estimatedSpend);
  for (const status of [502, 504, 524]) {
    upstream.calls = [];
    const before = estimated();
    upstream.answer = () => ({ status, text: "gateway error" });
    await assert.rejects(search());
    assert.equal(upstream.calls.length, 1, String(status));
    assert.equal(estimated().filter((spend, index) => spend > before[index]).length, 1);
    for (const { name } of ACCOUNTS) statistics.recovered(name);
  }
});

test("a call has the time its tool needs, and one that ran out of it is not sent again", async (t) => {
  const { pool, upstream, search } = await startPool(t, { settings: { timeoutSeconds: 1 } });
  await search();
  upstream.answer = async ({ name }) => void (await delay(name === "tavily_research" ? 1_300 : 2_500));
  const research = pool.callTool("tavily_research", { input: "a question that takes a while" });
  await assert.rejects(search({ query: "slow" }), /timed out/i);
  assert.equal(upstream.calls.filter(({ args }) => args.query === "slow").length, 1);
  assert.match((await research).content[0].text, /^ok:/);
});

test("an account that is switched off while a call is under way is not asked next", async (t) => {
  const { upstream, search, configure } = await startPool(t);
  upstream.answer = ({ token }) => {
    if (token !== "tok_a") return undefined;
    configure({}, [{ name: "primary" }, { name: "backup", enabled: false }, { name: "third" }]);
    return RATE_LIMIT;
  };
  for (let i = 0; i < 2; i++) assert.equal((await search())._meta.poolAccount, "third");
});

test("a cancelled call asks nobody else", async (t) => {
  const { pool, upstream, search } = await startPool(t);
  const controller = new AbortController();
  upstream.answer = () => {
    controller.abort();
    return RATE_LIMIT;
  };
  await assert.rejects(search({}, { signal: controller.signal }));
  assert.equal(upstream.calls.length, 1);
  assert.equal(
    pool.status().accounts.reduce((sum, { requests }) => sum + requests, 0),
    1,
  );
});
