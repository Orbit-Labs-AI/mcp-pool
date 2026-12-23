import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { PoolAdmin } from "../../src/admin/pool-admin.mjs";
import { SignInStore } from "../../src/store/sign-ins.mjs";
import { Statistics } from "../../src/store/statistics.mjs";
import { readJson } from "../support/files.mjs";
import { homeWith, LAUNCHER, poolSettings, signIn, tokensOf } from "../support/home.mjs";
import { approve, OAuthUpstream } from "../support/upstream.mjs";

/** A pool with one account that is signed in with refresh-0. */
async function start(t) {
  const upstream = await OAuthUpstream.start(t);
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "primary" }]) });
  await signIn(home, "primary", upstream.url, "access-0", {
    tokens: { access_token: "access-0", refresh_token: "refresh-0" },
  });
  return {
    upstream,
    home,
    admin: new PoolAdmin(home),
    refreshToken: (name = "primary") => tokensOf(home, name, upstream.url)?.refresh_token,
    accountNames: () => readJson(join(home, "config.json")).pools.exa.accounts.map(({ name }) => name),
  };
}
/** A person whose browser approves at once, and who notes what they were asked. */
const person = (asked = []) => ({
  approve: (request) => {
    asked.push(request);
    void approve(request.url);
  },
});
const nobody = { approve: () => assert.fail("no browser is needed") };

/** Starts `mcp-pool login` and kills it once it waits for the browser. */
async function killedLogin(home, ...args) {
  const env = { ...process.env, MCP_POOL_HOME: home };
  const child = spawn(LAUNCHER, ["login", "exa", ...args, "--no-browser"], {
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  for await (const chunk of child.stdout.setEncoding("utf8")) if (chunk.includes("Callback URI")) child.kill("SIGKILL");
}

test("a new sign-in that is not finished leaves the stored one as it was", async (t) => {
  const { upstream, home, admin, refreshToken } = await start(t);
  await killedLogin(home, "primary", "--force");
  assert.equal(refreshToken(), "refresh-0", "the process was killed");
  const controller = new AbortController();
  const givingUp = { approve: () => controller.abort() };
  const again = (options) => admin.signIn("exa", "primary", { force: true, ...options });
  await assert.rejects(again({ signal: controller.signal, prompt: givingUp }), /cancelled/i);
  assert.equal(refreshToken(), "refresh-0", "the person gave up");
  const typing = { approve: () => {}, redirected: async () => "" };
  await assert.rejects(again({ prompt: typing }), /cancelled/i);
  assert.equal(refreshToken(), "refresh-0", "the person closed the dialog");
  await upstream.stop();
  await assert.rejects(again({ prompt: nobody }), /fetch failed/);
  assert.equal(refreshToken(), "refresh-0", "there was no network");
});

test("a finished new sign-in takes the place of every one the account had with the server", async (t) => {
  const { upstream, home, admin, refreshToken } = await start(t);
  const store = SignInStore.in(home);
  const older = `${upstream.url}?tools=older`;
  await store.record("exa", older).save({ serverUrl: older, tokens: { access_token: "old", refresh_token: "old" } });
  const done = await admin.signIn("exa", "primary", { force: true, prompt: person() });
  assert.deepEqual([done.account, done.renewed], ["primary", false]);
  assert.equal(refreshToken(), "new-1");
  assert.equal(Object.keys(store.states).length, 1);
});

test("an address that the person pastes finishes a sign-in whose browser is on another machine", async (t) => {
  const { admin, refreshToken } = await start(t);
  let address;
  const prompt = {
    approve({ url }) {
      const { searchParams } = new URL(url);
      address = `${searchParams.get("redirect_uri")}?code=approved&state=${searchParams.get("state")}`;
    },
    redirected: async () => address,
  };
  await admin.signIn("exa", "primary", { force: true, prompt });
  assert.equal(refreshToken(), "new-1");
});

test("an account joins config.json when its sign-in is finished", async (t) => {
  const { home, admin, refreshToken, accountNames } = await start(t);
  await killedLogin(home);
  assert.deepEqual(accountNames(), ["primary"], "no empty account stays behind");
  const asked = [];
  await admin.signIn("exa", "account-2", { prompt: person(asked) });
  assert.deepEqual([accountNames(), asked[0].others], [["primary", "account-2"], ["primary"]]);
  assert.equal(refreshToken("account-2"), "new-1");
});

test("of two new accounts with one sign-in record, the one that comes second does not take it over", async (t) => {
  const { admin, refreshToken } = await start(t);
  // "-" and "_" are the same there. The other one is finished while this one waits for its browser.
  const prompt = {
    async approve({ url }) {
      await admin.signIn("exa", "account-2", { prompt: person() });
      void approve(url);
    },
  };
  const second = admin.signIn("exa", "account_2", { prompt });
  await assert.rejects(second, /would share its sign-in with exa\/account-2/);
  assert.equal(refreshToken("account-2"), "new-1");
});

test("signing in takes up an account the provider refused, and renews the sign-in it has without a browser", async (t) => {
  const { home, admin, refreshToken } = await start(t);
  assert.equal(admin.nextToSignIn("exa"), "account-2", "every account is fine: a new one");
  const statistics = new Statistics(home).pool("exa");
  statistics.failed("primary", { kind: "auth", message: "401" });
  assert.equal(admin.nextToSignIn("exa"), "primary");
  assert.deepEqual(admin.accountsToSignIn(), [{ pool: "exa", account: "primary" }]);
  const done = await admin.signIn("exa", "primary", { prompt: nobody });
  assert.deepEqual([done.renewed, refreshToken()], [true, "refresh-1"]);
  assert.equal(statistics.of("primary").needsAuth, false);
  assert.deepEqual(admin.accountsToSignIn(), []);
  assert.deepEqual(admin.accountsToSignIn("exa", { all: true }), [{ pool: "exa", account: "primary" }]);
});

test("no sign-in listens where others on the network can answer it", async (t) => {
  const { upstream } = await start(t);
  const oauth = { callbackUrl: "http://0.0.0.0:8765/callback" };
  const admin = new PoolAdmin(homeWith(t, { exa: poolSettings(upstream.url, [], { oauth }) }));
  await assert.rejects(
    admin.signIn("exa", "primary", { prompt: nobody }),
    /oauth\.callbackUrl must be http:\/\/ on 127\.0\.0\.1/,
  );
});

test("an account with an API key, or with another one's sign-in, cannot sign in", async (t) => {
  const { upstream } = await start(t);
  const accounts = [{ name: "a-b" }, { name: "a_b" }, { name: "keyed", authType: "api-key", apiKeyEnv: "X" }];
  const admin = new PoolAdmin(homeWith(t, { exa: poolSettings(upstream.url, accounts) }));
  await assert.rejects(admin.signIn("exa", "keyed", { prompt: nobody }), /API-key account cannot sign in/);
  await assert.rejects(
    admin.signIn("exa", "a_b", { prompt: nobody }),
    /shares its sign-in with exa\/a-b; rename it first/,
  );
});
