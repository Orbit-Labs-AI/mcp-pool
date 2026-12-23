import assert from "node:assert/strict";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { UserHome } from "../support/cli.mjs";
import { configure, poolSettings, signIn } from "../support/home.mjs";
import { packedPackage } from "../support/packed.mjs";
import { piProgram } from "../support/sandbox.mjs";
import { ServerProcess } from "../support/server.mjs";
import { limitFirst, OAuthUpstream, Upstream } from "../support/upstream.mjs";

const CODEX = ".codex/config.toml";

/** The package as npm installs it. */
const command = join(packedPackage(), "bin", "mcp-pool");

/** What Codex starts for a pool, as its config says. */
function codexServer(home, pool) {
  const table = home.read(CODEX).split(`[mcp_servers.${pool}]\n`)[1];
  const value = (key) => JSON.parse(new RegExp(`^${key} = (.*)$`, "m").exec(table)[1]);
  return { command: value("command"), args: value("args") };
}

test("the tarball registers all four hosts and uninstall removes the plugin and all its links", (t) => {
  const home = new UserHome(t, { ".claude/settings.json": { env: { CLAUDE_CODE_PLUGIN_DIRS: "~/.agents/plugins" } } });
  home.program("pi", { script: `exec "${process.execPath}" "${piProgram}" "$@"` });
  const registered = ".pi/agent/settings.json";
  const installed = home.file(".local/bin/mcp-pool");
  const hosts = ["--hosts", "pi,codex,claude,agy"];
  const install = home.run(["install", ...hosts], { command });
  assert.equal(install.status, 0, install.output);
  const doctor = home.run(["doctor", "--json"], { command: installed });
  assert.equal(doctor.status, 0, doctor.output);
  assert.deepEqual(JSON.parse(doctor.output).parity.hosts, { pi: "ok", codex: "ok", claude: "ok", agy: "ok" });
  assert.equal(home.json(registered).packages.length, 1);
  for (const name of ["exa", "tavily"]) {
    assert.deepEqual(codexServer(home, name), { command: join(home.plugin, "bin", "mcp-pool"), args: ["serve", name] });
    assert.deepEqual(home.json(".agents/plugins/mcp-pool/.claude-plugin/plugin.json").mcpServers[name].args, [
      "serve",
      name,
    ]);
    assert.deepEqual(home.json(".agents/plugins/mcp-pool/mcp_config.json").mcpServers[name].args, [
      "${PLUGIN_ROOT}/bin/mcp-pool",
      "serve",
      name,
    ]);
  }
  const uninstall = home.run(["uninstall", ...hosts, "--remove-files"], { command: installed });
  assert.equal(uninstall.status, 0, uninstall.output);
  assert.deepEqual(home.json(registered).packages ?? [], []);
  assert.equal(home.read(CODEX).trim(), "");
  for (const path of [installed, home.plugin, home.file(".codex/skills/mcp-pool")]) {
    assert.equal(lstatSync(path, { throwIfNoEntry: false }), undefined, path);
  }
  assert.doesNotMatch(home.read(".gemini/config/plugins.json"), /mcp-pool/);
  assert.equal(home.has(".config/mcp-pool"), false);
});

test("the published package installs itself, and Codex searches with two accounts through the installed copy", async (t) => {
  const upstream = await Upstream.start(t);
  const home = new UserHome(t, { [CODEX]: "" });
  configure(home.data, { exa: poolSettings(upstream.url, [{ name: "primary" }, { name: "work" }]) });
  const install = home.run(["install", "--hosts", "codex"], { command });
  assert.equal(install.status, 0, install.output);
  await signIn(home.data, "primary", upstream.url, "tok_p");
  await signIn(home.data, "work", upstream.url, "tok_w");

  const start = codexServer(home, "exa");
  assert.equal(start.command, join(home.plugin, "bin", "mcp-pool"));
  // A host that was started from the desktop knows no PATH of a shell.
  const server = ServerProcess.start(t, home.data, {
    ...start,
    env: { HOME: home.path, PATH: "/usr/bin:/bin", MCP_POOL_NODE: process.execPath },
  });
  assert.equal((await server.initialize()).serverInfo.name, "mcp-pool-exa");
  upstream.answer = limitFirst();
  const result = await server.call("web_search_exa", { query: "packed" });
  const [limited, taken] = upstream.tokens[0] === "tok_p" ? ["primary", "work"] : ["work", "primary"];
  assert.equal(result._meta.poolAccount, taken);
  await server.leave();

  const installed = home.file(".local/bin/mcp-pool");
  const status = home.run(["status", "exa"], { command: installed });
  assert.match(status.output, /exa: 1 active \/ 2 signed in \/ 2 configured/);
  assert.match(status.output, new RegExp(`${limited} +\\[COOLDOWN\\(\\d+S:RATE_LIMIT\\)\\]`));
  assert.match(
    home.run(["enable", "exa", limited], { command: installed }).output,
    /its cooldown and sign-in failure are cleared/,
  );
  assert.match((await home.runWithServer(["test"], { command: installed })).output, /primary: ✓ OK[\s\S]*work: ✓ OK/);
  assert.equal(home.run(["doctor"], { command: installed }).status, 0);
});

test("a person signs a second account in from the terminal, and a running server uses it", async (t) => {
  const upstream = await OAuthUpstream.start(t);
  const home = new UserHome(t, {});
  configure(home.data, { exa: poolSettings(upstream.url, []) });
  const server = ServerProcess.start(t, home.data, { command });
  await server.initialize();
  assert.match(
    (await server.request("tools/call", { name: "web_search_exa", arguments: {} })).error.message,
    /has no accounts yet; "mcp-pool login exa" adds one/,
  );
  // The browser of this person approves at once.
  const browser = `exec "${process.execPath}" -e '
    const { searchParams } = new URL(process.argv[1]);
    fetch(searchParams.get("redirect_uri") + "?code=approved&state=" + searchParams.get("state"));
  ' "$1"`;
  for (const name of ["open", "xdg-open"]) home.program(name, { script: browser });
  const login = await home.runWithServer(["login", "exa"], { command });
  assert.equal(login.status, 0, login.output);
  assert.match(login.output, /\[exa\/primary\] Authorization URL:[\s\S]*\[exa\/primary\] ✓ Signed in/);
  assert.equal((await server.call("web_search_exa", { query: "q" }))._meta.poolAccount, "primary");
});
