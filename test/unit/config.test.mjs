import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PoolConfig } from "../../src/store/config.mjs";
import {
  hostTimeoutSeconds,
  poolUrl,
  signInNamespace,
  strategyNamed,
  toolTimeoutSeconds,
} from "../../src/store/spec.mjs";
import { mcpNamespace } from "../../vendor/pi-mcp.mjs";
import { readJson } from "../support/files.mjs";
import { homeWith } from "../support/home.mjs";

const URL = "https://mcp.example.com/mcp";
const configOf = (t, pools) => {
  const home = homeWith(t, pools);
  return { config: new PoolConfig(home), file: join(home, "config.json") };
};
const namesIn = (file, pool) => readJson(file).pools[pool].accounts.map(({ name }) => name);

test("until there is a config.json the pools are Exa and Tavily, and the first change writes them down", async (t) => {
  const { config, file } = configOf(t, {});
  const fresh = new PoolConfig(join(file, "..", "elsewhere"));
  assert.deepEqual(fresh.poolNames, ["exa", "tavily"]);
  assert.deepEqual(config.poolNames, [], "a file without pools has none");
  await fresh.addAccount("exa", "work");
  assert.deepEqual(namesIn(fresh.path, "exa"), ["work"]);
  assert.ok(readJson(fresh.path).pools.tavily);
});

test("what a pool leaves out has a usual value, and what makes no sense is not taken", (t) => {
  const accounts = [
    { name: "a", weight: 0, budget: -1 },
    { name: "b", weight: "3", budget: "20" },
    "junk",
    { note: "no name" },
  ];
  const { config } = configOf(t, { exa: { url: URL, strategy: "cost", timeoutSeconds: "nonsense", accounts } });
  const pool = config.pool("exa");
  assert.deepEqual(
    [pool.provider, pool.strategy, pool.timeoutSeconds, pool.cooldownSeconds],
    ["exa", "least-spend", 120, 120],
  );
  assert.deepEqual(
    pool.accounts.map(({ name, enabled, weight, budget, authType, authServer }) => [
      name,
      enabled,
      weight,
      budget,
      authType,
      authServer,
    ]),
    [
      ["a", true, 1, null, "oauth", "exa-a"],
      ["b", true, 3, 20, "oauth", "exa-b"],
    ],
  );
  assert.throws(() => config.pool("nope"), /Unknown pool "nope". Configured pools: exa/);
});

test("a change keeps what it does not know, and one that is refused changes nothing", async (t) => {
  const { config, file } = configOf(t, { exa: { url: URL, mine: 1, accounts: [{ name: "Work", note: "kept" }] } });
  await config.changeAccount("exa", "work", { weight: 3, budget: 5 });
  await config.changeAccount("exa", "WORK", { budget: undefined });
  const { exa } = readJson(file).pools;
  assert.deepEqual([exa.mine, exa.accounts], [1, [{ name: "Work", note: "kept", weight: 3 }]]);
  const before = readFileSync(file, "utf8");
  await assert.rejects(config.changeAccount("exa", "nobody", { weight: 1 }), /"nobody" not found in pool "exa"/);
  await assert.rejects(config.addAccount("exa", "no spaces!"), /Invalid account name/);
  await assert.rejects(config.setStrategy("exa", "random"), /Unsupported strategy "random"/);
  assert.equal(readFileSync(file, "utf8"), before);
});

test("a config.json that holds no pools as JSON is the user's to repair", async (t) => {
  const { config, file } = configOf(t, {});
  for (const text of ["{ not json", "[1, 2]"]) {
    writeFileSync(file, text);
    assert.throws(() => config.poolNames, /Invalid JSON/);
    await assert.rejects(config.addAccount("exa", "work"), /Invalid JSON/);
    assert.equal(readFileSync(file, "utf8"), text);
  }
});

test("two accounts never share one sign-in record, also across pools", async (t) => {
  const { config, file } = configOf(t, {
    exa: { url: URL, accounts: [{ name: "a-b" }, { name: "x" }] },
    "exa-x": { url: URL, accounts: [] },
  });
  await assert.rejects(config.addAccount("exa", "a_b"), /would share its sign-in with exa\/a-b/);
  await assert.rejects(config.addAccount("exa-x", "primary"), /would share its sign-in with exa\/x/);
  await assert.rejects(
    config.changeAccount("exa", "x", { authServer: "exa-a_b" }),
    /would share its sign-in with exa\/a-b/,
  );
  assert.throws(() => config.planned("exa", "a_b"), /would share/);
  await config.addAccount("exa", "c");
  assert.deepEqual(namesIn(file, "exa"), ["a-b", "x", "c"]);
  assert.equal(signInNamespace("exa-a_b-c"), mcpNamespace("exa-a_b-c"), "as the MCP client names them");
});

test("of two accounts with one sign-in in a file edited by hand, the first works on and the second is left out", (t) => {
  const { config } = configOf(t, {
    exa: { url: URL, accounts: [{ name: "a-b" }, { name: "a_b" }, { name: "twice" }, { name: "twice" }] },
  });
  assert.deepEqual(
    config.pool("exa").accounts.map(({ enabled, sharedSignInWith }) => [enabled, sharedSignInWith]),
    [
      [true, undefined],
      [false, "exa/a-b"],
      [true, undefined],
      [false, "exa/twice"],
    ],
  );
  assert.deepEqual(
    config.sharedSignIns.map(({ id, owner }) => [id, owner]),
    [
      ["exa/a_b", "exa/a-b"],
      ["exa/twice", "exa/twice"],
    ],
  );
});

test("an account with an API key takes nobody's sign-in, whatever its name, until it wants one of its own", async (t) => {
  const { config } = configOf(t, { exa: { url: URL, accounts: [{ name: "a-b" }] } });
  await config.addAccount("exa", "a_b", { authType: "api-key", apiKeyEnv: "EXAMPLE" });
  assert.deepEqual(config.sharedSignIns, []);
  assert.equal(config.pool("exa").accounts[1].enabled, true);
  await assert.rejects(config.changeAccount("exa", "a_b", { authType: "oauth" }), /share/);
});

test("every call sends the account's secret, so a pool is reached by https, or on this machine", () => {
  for (const url of ["https://mcp.exa.ai/mcp", "http://127.0.0.1:9999/mcp", "http://localhost:9999/mcp"])
    assert.equal(poolUrl(url), url);
  for (const url of ["http://mcp.exa.ai/mcp", "file:///tmp/x", "ftp://example.com/mcp", "not a url", undefined])
    assert.throws(() => poolUrl(url), /Invalid URL/, String(url));
});

test("a strategy goes by its former names too", () => {
  assert.deepEqual(["cost-balanced", "RR", "least-spend"].map(strategyNamed), [
    "least-spend",
    "least-in-flight-rr",
    "least-spend",
  ]);
});

test("research and Agent runs have the time they need, whatever the pool gives its quick tools, and hosts wait longer", () => {
  const pool = { timeoutSeconds: 120 };
  assert.deepEqual(
    ["tavily_search", "tavily_research", "agent_run"].map((tool) => toolTimeoutSeconds(pool, tool)),
    [120, 960, 960],
  );
  assert.equal(toolTimeoutSeconds({ timeoutSeconds: 1800 }, "tavily_research"), 1800);
  assert.deepEqual([120, 1800, undefined].map(hostTimeoutSeconds), [1020, 1860, 1020]);
});
