import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { FORMER_INSTALL, UserHome } from "../support/cli.mjs";
import { LAUNCHER } from "../support/home.mjs";

const PLUGIN = ".agents/plugins/mcp-pool";
const COMMAND = ".local/bin/mcp-pool";
const CONFIG = ".config/mcp-pool/config.json";
/** Every host but Pi, whose own program would have to be there. */
const HOSTS = "codex,claude,agy";
/** Claude Code loads the plugins of this folder. */
const FILES = {
  ".codex/config.toml": 'model = "gpt"\n\n[mcp_servers.other]\ncommand = "other"\n',
  ".claude/settings.json": { env: { CLAUDE_CODE_PLUGIN_DIRS: "~/.agents/plugins" } },
  ".gemini/config/plugins.json": { entries: [] },
};

function succeed({ status, output }) {
  assert.equal(status, 0, output);
  return output;
}
const poolsOf = (...names) => ({
  version: 1,
  pools: Object.fromEntries(names.map((name) => [name, { url: `https://${name}.example/mcp`, accounts: [] }])),
});

test("install puts the plugin and its command in place, takes over the former data and registers every host", (t) => {
  const home = new UserHome(t, { ...FILES, ...FORMER_INSTALL });
  const output = succeed(home.run(["install", "--hosts", HOSTS]));
  assert.match(output, /config: imported[\s\S]*sign-ins: imported 1 of 1[\s\S]*claude +loaded as plugin/);
  const launcher = join(home.plugin, "bin", "mcp-pool");
  assert.equal(home.json(`${PLUGIN}/package.json`).name, "@orbit-labs-ai/mcp-pool");
  assert.equal(readlinkSync(home.file(COMMAND)), launcher);
  assert.equal(readlinkSync(home.file(".codex/skills/mcp-pool")), join(home.plugin, "skills"));
  assert.ok(
    home.read(".codex/config.toml").includes(`[mcp_servers.exa]\ncommand = "${launcher}"\nargs = ["serve", "exa"]`),
  );
  assert.deepEqual(home.json(".gemini/config/plugins.json").entries, [{ path: "~/.agents/plugins" }]);
  assert.match(succeed(home.run(["install", "--hosts", HOSTS])), /up to date/, "a second time nothing is left to do");
  assert.match(succeed(home.run(["doctor"])), /plugin home: ~\/\.agents\/plugins\/mcp-pool \(release \d+\.\d+\.\d+\)/);
});

test("--dry-run says what would be done, and does nothing", (t) => {
  const home = new UserHome(t, FILES);
  const output = succeed(home.run(["install", "--hosts", HOSTS, "--dry-run"]));
  assert.match(
    output,
    /copy \d+\.\d+\.\d+ to ~\/\.agents[\s\S]*write \[mcp_servers\] exa, tavily to ~\/\.codex\/config\.toml/,
  );
  assert.deepEqual([home.has(PLUGIN), home.has(COMMAND)], [false, false]);
  assert.equal(home.read(".codex/config.toml"), FILES[".codex/config.toml"]);
  succeed(home.run(["install", "--hosts", HOSTS]));
  const codex = home.read(".codex/config.toml");
  succeed(home.run(["uninstall", "--hosts", HOSTS, "--remove-files", "--dry-run"]));
  assert.deepEqual([home.has(PLUGIN), home.read(".codex/config.toml")], [true, codex]);
});

test("uninstall takes back what install did, and leaves the rest and the data", (t) => {
  const home = new UserHome(t, { ...FILES, [CONFIG]: poolsOf("exa") });
  succeed(home.run(["install", "--hosts", HOSTS]));
  // The installed command deletes the very copy it runs from.
  const output = succeed(home.run(["uninstall", "--hosts", HOSTS, "--remove-files"], { command: home.file(COMMAND) }));
  assert.match(output, /Pools, sign-ins and statistics stay in ~\/\.config\/mcp-pool/);
  assert.equal(home.read(".codex/config.toml"), FILES[".codex/config.toml"]);
  for (const path of [COMMAND, ".codex/skills/mcp-pool"]) assert.throws(() => lstatSync(home.file(path)), path);
  assert.deepEqual([home.has(PLUGIN), home.json(CONFIG)], [false, poolsOf("exa")]);
});

test("one config.json decides what every host serves, and doctor says who is behind", (t) => {
  const home = new UserHome(t, { ...FILES, [CONFIG]: poolsOf("exa") });
  succeed(home.run(["install", "--hosts", HOSTS]));
  home.write({ [CONFIG]: poolsOf("exa", "brave") });
  const behind = home.run(["doctor"]);
  assert.equal(behind.status, 1);
  for (const host of [
    "claude: serves exa but config\\.json defines exa, brave",
    "agy: serves exa but",
    "codex: outdated \\[mcp_servers\\] exa",
  ])
    assert.match(behind.output, new RegExp(host));
  assert.match(
    succeed(home.run(["install", "--hosts", HOSTS])),
    /servers +Claude Code and Antigravity now serve exa, brave/,
  );
  const report = JSON.parse(succeed(home.run(["doctor", "--json"])));
  assert.deepEqual(report.problems, []);
  const { pluginHome, configDigest, pools, hosts } = report.parity;
  const digest = createHash("sha256").update(home.read(CONFIG)).digest("hex").slice(0, 16);
  assert.deepEqual(
    [pluginHome.kind, configDigest, pools.map(({ name }) => name)],
    ["release", digest, ["exa", "brave"]],
  );
  assert.deepEqual(hosts, { pi: "skipped", codex: "ok", claude: "ok", agy: "ok" });
  home.write({ [CONFIG]: poolsOf("brave") });
  succeed(home.run(["install", "--hosts", HOSTS]));
  assert.doesNotMatch(home.read(".codex/config.toml"), /mcp_servers\.exa/);
  assert.match(home.read(".codex/config.toml"), /\[mcp_servers\.other\]/);
});

test("Codex and Antigravity are told how long research may take, whatever the pool gives its quick tools", (t) => {
  const pools = { tavily: { url: "https://mcp.tavily.com/mcp/", timeoutSeconds: 120, accounts: [] } };
  const home = new UserHome(t, { ...FILES, [CONFIG]: { version: 1, pools } });
  succeed(home.run(["install", "--hosts", "codex,agy"]));
  assert.match(home.read(".codex/config.toml"), /\[mcp_servers\.tavily\][\s\S]*tool_timeout_sec = 1020\n/);
  assert.equal(home.json(`${PLUGIN}/mcp_config.json`).mcpServers.tavily.timeoutSeconds, 1020);
});

test("a git checkout is reported as unreleased code, and never replaced or deleted", (t) => {
  const home = new UserHome(t, FILES);
  succeed(home.run(["install", "--hosts", "codex"]));
  mkdirSync(join(home.plugin, ".git"));
  const doctor = home.run(["doctor", "--json"]);
  assert.equal(doctor.status, 1);
  const [problem] = JSON.parse(doctor.output).problems;
  assert.match(problem, /is a git checkout: .*Move the checkout aside first, then run npx .* install$/);
  assert.doesNotMatch(problem, /--force/);
  assert.match(home.run(["install", "--hosts", "codex"]).output, /refusing to replace it/);
  home.run(["uninstall", "--remove-files"]);
  assert.equal(home.has(PLUGIN), true);
  const source = "workspace/plugins/mcp-pool";
  home.write({
    [`${source}/package.json`]: { name: "@orbit-labs-ai/mcp-pool", version: "0.0.3" },
    [`${source}/test/x`]: "",
  });
  mkdirSync(home.file("workspace/.git"));
  home.run(["uninstall", "--hosts", "codex", "--plugin-home", home.file(source), "--remove-files"]);
  assert.equal(home.has(source), true);
});

test("a git repository above the plugin folder does not make the copy a checkout", (t) => {
  const home = new UserHome(t, FILES);
  mkdirSync(home.file(".agents/.git"), { recursive: true });
  succeed(home.run(["install", "--hosts", "codex"]));
  assert.doesNotMatch(home.run(["doctor"]).output, /git checkout/);
  succeed(home.run(["uninstall", "--remove-files"]));
  assert.equal(home.has(PLUGIN), false);
});

test("install replaces no folder and no command that is somebody else's", (t) => {
  const home = new UserHome(t, { ...FILES, "notes/todo.md": "keep me\n", [COMMAND]: "#!/bin/sh\n" });
  const foreign = home.run(["install", "--hosts", "codex", "--plugin-home", home.file("notes")]);
  assert.equal(foreign.status, 1);
  assert.match(foreign.output, /is not an mcp-pool copy; refusing to replace it/);
  assert.equal(home.read("notes/todo.md"), "keep me\n");
  symlinkSync(home.file("notes"), home.file("linked"));
  assert.match(home.run(["install", "--plugin-home", home.file("linked")]).output, /is a symbolic link; refusing/);
  assert.match(
    succeed(home.run(["install", "--hosts", "codex"])),
    /- command +kept ~\/\.local\/bin\/mcp-pool \(not a symlink\)/,
  );
  assert.equal(home.read(COMMAND), "#!/bin/sh\n");
});

test("failed Pi registration leaves its working legacy servers in place", (t) => {
  const home = new UserHome(t, FORMER_INSTALL);
  const legacy = ".pi/agent/mcp.json";
  home.program("pi", { script: "exit 1" });
  assert.equal(home.run(["install", "--hosts", "pi"]).status, 1);
  assert.deepEqual(home.json(legacy), FORMER_INSTALL[legacy]);
  home.program("pi");
  succeed(home.run(["install", "--hosts", "pi"]));
  assert.deepEqual(Object.keys(home.json(legacy).mcpServers), ["other"]);
});

for (const [host, file] of [
  ["pi", ".pi/agent/settings.json"],
  ["claude", ".claude.json"],
]) {
  test(`uninstall keeps the command and plugin when ${host} registrations cannot be read`, (t) => {
    const home = new UserHome(t);
    succeed(home.run(["install", "--hosts", "codex"]));
    home.write({ [file]: "{ not json" });
    const { status } = home.run(["uninstall", "--hosts", `codex,${host}`, "--remove-files"]);
    assert.deepEqual([status, home.has(COMMAND), home.has(PLUGIN)], [1, true, true]);
    assert.equal(home.read(file), "{ not json");
  });
}

test("an unknown host stops install before anything changes", (t) => {
  const home = new UserHome(t, FILES);
  const refused = home.run(["install", "--hosts", "codex,nonesuch"]);
  assert.equal(refused.status, 1);
  assert.match(refused.output, /Unknown host\(s\): nonesuch\. Known hosts: pi, codex, claude, agy/);
  assert.equal(home.has(PLUGIN), false);
});

test("uninstalling one host keeps the files that another one still loads", (t) => {
  const home = new UserHome(t, FILES);
  succeed(home.run(["install", "--hosts", "codex"]));
  const { output } = home.run(["uninstall", "--hosts", "codex", "--remove-files"]);
  assert.match(output, /The mcp-pool command and the plugin files stay: claude still uses them/);
  assert.deepEqual([home.has(PLUGIN), home.has(COMMAND)], [true, true]);
});

test("a switch given false stays off, and one with another value is refused", (t) => {
  const home = new UserHome(t, { ".codex/config.toml": "" });
  succeed(home.run(["install", "--hosts", "codex"]));
  succeed(home.run(["uninstall", "--hosts", "codex", "--remove-files=false"]));
  const odd = home.run(["uninstall", "--hosts", "codex", "--remove-files=maybe"]);
  assert.deepEqual([odd.status, /--remove-files is a switch/.test(odd.output), home.has(PLUGIN)], [1, true, true]);
});

test("the launcher takes the newest Node.js of nvm by its number, not by its name", (t) => {
  const versions = ["v8.17.0", "v22.9.0", "v22.19.0", "v20.11.1", "v22.08.0", "v22"];
  const home = new UserHome(t, {});
  for (const version of versions) home.program("node", { folder: `.nvm/versions/node/${version}/bin` });
  // This step alone: the places it looks at before exist on most machines.
  const text = readFileSync(LAUNCHER, "utf8");
  const decimal = text.slice(text.indexOf("decimal() {"), text.indexOf("\n}\n", text.indexOf("decimal() {")) + 3);
  const step = text.slice(text.indexOf("  # The newest nvm version"), text.lastIndexOf("  return 1\n}") + 11);
  const env = { HOME: home.path, PATH: "/usr/bin:/bin" };
  const { stdout, stderr } = spawnSync("sh", ["-c", `set -eu\n${decimal}f() {\n${step}}\nf`], {
    encoding: "utf8",
    env,
  });
  assert.equal(stdout.trim(), home.file(".nvm/versions/node/v22.19.0/bin/node"), stderr);
});
