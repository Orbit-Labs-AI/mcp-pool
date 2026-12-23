import assert from "node:assert/strict";
import { chmodSync, statSync } from "node:fs";
import test from "node:test";
import { FORMER_INSTALL, SIGN_IN_KEY, UserHome } from "../support/cli.mjs";

const FORMER = ".pi/agent/mcp-pool.json";
const FORMER_STATE = ".pi/agent/mcp-pool-state.json";
const CONFIG = ".config/mcp-pool/config.json";
const AUTH = ".config/mcp-pool/auth.json";
const STATE = ".config/mcp-pool/state.json";

/** A home with the former install, whose data was taken over. */
function migrated(t) {
  const home = new UserHome(t, {
    ...FORMER_INSTALL,
    [FORMER_STATE]: { pools: { exa: { accounts: { primary: { spend: 4 } } } } },
  });
  const { status, output } = home.run(["migrate"]);
  assert.equal(status, 0, output);
  return home;
}

test("the former install is taken over, and removed with nothing that belongs to others", (t) => {
  const home = migrated(t);
  assert.equal(home.json(STATE).pools.exa.accounts.primary.spend, 4);
  assert.equal(statSync(home.file(STATE)).mode & 0o777, 0o600);
  assert.match(home.json(CONFIG).pools.exa.description, /Search the web/);
  chmodSync(home.file(".pi/agent/mcp.json"), 0o644);
  const { status, output } = home.run(["migrate", "--remove-legacy"]);
  assert.equal(status, 0, output);
  for (const path of [FORMER, FORMER_STATE, ".pi/agent/bin/mcp-pool"]) assert.equal(home.has(path), false, path);
  assert.deepEqual(Object.keys(home.json(".pi/agent/mcp-auth.json")), ["mcp__other|https://example.com/mcp"]);
  assert.deepEqual(Object.keys(home.json(".pi/agent/mcp.json").mcpServers), ["other"]);
  assert.equal(statSync(home.file(".pi/agent/mcp.json")).mode & 0o777, 0o600, "it holds other servers' secrets");
  assert.equal(home.json(AUTH)[SIGN_IN_KEY].tokens.refresh_token, "ref");
  assert.match(home.run(["status", "exa"]).output, /primary/);
  assert.match(
    home.run(["migrate", "--remove-legacy"]).output,
    /removed 0 migrated/,
    "a second time nothing is left to do",
  );
});

test("--overwrite takes the former settings again, but keeps a sign-in that was renewed since", (t) => {
  const home = migrated(t);
  const auth = home.json(AUTH);
  // The refresh token of the former file was spent by this renewal.
  Object.assign(auth[SIGN_IN_KEY], {
    tokens: { access_token: "tok-2", refresh_token: "ref-2" },
    tokensExpireAt: Date.now() + 3_600_000,
  });
  home.write({ [AUTH]: auth });
  assert.match(home.run(["migrate"]).output, /config: kept ~\/\.config\/mcp-pool\/config\.json \(pass --overwrite/);
  assert.match(home.run(["migrate", "--overwrite"]).output, /config: imported[\s\S]*imported 0 of 1/);
  assert.deepEqual(home.json(AUTH), auth);
});

test("a sign-in that changed since stays in the former file when the rest is removed", (t) => {
  const home = migrated(t);
  const former = home.json(".pi/agent/mcp-auth.json");
  former[SIGN_IN_KEY].tokens.refresh_token = "renewed-there";
  home.write({ ".pi/agent/mcp-auth.json": former });
  assert.match(home.run(["migrate", "--remove-legacy"]).output, /removed 0 migrated account\(s\)/);
  assert.deepEqual(home.json(".pi/agent/mcp-auth.json"), former);
});

for (const { what, change, named } of [
  {
    what: "a pool",
    named: /other exist only there/,
    change: (pools) => ({ ...pools, other: { url: "https://other.example/mcp", accounts: [] } }),
  },
  {
    what: "an account",
    named: /exa\/backup exist only there/,
    change: ({ exa }) => ({ exa: { ...exa, accounts: [...exa.accounts, { name: "backup", weight: 3 }] } }),
  },
])
  test(`the former files stay while they hold ${what} that was not taken over`, (t) => {
    const home = migrated(t);
    const former = home.json(FORMER);
    home.write({ [FORMER]: { ...former, pools: change(former.pools) } });
    assert.match(home.run(["migrate", "--remove-legacy"]).output, named);
    assert.deepEqual([home.has(FORMER), home.has(FORMER_STATE)], [true, true]);
  });

test("the former files stay while they hold statistics that were not taken over", (t) => {
  const home = migrated(t);
  home.write({ [FORMER_STATE]: { pools: { exa: { accounts: { backup: { spend: 40 } } } } } });
  assert.match(home.run(["migrate", "--remove-legacy"]).output, /exa\/backup statistics exist only there/);
  assert.equal(home.has(FORMER_STATE), true);
});

test("nothing is removed before it was taken over", (t) => {
  const home = new UserHome(t, { ...FORMER_INSTALL, [FORMER]: "{ not json" });
  const { status, output } = home.run(["migrate", "--remove-legacy"]);
  assert.equal(status, 1);
  assert.match(output, /error: Invalid JSON/);
  assert.equal(home.read(FORMER), "{ not json");
  assert.match(home.run(["migrate", "--from", home.file("nowhere")]).output, /No pi agent directory at/);
});

test("install points no host at the pools when the former data could not be taken over", (t) => {
  const codex = 'model = "gpt"\n';
  const home = new UserHome(t, { ...FORMER_INSTALL, [FORMER]: "{ not json", ".codex/config.toml": codex });
  const { status, output } = home.run(["install", "--hosts", "codex"]);
  assert.equal(status, 1);
  assert.match(output, /the migration failed, so no agent host was registered/);
  assert.equal(home.read(".codex/config.toml"), codex);
});
