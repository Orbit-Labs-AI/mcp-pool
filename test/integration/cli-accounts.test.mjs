import assert from "node:assert/strict";
import test from "node:test";
import { UserHome } from "../support/cli.mjs";

const URL = "https://mcp.exa.ai/mcp";
const CONFIG = ".config/mcp-pool/config.json";
const AUTH = ".config/mcp-pool/auth.json";
const STATE = ".config/mcp-pool/state.json";

function start(t, accounts) {
  const home = new UserHome(t, { [CONFIG]: { version: 1, pools: { exa: { url: URL, provider: "exa", accounts } } } });
  return {
    home,
    accounts: () => home.json(CONFIG).pools.exa.accounts,
    /** Runs a command that has to work, and returns what it said. */
    run(...words) {
      const { status, output } = home.run(words);
      assert.equal(status, 0, output);
      return output;
    },
    /** Runs one that has to fail. */
    refuse(message, ...words) {
      const { status, output } = home.run(words);
      assert.equal(status, 1, output);
      assert.match(output, message);
    },
  };
}

test("an account can be weighted, given a budget, corrected, left out and taken back", (t) => {
  const { run, accounts, home } = start(t, [{ name: "work" }]);
  assert.equal(run("weight", "exa", "WORK", "3"), "Set the weight of exa/work to 3.\n");
  assert.equal(run("set-budget", "exa", "work", "7.5"), "Set the budget of exa/work to $7.5000.\n");
  assert.equal(
    run("set-spend", "exa", "work", "2.5"),
    "Calibrated exa/work to $2.5000 (tracked=$0.0000, offset=+$2.5000).\n",
  );
  assert.equal(run("disable", "exa", "work"), "Disabled exa/work.\n");
  assert.deepEqual(accounts(), [{ name: "work", weight: 3, budget: 7.5, enabled: false }]);
  home.write({
    [STATE]: {
      pools: {
        exa: { accounts: { work: { cooldownUntil: Date.now() + 9e5, cooldownReason: "quota", needsAuth: true } } },
      },
    },
  });
  run("enable", "exa", "work");
  const { cooldownUntil, needsAuth } = home.json(STATE).pools.exa.accounts.work;
  assert.deepEqual([cooldownUntil, needsAuth], [0, false]);
  run("set-budget", "exa", "work", "clear");
  assert.deepEqual(accounts(), [{ name: "work", weight: 3, enabled: true }]);
});

test("an API key comes from one place: a new one takes the place of the other", (t) => {
  const { run, refuse, accounts } = start(t, []);
  run("add-key", "exa", "keyed", "--env", "EXA_KEY", "--mode", "query", "--weight", "2");
  assert.equal(
    run("add-key", "exa", "keyed", "--keychain", "exa-keyed"),
    "Configured API-key account exa/keyed (keychain:exa-keyed).\n",
  );
  const [{ apiKeyEnv, keychainService, apiKeyMode, weight }] = accounts();
  assert.deepEqual([apiKeyEnv, keychainService, apiKeyMode, weight], [undefined, "exa-keyed", "query", 2]);
  refuse(/--env <VAR> or --keychain <service>/, "add-key", "exa", "keyed", "--env", "A", "--keychain", "b");
  refuse(/^mcp-pool error: Usage: mcp-pool add-key/, "add-key", "exa", "keyed");
});

test("removing an account with a key, or one left out for its shared sign-in, never signs the owner out", (t) => {
  const { run, home, accounts } = start(t, [
    { name: "primary" },
    { name: "duplicate", authServer: "exa" },
    { name: "keyed", authType: "api-key", authServer: "exa", apiKeyEnv: "DUMMY" },
  ]);
  const auth = { [`mcp__exa|${URL}`]: { tokens: { access_token: "synthetic-token" } } };
  const spent = { primary: { spend: 1 }, keyed: { spend: 2 }, duplicate: { spend: 3 } };
  home.write({ [AUTH]: auth, [STATE]: { pools: { exa: { accounts: spent } } } });
  for (const name of ["keyed", "duplicate"]) run("remove", "exa", name);
  assert.deepEqual(Object.keys(home.json(STATE).pools.exa.accounts), ["primary"], "another account may get the name");
  assert.deepEqual([home.json(AUTH), accounts()], [auth, [{ name: "primary" }]]);
  assert.equal(run("logout", "exa", "primary"), "Signed out exa/primary.\n");
  assert.deepEqual(home.json(AUTH), {});
  assert.equal(run("logout", "exa", "primary"), "No stored OAuth tokens for exa/primary.\n");
});

test("what a command does not know stops it before it changes anything", (t) => {
  const { refuse, home } = start(t, [{ name: "primary" }]);
  const before = home.read(CONFIG);
  refuse(/"mcp-pool remove" has no option --dry-run, so nothing was done/, "remove", "exa", "primary", "--dry-run");
  refuse(/"mcp-pool logout" has no option -n/, "logout", "exa", "primary", "-n");
  refuse(/Usage: mcp-pool remove <pool> <account>/, "remove", "exa", "primary", "surplus");
  refuse(/Unknown pool "exsa"\. Configured pools: exa/, "reset-stats", "exsa");
  refuse(/Account "nobody" not found in pool "exa"/, "test", "exa", "nobody");
  refuse(/Usage: mcp-pool weight <pool> <account> <1-100>/, "weight", "exa", "primary", "0");
  refuse(
    /Unknown command "frobnicate"\. There are: status, .*, serve, .*Run "mcp-pool --help" for usage/,
    "frobnicate",
  );
  assert.equal(home.read(CONFIG), before);
  assert.equal(home.has(STATE), false);
});

test("a broken credential file is identified without quoting its contents", (t) => {
  const { home } = start(t, [{ name: "work" }]);
  const broken = '{"tokens":{"refresh_token":fixtureX}}';
  home.write({ [AUTH]: broken });
  const { status, output } = home.run(["logout", "exa", "work"]);
  assert.equal(status, 1);
  assert.match(output, /Invalid JSON in .*auth\.json/);
  assert.doesNotMatch(output, /fixtureX/);
  assert.equal(home.read(AUTH), broken);
});

test("the status is there for scripts too, and a pool that does not load is a problem and no obstacle", (t) => {
  const { run, home } = start(t, [{ name: "work" }]);
  const [status] = JSON.parse(run("status", "--json")).pools;
  assert.deepEqual([status.pool, status.accounts[0].name, status.totalConfigured], ["exa", "work", 1]);
  assert.match(
    run("status", "exa"),
    /=== exa: 0 active \/ 0 signed in \/ 1 configured ===[\s\S]*- work +\[NOT-SIGNED-IN\]/,
  );
  home.write({ [CONFIG]: { pools: { exa: { url: URL, accounts: [] }, broken: { url: "ftp://x", accounts: [] } } } });
  const { status: code, output } = home.run(["status", "--json"]);
  const { pools, problems } = JSON.parse(output);
  assert.deepEqual([code, pools.length, problems.length], [1, 1, 1]);
  assert.match(problems[0], /^broken: Invalid URL/);
  const tested = home.run(["test"]);
  assert.equal(tested.status, 1);
  assert.match(tested.output, /=== Testing exa ===\n\nProblems: broken: Invalid URL/);
});

test("help lists every command with its usage, wherever it is asked for", (t) => {
  const { run } = start(t, []);
  const help = run("--help");
  assert.match(help, /mcp-pool remove <pool> <account>\n[\s\S]*mcp-pool install \[--hosts pi,codex,claude,agy\]/);
  for (const words of [[], ["help"], ["remove", "exa", "--help"], ["status", "-h"]]) assert.equal(run(...words), help);
  assert.match(run("--version"), /^\d+\.\d+\.\d+\n$/);
});
