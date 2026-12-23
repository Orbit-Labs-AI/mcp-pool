import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import extension from "../../pi/mcp-pool.mjs";
import { Statistics } from "../../src/store/statistics.mjs";
import { readJson, setEnv, tempDir, writeFiles } from "../support/files.mjs";
import { homeWith, LAUNCHER, poolSettings, signIn, startPool, tokensOf } from "../support/home.mjs";
import { approve, fails, OAuthUpstream, Upstream } from "../support/upstream.mjs";
import { until } from "../support/wait.mjs";

const URL = "https://mcp.exa.ai/mcp";

/** Pi with the extension over this data folder. `picks` are what the user chooses in the dialogs, one after another. */
function startPi(t, home, { picks = [], answers = {}, ui = {}, ...overrides } = {}) {
  setEnv(t, { MCP_POOL_HOME: home });
  const servers = new Map();
  const handlers = new Map();
  const commands = new Map();
  extension({
    on: (name, handler) => handlers.set(name, handler),
    registerMcpServer: (name, server) => servers.set(name, server),
    registerCommand: (name, command) => commands.set(name, command),
  });
  const offered = {};
  const select = async (title, items) => {
    offered[title] = items;
    const pick = picks.shift();
    return pick && items.find((item) => item.startsWith(pick));
  };
  let live = true;
  const notices = [];
  const questions = [];
  const dialogs = {
    notify(message, level) {
      notices.push({ message, level });
    },
    confirm(title, message) {
      questions.push({ title, message });
      return answers.confirm ? answers.confirm(title, message) : true;
    },
    select,
    input: answers.input ?? (() => undefined),
    ...ui,
  };
  const ctx = {
    mode: "tui",
    hasUI: true,
    get ui() {
      if (!live) throw new Error("This extension ctx is stale");
      return dialogs;
    },
    ...overrides,
  };
  const command = commands.get("mcp-pool");
  return {
    servers,
    offered,
    expire() {
      live = false;
    },
    notices,
    questions,
    emit: (name, event) => handlers.get(name)(event, ctx),
    run: (line = "") => command.handler(line, ctx),
    complete: async (line) => (await command.getArgumentCompletions(line))?.map(({ value }) => value),
  };
}
const said = ({ notices }) => notices.at(-1).message;
const accountsIn = (home) => readJson(join(home, "config.json")).pools.exa.accounts;

test("Pi status JSON hides embedded credentials and keeps ordinary pool URL parameters", async (t) => {
  const url = "https://user:password@mcp.exa.ai/mcp?tools=web_search_exa&exaApiKey=synthetic-key";
  const pi = startPi(t, homeWith(t, { exa: poolSettings(url, []) }));
  await pi.run("status --json");
  assert.deepEqual(
    JSON.parse(said(pi)).pools.map((pool) => pool.url),
    ["https://mcp.exa.ai/mcp?tools=web_search_exa&exaApiKey=[REDACTED]"],
  );
});

test("Pi gets a server for every pool, and waits as long as its longest tool may take", (t) => {
  const { servers } = startPi(
    t,
    homeWith(t, {
      tavily: { url: "https://mcp.tavily.com/mcp/", timeoutSeconds: 120, exposure: "direct" },
      broken: {},
    }),
  );
  assert.deepEqual([...servers.keys()], ["tavily"]);
  const { command, args, timeout, exposure, description } = servers.get("tavily");
  assert.deepEqual([command, args, timeout, exposure], [LAUNCHER, ["serve", "tavily"], 1020, "direct"]);
  assert.match(description, /Tavily/);
});

test("a config.json that does not read keeps neither Pi nor the command from working, which says so", async (t) => {
  const home = tempDir(t);
  writeFiles(home, { "config.json": "{ not json" });
  const first = startPi(t, home);
  assert.equal(first.servers.size, 0);
  assert.deepEqual(await first.complete("login "), undefined);
  assert.deepEqual(await first.complete("he"), ["help"]);
  await first.run("help");
  assert.equal(first.notices.at(-1).level, "info");
  assert.match(said(first), /\/mcp-pool status[\s\S]*login[\s\S]*reset-stats/);
  first.notices.length = 0;
  await first.run("status");
  assert.deepEqual([first.notices[0].level, /Invalid JSON/.test(said(first))], ["error", true]);
  writeFiles(home, { "config.json": { pools: {} } });
  const second = startPi(t, home);
  await first.run("status");
  await second.run("status");
  assert.match(said(first), /Not registered: config: Invalid JSON/, "what kept its servers out is still true");
  assert.equal(said(second), "No pools are configured.");
});

test("/mcp-pool status shows every pool that loads, and why another one does not", async (t) => {
  const pools = { exa: { url: URL, accounts: [] }, broken: { url: "http://not-encrypted.example", accounts: [] } };
  const pi = startPi(t, homeWith(t, pools));
  await pi.run("status");
  assert.match(said(pi), /^exa: 0 active[\s\S]*Not registered: broken: [\s\S]*Problems: broken: Invalid URL/);
  assert.equal(pi.notices.at(-1).level, "error");
});

test("/mcp-pool takes the commands of the command line, with their words and completions", async (t) => {
  const home = homeWith(t, { exa: { url: URL, accounts: [{ name: "work" }] }, tavily: { url: URL, accounts: [] } });
  const pi = startPi(t, home);
  await pi.run("sync exa");
  assert.match(said(pi), /^\[exa\] synced 0 account\(s\)[\s\S]*exa: 0 active/);
  assert.doesNotMatch(said(pi), /tavily/);
  await pi.run("strategy exa rr");
  assert.equal(said(pi), 'Set the strategy of "exa" to "least-in-flight-rr". Running servers reload it automatically.');
  await pi.run("weight exa work 3");
  assert.equal(accountsIn(home)[0].weight, 3);
  await pi.run("weight exa work many");
  assert.deepEqual(pi.notices.at(-1), {
    level: "warning",
    message: "Usage: /mcp-pool weight <pool> <account> <1-100>",
  });
  await pi.run("sync nope");
  assert.match(said(pi), /Unknown pool "nope"/);
  await pi.run("frobnicate");
  assert.match(said(pi), /Unknown command "frobnicate"/);
  assert.deepEqual(await pi.complete("login e"), ["login exa"]);
  assert.deepEqual(await pi.complete("remove exa "), ["remove exa work"]);
});

test("the menu does what the commands do", async (t) => {
  const home = homeWith(t, { exa: { url: URL, strategy: "cost", accounts: [{ name: "work" }, { name: "old" }] } });
  const picks = [
    "Switch load-balancing",
    "exa (current: least-spend)",
    "least-in-flight-rr",
    "Manage accounts",
    "exa/work [not signed in]",
    "Disable",
    "Manage accounts",
    "exa/old",
    "Remove account",
    "Reset stats",
    "View status",
    "Close",
  ];
  const pi = startPi(t, home, { picks });
  await pi.run();
  assert.deepEqual([picks, pi.questions.length], [[], 1]);
  assert.deepEqual(
    pi.notices.map(({ message }) => message.split("\n")[0]),
    [
      'Set the strategy of "exa" to "least-in-flight-rr". Running servers reload it automatically.',
      "Disabled exa/work.",
      "Removed exa/old, its stored credentials and its statistics.",
      "Reset statistics and cooldowns of all pools.",
      "exa: 0 active / 0 signed in / 1 configured",
    ],
  );
  assert.deepEqual(
    accountsIn(home).map(({ name, enabled }) => [name, enabled]),
    [["work", false]],
  );
});

test("removing an account is asked about, and No keeps it", async (t) => {
  const home = homeWith(t, { exa: { url: URL, accounts: [{ name: "work" }] } });
  const pi = startPi(t, home, { answers: { confirm: () => false } });
  await pi.run("remove exa work");
  assert.match(pi.questions[0].message, /Remove exa\/work and its stored tokens\?/);
  assert.deepEqual([pi.notices, accountsIn(home).length], [[], 1]);
});

test("an account with an API key is offered no sign-out, which would leave its key in use", async (t) => {
  const accounts = [{ name: "keyed", authType: "api-key", apiKeyEnv: "X" }, { name: "work" }];
  const picks = ["Manage", "exa/keyed", "Back", "Manage", "exa/work", "Back"];
  const pi = startPi(t, homeWith(t, { exa: { url: URL, accounts } }), { picks });
  await pi.run();
  const offers = (account) => pi.offered[`Action for exa/${account}:`].some((item) => item.startsWith("Sign out"));
  assert.deepEqual([offers("keyed"), offers("work")], [false, true]);
});

test("a sign-in from the menu ends with a pasted address, and Esc keeps the account as it was", async (t) => {
  const upstream = await OAuthUpstream.start(t);
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "primary" }]) });
  await signIn(home, "primary", upstream.url, "a", { tokens: { access_token: "a", refresh_token: "r" } });
  const refreshToken = (name) => tokensOf(home, name, upstream.url)?.refresh_token;
  const picks = ["Sign in: exa", "primary (signed in", "Copy URL", undefined];
  const cancelled = startPi(t, home, { picks });
  await cancelled.run();
  assert.match(said(cancelled), /\[exa\/primary\] ✗ Sign-in failed: Sign-in cancelled/);
  assert.equal(refreshToken("primary"), "r");
  const typed = ["work", undefined];
  const input = async (_title, address) => {
    const name = typed.shift();
    if (name) return name;
    void approve(address);
    return new Promise(() => {});
  };
  const added = startPi(t, home, { picks: ["Sign in: exa", "+ Add new", "Copy URL", undefined], answers: { input } });
  await added.run();
  assert.match(said(added), /^\[exa\/work\] ✓ Signed in/);
  assert.equal(refreshToken("work"), "new-1");
});

test("a sign-in that waits for its browser ends with the session, and the next one of --all does not begin", async (t) => {
  const upstream = await OAuthUpstream.start(t);
  const asked = [];
  const input = (_title, address, { signal }) => {
    asked.push(address);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("closed"))));
  };
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "one" }, { name: "two" }]) });
  const pi = startPi(t, home, { ui: { input } });
  const running = pi.run("login --all --no-browser");
  await until(() => asked.length === 1, "the question");
  await pi.emit("session_shutdown");
  await running;
  assert.equal(asked.length, 1);
  assert.deepEqual(
    accountsIn(home).map(({ name }) => name),
    ["one", "two"],
  );
});

test("/mcp-pool test connects every account and marks the one that fails", async (t) => {
  const { home, upstream } = await startPool(t);
  upstream.intercept = async (request, response) => {
    if (request.headers.authorization !== "Bearer tok_b") return false;
    response.writeHead(500).end();
    return true;
  };
  const pi = startPi(t, home);
  await pi.run("test exa");
  assert.match(said(pi), /primary: ✓ OK \(\d+ms, 4 tools\)\n {2}- backup: ✗ FAILED .*\n {2}- third: ✓ OK/);
  assert.equal(pi.notices.at(-1).level, "error");
});

test("an account that lost its sign-in is named once, with the command that signs it in again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const accounts = [{ name: "fine" }, { name: "lost" }, { name: "never-used" }, { name: "off", enabled: false }];
  const home = homeWith(t, { exa: { url: URL, provider: "exa", accounts } });
  await signIn(home, "fine", URL, "tok");
  const statistics = new Statistics(home).pool("exa");
  for (const name of ["fine", "lost", "off"]) statistics.started(name);
  const notices = [];
  const begin = async (mode = "tui") => {
    const pi = startPi(t, home, { mode });
    await pi.emit("session_start", { reason: "startup" });
    t.mock.timers.tick(3_000);
    t.mock.timers.reset();
    for (let i = 0; i < 40 && pi.notices.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    notices.push(...pi.notices.splice(0));
    await pi.emit("session_shutdown");
  };
  await begin("print");
  assert.equal(notices.length, 0, "nobody reads it there");
  await begin();
  assert.match(notices[0].message, /an account has no valid sign-in[\s\S]*\/mcp-pool login exa lost$/);
  await begin();
  assert.equal(notices.length, 1, "not again at every start");
  statistics.answered("lost", { startedAt: Date.now() + 1 });
  await begin();
  assert.equal(notices.length, 2, "a later sign-out is a new one");
});

test("a command whose session was replaced ends quietly", async (t) => {
  const upstream = await Upstream.start(t, { answer: () => fails("unused") });
  const pi = startPi(t, homeWith(t, { exa: poolSettings(upstream.url, []) }));
  const running = pi.run("status");
  pi.expire();
  await running;
  await pi.emit("session_shutdown");
  await pi.run("status");
  assert.deepEqual(pi.notices, []);
});
