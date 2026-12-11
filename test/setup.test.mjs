import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hasTomlTable, parseTableHeader, removeTomlTable, upsertTomlTable } from "../src/toml.mjs";
import { ROOT, makeTempDir } from "./helpers.mjs";

const POOL_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run";

test("TOML tables are replaced without touching the rest of the file", () => {
  const original = [
    'model = "gpt"',
    "",
    "[mcp_servers.exa]",
    'command = "old"',
    "",
    "[mcp_servers.exa.env]",
    'A = "1"',
    "",
    '[mcp_servers."node_repl"]',
    'command = "keep"',
    'notes = """',
    "[mcp_servers.exa]",
    '"""',
  ].join("\n");
  assert.deepEqual(parseTableHeader('[mcp_servers."node_repl"]'), ["mcp_servers", "node_repl"]);
  assert.equal(parseTableHeader('command = "x"'), undefined);
  const updated = upsertTomlTable(original, ["mcp_servers", "exa"], {
    command: "/new",
    args: ["serve", "exa"],
    tool_timeout_sec: 900,
  });
  assert.match(updated, /model = "gpt"/);
  assert.match(
    updated,
    /\[mcp_servers\.exa\]\ncommand = "\/new"\nargs = \["serve", "exa"\]\ntool_timeout_sec = 900\n$/
  );
  assert.doesNotMatch(updated, /command = "old"/);
  assert.doesNotMatch(updated, /\[mcp_servers\.exa\.env\]/);
  assert.match(updated, /command = "keep"/);
  assert.ok(hasTomlTable(updated, ["mcp_servers", "node_repl"]));
  assert.equal(hasTomlTable(removeTomlTable(updated, ["mcp_servers", "exa"]), ["mcp_servers", "exa"]), false);
});

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** A fake home with a legacy pi-only mcp-pool and empty Codex, Claude Code and Antigravity configs. */
function prepareHome(home) {
  const agent = join(home, ".pi", "agent");
  writeJson(join(agent, "mcp-pool.json"), {
    version: 1,
    pools: {
      exa: {
        url: POOL_URL,
        strategy: "least-spend",
        accounts: [{ name: "primary", authServer: "exa", enabled: true, weight: 1 }],
      },
    },
  });
  writeJson(join(agent, "mcp-auth.json"), {
    [`mcp__exa|${POOL_URL}`]: { serverUrl: POOL_URL, tokens: { access_token: "tok", refresh_token: "ref" } },
    "mcp__other|https://example.com/mcp": { tokens: { access_token: "keep" } },
  });
  writeJson(join(agent, "mcp.json"), {
    mcpServers: {
      exa: { command: "~/.pi/agent/bin/mcp-pool", args: ["serve", "exa"] },
      other: { url: "https://example.com/mcp" },
    },
  });
  mkdirSync(join(agent, "bin"), { recursive: true });
  writeFileSync(join(agent, "bin", "mcp-pool"), "#!/bin/sh\n");
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), 'model = "gpt"\n\n[mcp_servers.other]\ncommand = "other"\n');
  writeJson(join(home, ".claude", "settings.json"), {
    env: { CLAUDE_CODE_PLUGIN_DIRS: join(home, ".agents", "plugins") },
  });
  writeJson(join(home, ".gemini", "config", "plugins.json"), { entries: [] });
}

function runCli(home, args) {
  const res = spawnSync(join(ROOT, "bin", "mcp-pool"), args, {
    encoding: "utf8",
    env: {
      HOME: home,
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      MCP_POOL_NODE: process.execPath,
      MCP_POOL_HOME: join(home, ".config", "mcp-pool"),
    },
  });
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

test("install deploys the plugin, migrates the pi-only data and registers Codex, Claude Code and agy", (t) => {
  const tmp = makeTempDir("mcp-pool-home-");
  t.after(tmp.remove);
  const home = tmp.dir;
  prepareHome(home);
  const pluginHome = join(home, ".agents", "plugins", "mcp-pool");
  const launcher = join(pluginHome, "bin", "mcp-pool");

  const install = runCli(home, ["install", "--hosts", "codex,claude,agy"]);
  assert.equal(install.status, 0, install.output);
  assert.ok(existsSync(launcher), install.output);
  assert.equal(JSON.parse(readFileSync(join(pluginHome, "package.json"), "utf8")).name, "@orbit-labs-ai/mcp-pool");
  assert.equal(readlinkSync(join(home, ".local", "bin", "mcp-pool")), launcher);
  assert.match(install.output, /migrate: config: imported/);
  assert.match(install.output, /sign-ins: imported 1 of 1/);

  const codex = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  assert.match(codex, /\[mcp_servers\.other\]/);
  assert.ok(codex.includes(`[mcp_servers.exa]\ncommand = ${JSON.stringify(launcher)}\nargs = ["serve", "exa"]`), codex);
  assert.equal(readlinkSync(join(home, ".codex", "skills", "mcp-pool")), join(pluginHome, "skills"));
  assert.match(install.output, /claude\s+loaded as plugin/);
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".gemini", "config", "plugins.json"), "utf8")).entries, [
    { path: "~/.agents/plugins" },
  ]);

  const again = runCli(home, ["install", "--hosts", "codex,claude,agy"]);
  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /up to date/);
  assert.match(runCli(home, ["doctor"]).output, /plugin home: ~\/\.agents\/plugins\/mcp-pool \(version /);
});

test("migrate --remove-legacy cleans up only what was migrated", (t) => {
  const tmp = makeTempDir("mcp-pool-legacy-");
  t.after(tmp.remove);
  const home = tmp.dir;
  prepareHome(home);
  const agent = join(home, ".pi", "agent");
  assert.equal(runCli(home, ["migrate"]).status, 0);
  const cleanup = runCli(home, ["migrate", "--remove-legacy"]);
  assert.equal(cleanup.status, 0, cleanup.output);
  assert.equal(existsSync(join(agent, "mcp-pool.json")), false);
  assert.equal(existsSync(join(agent, "bin", "mcp-pool")), false);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(agent, "mcp-auth.json"), "utf8"))), [
    "mcp__other|https://example.com/mcp",
  ]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(agent, "mcp.json"), "utf8")).mcpServers), ["other"]);
  const auth = JSON.parse(readFileSync(join(home, ".config", "mcp-pool", "auth.json"), "utf8"));
  assert.equal(auth[`mcp__exa|${POOL_URL}`].tokens.refresh_token, "ref");
  assert.match(runCli(home, ["status", "exa"]).output, /primary/);
});

test("uninstall removes the Codex servers and the command link", (t) => {
  const tmp = makeTempDir("mcp-pool-uninstall-");
  t.after(tmp.remove);
  const home = tmp.dir;
  prepareHome(home);
  assert.equal(runCli(home, ["install", "--hosts", "codex,claude,agy"]).status, 0);
  const removal = runCli(home, ["uninstall", "--hosts", "codex,claude,agy", "--remove-files"]);
  assert.equal(removal.status, 0, removal.output);
  const codex = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  assert.doesNotMatch(codex, /mcp_servers\.exa/);
  assert.match(codex, /mcp_servers\.other/);
  assert.throws(() => lstatSync(join(home, ".local", "bin", "mcp-pool")));
  assert.throws(() => lstatSync(join(home, ".codex", "skills", "mcp-pool")));
  assert.equal(existsSync(join(home, ".agents", "plugins", "mcp-pool")), false);
});
