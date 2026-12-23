import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { REFRESH_COMMAND, refreshApart, refreshHere } from "../../src/accounts/refresh-process.mjs";
import { TokenRefreshError, TokenSource } from "../../src/accounts/token-source.mjs";
import { digestOf, SignInStore } from "../../src/store/sign-ins.mjs";
import { setEnv } from "../support/files.mjs";
import { configure, homeWith, LAUNCHER, openPool, poolSettings, tokensOf } from "../support/home.mjs";
import { ServerProcess } from "../support/server.mjs";
import { OAuthUpstream } from "../support/upstream.mjs";
import { until } from "../support/wait.mjs";

/** A pool with one account, whose access token has ended. */
async function start(t, options) {
  const upstream = await OAuthUpstream.start(t, options);
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "primary" }]) });
  const store = SignInStore.in(home);
  const record = store.record("exa", upstream.url);
  /** Ends the access token that is stored, so that the next call needs a new one. */
  const end = () => record.save({ ...record.load(), tokensExpireAt: Date.now() - 1_000 });
  await record.save({ serverUrl: upstream.url, tokens: { access_token: "access-0", refresh_token: "refresh-0" } });
  await end();
  return {
    upstream,
    home,
    store,
    end,
    refreshToken: () => tokensOf(home, "primary", upstream.url)?.refresh_token,
    open: () => openPool(t, home),
    /** What a server hands to the refresh process. */
    job: {
      ...store.files,
      authServer: "exa",
      serverUrl: upstream.url,
      oauthSettings: {},
      token: digestOf("access-0"),
      challenge: null,
    },
  };
}
const search = async (pool) => (await pool.callTool("web_search_exa", { query: "q" })).content[0].text;

for (const { ending, leave } of [
  { ending: "closes its stdin", leave: (server) => server.leave() },
  { ending: "kills it", leave: (server) => server.kill("SIGKILL") },
])
  test(`an account keeps its sign-in when the host ${ending} during a token refresh`, async (t) => {
    const { upstream, home, refreshToken } = await start(t, { tokenDelayMs: 400 });
    const server = new ServerProcess(home);
    void server.initialize();
    await until(() => upstream.refreshes === 1, "the refresh");
    await leave(server);
    // The provider spent refresh-0. With the server, the only copy of its answer was lost.
    await until(() => refreshToken() === "refresh-1", "the new tokens");
  });

test("calls that need new tokens at the same time share one refresh", async (t) => {
  const { upstream, open } = await start(t, { tokenDelayMs: 50 });
  const pool = open();
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => search(pool))), Array(3).fill("ok:access-1"));
  assert.equal(upstream.refreshes, 1);
});

test("after sleep a second host waits for the live refresh process even if its heartbeat is overdue", async (t) => {
  const { upstream, refreshToken, job } = await start(t, { tokenDelayMs: 450 });
  const first = refreshApart(job);
  await until(() => upstream.refreshes === 1, "the first token exchange");
  const [lock] = readdirSync(job.lockDir);
  const beforeSleep = new Date(Date.now() - 60_000);
  utimesSync(join(job.lockDir, lock), beforeSleep, beforeSleep);
  const both = await Promise.all([first, refreshHere(job)]);
  assert.deepEqual(
    both.map(({ outcome }) => outcome),
    ["refreshed", "refreshed"],
  );
  assert.equal(refreshToken(), "refresh-1");
  assert.equal(upstream.clientIds.length, 1);
});

test("an account whose provider cannot be asked for new tokens stays signed in", async (t) => {
  const { upstream, open } = await start(t, { tokenTrouble: ["down", "down"] });
  const pool = open();
  await assert.rejects(search(pool), /Could not refresh the sign-in: HTTP 503/);
  const [{ needsAuth, eligible, cooldownReason }] = pool.status().accounts;
  assert.deepEqual([needsAuth, eligible, cooldownReason], [false, true, "transient"]);
  assert.equal(await search(pool), "ok:access-1");
  assert.equal(upstream.refreshes, 1);
});

test("an account stays signed in when the provider cannot tell for a moment who asks", async (t) => {
  const { open, refreshToken } = await start(t, { tokenTrouble: ["invalid_client", "unauthorized_client"] });
  const pool = open();
  await assert.rejects(search(pool), /unauthorized_client: could not fetch the client metadata document/);
  assert.equal(refreshToken(), "refresh-0", "only a refused refresh token ends a sign-in");
  assert.equal(await search(pool), "ok:access-1");
});

test("another host signing in during discovery keeps its new refresh token unspent", async (t) => {
  const { upstream, store, refreshToken, job } = await start(t);
  const intercept = upstream.intercept.bind(upstream);
  upstream.intercept = async (...args) => {
    upstream.intercept = intercept;
    upstream.accessToken = "access-new";
    upstream.refreshToken = "refresh-new";
    await store.replace("exa", upstream.url, {
      serverUrl: upstream.url,
      tokens: { access_token: upstream.accessToken, refresh_token: upstream.refreshToken },
    });
    return intercept(...args);
  };
  assert.deepEqual(await refreshHere(job), { outcome: "refreshed" });
  assert.equal(refreshToken(), upstream.refreshToken);
  assert.equal(upstream.refreshes, 0);
});

test("a refresh token that the provider calls spent ends the sign-in", async (t) => {
  const { upstream, open, refreshToken } = await start(t);
  upstream.refreshToken = "refresh-elsewhere";
  await assert.rejects(search(open()), /primary is signed out; "mcp-pool login exa --all"/);
  assert.equal(refreshToken(), undefined);
});

test("a refresh whose connection dropped is asked for again at once", async (t) => {
  const { upstream, open } = await start(t, { tokenTrouble: ["drop"] });
  assert.equal(await search(open()), "ok:access-1");
  assert.equal(upstream.refreshes, 1);
});

test("an answer that takes longer than other requests may still brings the new tokens", async (t) => {
  // Limits at a hundredth: the 15 seconds that the MCP client gives an OAuth request end before this answer comes.
  const { refreshToken, job } = await start(t, { tokenDelayMs: 400 });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms) => timeout(ms / 100));
  assert.deepEqual(await refreshHere(job), { outcome: "refreshed" });
  assert.equal(refreshToken(), "refresh-1");
});

test("a request waits only a while for a slow refresh, which goes on without it", async (t) => {
  const { upstream, home, refreshToken } = await start(t, { tokenDelayMs: 700 });
  const source = () =>
    new TokenSource({ store: SignInStore.in(home), authServer: "exa", serverUrl: upstream.url, waitMs: 300 });
  await assert.rejects(source().token(), TokenRefreshError);
  const again = Date.now();
  await assert.rejects(source().token(), TokenRefreshError);
  assert.ok(Date.now() - again < 150, "the wait counts from the start of the refresh, also for a new connection");
  await until(() => refreshToken() === "refresh-1", "the new tokens");
  assert.equal(await source().token(), "access-1");
  assert.equal(upstream.refreshes, 1);
});

test("a refresh process that is told to end saves the answer first", async (t) => {
  const { upstream, refreshToken, job } = await start(t, { tokenDelayMs: 300 });
  const child = spawn(LAUNCHER, [REFRESH_COMMAND], { stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.end(JSON.stringify(job));
  await until(() => upstream.refreshes === 1, "the refresh");
  child.kill("SIGTERM");
  await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(refreshToken(), "refresh-1");
});

test("a server of an older release gets the answer it knows from the refresh process", async (t) => {
  const { job } = await start(t);
  const child = spawn(LAUNCHER, ["refresh-tokens"], { stdio: ["pipe", "pipe", "ignore"] });
  // Released in 0.0.7: the names of the job and of the result are an agreement between releases.
  assert.deepEqual(Object.keys(job).sort(), [
    "authPath",
    "authServer",
    "challenge",
    "lockDir",
    "oauthSettings",
    "serverUrl",
    "token",
  ]);
  child.stdin.end(JSON.stringify(job));
  let output = "";
  for await (const chunk of child.stdout.setEncoding("utf8")) output += chunk;
  assert.deepEqual(JSON.parse(output), { outcome: "refreshed" });
});

test("new tokens that cannot be saved at once are saved when they can be", async (t) => {
  const { upstream, home, refreshToken, job } = await start(t, { tokenDelayMs: 200 });
  const refreshed = refreshHere(job);
  await until(() => upstream.refreshes === 1, "the refresh");
  chmodSync(home, 0o500);
  setTimeout(() => chmodSync(home, 0o700), 600);
  assert.deepEqual(await refreshed, { outcome: "refreshed" });
  assert.equal(refreshToken(), "refresh-1");
});

test("an account stays signed in when the pool's URL gets another query, as the client it signed in as", async (t) => {
  const { upstream, home, open, end, refreshToken } = await start(t);
  const pool = open();
  assert.equal(await search(pool), "ok:access-1");
  await end();
  configure(home, { exa: poolSettings(`${upstream.url}?tools=web_search_exa,agent_run`, [{ name: "primary" }]) });
  assert.equal(await search(pool), "ok:access-2");
  assert.match(pool.status().url, /tools=web_search_exa,agent_run/);
  assert.equal(refreshToken(), "refresh-2", "the sign-in is renewed where it is stored");
  assert.equal(new Set(upstream.clientIds).size, 1, "a provider may tie the refresh token to the client");
});

test("a refresh process that is killed before it asks costs a pause, and the server does not take over", async (t) => {
  const { upstream, home, open, refreshToken } = await start(t);
  const killed = join(home, "killed");
  writeFileSync(killed, "#!/bin/sh\nkill -TERM $$\n", { mode: 0o755 });
  const node = process.env.MCP_POOL_NODE;
  setEnv(t, { MCP_POOL_NODE: killed });
  const pool = open();
  await assert.rejects(search(pool), /Could not refresh the sign-in: its process was ended \(SIGTERM\)/);
  assert.equal(upstream.refreshes, 0, "a host may end the server as well, and lose the answer");
  setEnv(t, { MCP_POOL_NODE: node });
  assert.equal(await search(pool), "ok:access-1");
  assert.equal(refreshToken(), "refresh-1");
});

test("where no refresh process can run, the server refreshes itself, and finishes before it leaves", async (t) => {
  const { upstream, open, refreshToken } = await start(t, { tokenDelayMs: 200 });
  setEnv(t, { MCP_POOL_NODE: "/usr/bin/true" });
  const pool = open();
  const call = search(pool).catch(() => undefined);
  await until(() => upstream.refreshes === 1, "the refresh");
  await delay(20);
  assert.equal(refreshToken(), "refresh-0");
  await pool.close({ leaving: true });
  assert.equal(refreshToken(), "refresh-1");
  await call;
});
