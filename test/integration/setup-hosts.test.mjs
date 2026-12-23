import assert from "node:assert/strict";
import { lstatSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { UserHome } from "../support/cli.mjs";

const CODEX = ".codex/config.toml";
const AGY = ".gemini/config/plugins.json";
const NPM = "npm:@orbit-labs-ai/mcp-pool";
const launcherOf = (home) => join(home.plugin, "bin", "mcp-pool");
const install = (home, host) => home.run(["install", "--hosts", host]);
const uninstall = (home, host) => home.run(["uninstall", "--hosts", host]);

test("Codex keeps a server of the user's own, and loses only those that start mcp-pool", (t) => {
  const own =
    '[mcp_servers.exa]\ncommand = "npx"\nargs = ["exa-mcp"]\n\n[mcp_servers.exa.env]\nEXA_API_KEY = "fixture-value"\n';
  const home = new UserHome(t, { [CODEX]: own });
  const refused = install(home, "codex");
  assert.equal(refused.status, 1);
  assert.match(
    refused.output,
    /✗ codex +\[mcp_servers\] exa in ~\/\.codex\/config\.toml do not run mcp-pool; rename or remove them first/,
  );
  assert.equal(home.read(CODEX), own);
  home.write({ [CODEX]: 'model = "gpt"\n' });
  assert.equal(install(home, "codex").status, 0);
  const mine = '\n[mcp_servers.mine]\ncommand = "other"\n';
  home.write({ [CODEX]: home.read(CODEX) + mine });
  assert.equal(uninstall(home, "codex").status, 0);
  assert.equal(home.read(CODEX), `model = "gpt"\n${mine}`);
});

test("Codex' settings for a server of mcp-pool stay when it is installed again", (t) => {
  const home = new UserHome(t, { [CODEX]: 'model = "gpt"\n' });
  install(home, "codex");
  const edited = home
    .read(CODEX)
    .replace('args = ["serve", "exa"]', 'args = ["serve", "exa"]\nenabled_tools = ["web_search_exa"] # mine')
    .replace(`"${launcherOf(home)}"`, `'${launcherOf(home)}'`)
    .concat(
      '\n[mcp_servers.exa.tools.web_search_exa]\napproval_mode = "approve"\n\n# used by the nightly job\n[profiles.fast]\nmodel = "gpt-mini"\n',
    );
  home.write({ [CODEX]: edited.replace("startup_timeout_sec = 30", "startup_timeout_sec = 5") });
  assert.equal(install(home, "codex").status, 0);
  assert.equal(home.read(CODEX), edited);
  assert.match(home.run(["doctor"]).output, /✓ codex/);
});

test("a config that Codex cannot read after the change is put back", (t) => {
  const home = new UserHome(t, { [CODEX]: 'model = "gpt"\n' });
  const calls = home.program("codex", { script: 'echo "error: invalid config"' });
  const { status, output } = install(home, "codex");
  assert.equal(status, 1);
  assert.match(output, /Codex could not read \[mcp_servers\.exa\] back; config\.toml restored/);
  assert.equal(home.read(CODEX), 'model = "gpt"\n');
  assert.deepEqual(calls(), ["mcp get exa --json"]);
});

test("failed Codex verification neither prints the server's environment nor rolls back another edit", (t) => {
  const home = new UserHome(t, { [CODEX]: 'model = "gpt"\n' });
  home.program("codex", {
    script: `echo '# saved by another process' >> "$HOME/.codex/config.toml"
echo '{"transport":{"command":"other","env":{"EXA_API_KEY":"synthetic-private-value"}}}'`,
  });
  const { status, output } = install(home, "codex");
  assert.equal(status, 1);
  assert.deepEqual(
    [output.includes("synthetic-private-value"), home.read(CODEX).includes("# saved by another process")],
    [false, true],
  );
});

test("a config.toml that is a link stays one", (t) => {
  const home = new UserHome(t, { "dotfiles/config.toml": 'model = "gpt"\n' });
  mkdirSync(home.file(".codex"));
  symlinkSync(home.file("dotfiles/config.toml"), home.file(CODEX));
  assert.equal(install(home, "codex").status, 0);
  assert.equal(lstatSync(home.file(CODEX)).isSymbolicLink(), true);
  assert.match(home.read("dotfiles/config.toml"), /mcp_servers\.exa/);
});

test("Claude Code gets the pools as servers of the user when it does not load the plugin folder", (t) => {
  const home = new UserHome(t, { ".claude/settings.json": {} });
  const calls = home.program("claude");
  const server = (name) => ({ type: "stdio", command: launcherOf(home), args: ["serve", name] });
  assert.match(install(home, "claude").output, /✓ claude +user-scope MCP servers: added exa, tavily/);
  assert.deepEqual(
    calls(),
    ["exa", "tavily"].map((name) => `mcp add-json --scope user ${name} ${JSON.stringify(server(name))}`),
  );
  // What the real one writes.
  home.write({ ".claude.json": { mcpServers: { exa: server("exa"), old: server("old"), mine: { command: "x" } } } });
  assert.match(install(home, "claude").output, /added tavily; removed old/);
  assert.match(uninstall(home, "claude").output, /removed exa, old/);
  assert.deepEqual(
    calls().slice(-2),
    ["exa", "old"].map((name) => `mcp remove --scope user ${name}`),
  );
  home.write({ ".claude.json": { mcpServers: { tavily: { command: "x" } } } });
  const before = calls().length;
  assert.match(install(home, "claude").output, /a different user-scope MCP server "tavily" exists/);
  assert.equal(calls().length, before, "nothing was changed");
});

test("Pi loses both registrations: one that is left would keep loading the pools", (t) => {
  const home = new UserHome(t, {});
  const calls = home.program("pi", { folder: ".pi/agent/bin" });
  // Pi writes a path relative to its settings, but reads one relative to the current folder.
  const packages = ["../../.agents/plugins/mcp-pool", `${NPM}-extra`, { source: `${NPM}@0.0.3` }];
  home.write({ ".pi/agent/settings.json": { packages } });
  assert.equal(uninstall(home, "pi").status, 0);
  assert.deepEqual(calls(), [`remove ${home.plugin}`, `remove ${NPM}@0.0.3`]);
});

test("Pi gets the installed copy, and is told about a registration that npm made", (t) => {
  const home = new UserHome(t, {});
  const calls = home.program("pi", { folder: ".pi/agent/bin" });
  assert.match(install(home, "pi").output, /✓ pi +pi install ~\/\.agents\/plugins\/mcp-pool/);
  assert.deepEqual(calls(), [`install ${home.plugin}`]);
  home.write({ ".pi/agent/settings.json": { packages: [NPM] } });
  assert.match(
    install(home, "pi").output,
    new RegExp(`! pi +also registered as ${NPM}: remove it with "pi remove ${NPM}"`),
  );
  rmSync(home.file(".pi/agent/bin/pi"));
  assert.match(uninstall(home, "pi").output, /✗ pi +pi command not found/);
});

test("Antigravity's list of plugin folders gets one more, and one that does not read is left to the user", (t) => {
  const home = new UserHome(t, { [AGY]: { entries: [{ path: "~/mine" }], other: 1 } });
  assert.equal(install(home, "agy").status, 0);
  assert.deepEqual(home.json(AGY), { entries: [{ path: "~/mine" }, { path: "~/.agents/plugins" }], other: 1 });
  assert.match(
    uninstall(home, "agy").output,
    /left ~\/\.agents\/plugins in plugins\.json; removing .* unloads the plugin/,
  );
  for (const text of ['{ "entries": [ { "path": "~/mine" } ], // mine\n }', '["~/mine"]', '{ "entries": "~/mine" }']) {
    home.write({ [AGY]: text });
    const { status, output } = install(home, "agy");
    assert.equal(status, 1, text);
    assert.match(output, /plugins\.json is not a JSON object with an entries list/);
    assert.equal(home.read(AGY), text);
  }
});
