import assert from "node:assert/strict";
import { chmodSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assertLoopbackCallback } from "../../src/accounts/browser-sign-in.mjs";
import { callbackPage } from "../../src/accounts/callback-page.mjs";
import { identityOf, isSignedIn } from "../../src/accounts/claims.mjs";
import { credentialOf } from "../../src/accounts/credential.mjs";
import { SignInStore } from "../../src/store/sign-ins.mjs";
import { setEnv, tempDir } from "../support/files.mjs";
import { jwt } from "../support/home.mjs";

const URL = "https://mcp.example.com/mcp";
const tokens = (access_token, refresh_token = access_token) => ({ access_token, refresh_token });
const stateOf = (name, more = {}) => ({ serverUrl: URL, tokens: tokens(name), ...more });

test("who is signed in shows in the token, and the same person twice has one identity", () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const person = (sub, team) => identityOf(stateOf(jwt({ sub, "exa:team_id": team, exp })));
  const first = person("user_1", "team_1");
  assert.deepEqual([first.sub, first.teamId, first.hasRefresh], ["user_1", "team_1", true]);
  assert.ok(first.expiresInSec > 3500 && first.expiresInSec <= 3600);
  assert.equal(person("user_1", "team_1").identityKey, first.identityKey);
  assert.notEqual(person("user_2", "team_2").identityKey, first.identityKey);
  assert.equal(identityOf(stateOf("opaque")).identityKey, undefined);
  assert.deepEqual(identityOf(undefined), {});
});

test("an account can sign in with a refresh token, or with an access token that has not ended", () => {
  const past = Date.now() - 60_000;
  const ended = jwt({ exp: Math.floor(past / 1000) });
  const cases = [
    [undefined, false],
    [{ tokens: {} }, false],
    [{ tokens: { access_token: "opaque" } }, true],
    [{ tokens: { access_token: ended } }, false],
    [{ tokens: { access_token: "opaque" }, tokensExpireAt: past }, false],
    [{ tokens: { access_token: ended, refresh_token: "r" }, tokensExpireAt: past }, true],
  ];
  for (const [state, expected] of cases) assert.equal(isSignedIn(state), expected, JSON.stringify(state));
});

test("a refresh does not bring back a sign-in that was ended or replaced while it ran", async (t) => {
  const home = tempDir(t);
  const [here, elsewhere] = [SignInStore.in(home), SignInStore.in(home)];
  const record = here.record("exa", URL);
  const accessToken = () => elsewhere.tokens("exa", URL)?.access_token;
  await record.save(stateOf("old"));
  await record.withRefreshLock(async () => {
    record.load();
    await elsewhere.remove("exa", URL);
    await record.save(stateOf("refreshed"));
  });
  assert.equal(accessToken(), undefined, "the sign-out stands");
  await record.save(stateOf("old"));
  await record.withRefreshLock(async () => {
    record.load();
    await elsewhere.record("exa", URL).save(stateOf("new sign-in"));
    await record.save(stateOf("refreshed"));
  });
  assert.equal(accessToken(), "new sign-in");
  await record.withRefreshLock(async () => {
    record.load();
    await record.save(stateOf("r1"));
    await record.save(stateOf("r1", { discovery: {} }));
  });
  assert.equal(accessToken(), "r1", "an undisturbed one saves, also more than once");
});

test("a refresh can retry the same answer after the final rename failed", async (t) => {
  const store = SignInStore.in(tempDir(t));
  const record = store.record("exa", URL);
  const folder = tempDir(t);
  symlinkSync(join(folder, "auth.json"), store.files.authPath);
  await record.save(stateOf("old"));
  await record.withRefreshLock(async () => {
    record.load();
    const rotated = stateOf("new");
    chmodSync(folder, 0o500);
    try {
      await assert.rejects(record.save(rotated), /EACCES/);
    } finally {
      chmodSync(folder, 0o700);
    }
    await record.save(rotated);
  });
  assert.equal(store.tokens("exa", URL).refresh_token, "new");
});

test("of several sign-ins with one server that of the pool's URL counts, then the newest, and a sign-out ends them all", async (t) => {
  const store = SignInStore.in(tempDir(t));
  const now = `${URL}?tools=a,b,c`;
  const save = (url, name, tokensExpireAt) => store.record("exa", url).save(stateOf(name, { tokensExpireAt }));
  const current = () => store.tokens("exa", now)?.access_token;
  await save(`${URL}?tools=a`, "older", 1_000);
  await save(`${URL}?tools=a,b`, "newer", 2_000);
  await save("https://mcp.example.com/other", "another server", 3_000);
  assert.equal(current(), "newer");
  assert.equal(store.find("exa", now).url, `${URL}?tools=a,b`, "it is renewed under the URL it was made for");
  await save(now, "exact", 500);
  assert.equal(current(), "exact");
  assert.equal(await store.remove("exa", now), true);
  assert.equal(current(), undefined, "no older one comes back");
  assert.equal(store.tokens("exa", "https://mcp.example.com/other").access_token, "another server");
  assert.equal(await store.remove("exa", now), false);
});

test("tokens that another process replaced within the same millisecond are seen: the old one is spent", async (t) => {
  const store = SignInStore.in(tempDir(t));
  const { authPath } = store.files;
  await store.record("exa", URL).save(stateOf("old"));
  assert.equal(store.tokens("exa", URL).access_token, "old");
  const before = statSync(authPath);
  const replaced = { [store.key("exa", URL)]: stateOf("neW") };
  writeFileSync(`${authPath}.tmp`, JSON.stringify(replaced).padEnd(before.size, " "));
  renameSync(`${authPath}.tmp`, authPath);
  utimesSync(authPath, before.atimeMs / 1000, before.mtimeMs / 1000);
  const { mtimeMs, size } = statSync(authPath);
  assert.deepEqual([mtimeMs, size], [before.mtimeMs, before.size], "nothing but the file itself tells them apart");
  assert.equal(store.tokens("exa", URL).refresh_token, "neW");
  assert.equal(store.record("exa", URL).load().tokens.refresh_token, "neW");
});

test("while auth.json cannot be read nobody is signed out, and no refresh starts from tokens that were read before", async (t) => {
  const store = SignInStore.in(tempDir(t));
  const { authPath } = store.files;
  const record = store.record("exa", URL);
  await record.save(stateOf("first"));
  assert.equal(store.tokens("exa", URL).access_token, "first");
  await record.save(stateOf("second"));
  chmodSync(authPath, 0o000);
  assert.equal(store.tokens("exa", URL).access_token, "first", "what was read last");
  assert.throws(() => record.load(), /EACCES/);
  chmodSync(authPath, 0o600);
  assert.equal(store.tokens("exa", URL).access_token, "second");
  assert.equal(record.load().tokens.access_token, "second");
});

test("auth.json that does not parse is left as it is, not replaced by the next sign-in", async (t) => {
  const home = tempDir(t);
  const file = join(home, "auth.json");
  for (const text of ['{ "mcp__exa|', "[]"]) {
    writeFileSync(file, text);
    const store = SignInStore.in(home);
    assert.deepEqual(store.tokens("exa", URL), undefined);
    await assert.rejects(store.record("exa", URL).save(stateOf("new")), /Invalid JSON/);
    assert.equal(statSync(file).size, text.length);
  }
});

test("processes of every release name the same credentials by the same digest", async (t) => {
  // Released in 0.0.4. With another formula an old and a new server would each take the other's refused account back.
  const store = SignInStore.in(tempDir(t));
  const spec = { url: URL, provider: "exa" };
  await store.record("exa", URL).save({ tokens: tokens("access", "refresh"), tokensExpireAt: 1_700_000_000_000 });
  setEnv(t, { MCP_POOL_TEST_KEY: "key-0123456789" });
  const digestOf = (account) => credentialOf(account, spec, store).digest();
  assert.equal(digestOf({ authServer: "exa", authType: "oauth" }), "c4f0febfa669c5bf");
  assert.equal(digestOf({ authServer: "exa-lost", authType: "oauth" }), "e0ba30b49a6ad104");
  assert.equal(digestOf({ authType: "api-key", apiKeyEnv: "MCP_POOL_TEST_KEY" }), "41694559aaa7be07");
  const signedIn = credentialOf({ authServer: "exa", authType: "oauth" }, spec, store);
  assert.equal(signedIn.changedSince({ authTokenDigestAtFailure: "a0561fd649cdb6ba" }), false, "the refused token");
  assert.equal(signedIn.changedSince({ authTokenDigestAtFailure: "0123456789abcdef" }), true, "another one");
});

test("a sign-in answers only to this machine", () => {
  const fine = [undefined, "http://127.0.0.1/callback", "http://localhost:8765/callback", "http://[::1]:9000/callback"];
  for (const url of fine) assert.doesNotThrow(() => assertLoopbackCallback(url), String(url));
  const refused = [
    "http://0.0.0.0:8765/callback",
    "http://192.0.2.1/callback",
    "https://127.0.0.1/callback",
    "nonsense",
  ];
  for (const url of refused) assert.throws(() => assertLoopbackCallback(url), /must be http/, url);
});

test("the browser's last page says that the approval arrived, not that the sign-in worked, and quotes nothing as HTML", () => {
  const page = callbackPage("exa", "primary", { ok: true });
  assert.match(page, /Authorization received for exa \(primary\)/);
  assert.doesNotMatch(page, /signed in/i);
  const failed = callbackPage("exa", "<b>", { ok: false, message: "<script>", details: "a & b" });
  assert.match(failed, /Sign-in failed for exa \(&lt;b&gt;\)[\s\S]*&lt;script&gt;<pre>a &amp; b<\/pre>/);
});
