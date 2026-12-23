import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SETUP_COMMANDS } from "../../src/cli/setup-commands.mjs";
import { ACCOUNT_COMMANDS } from "../../src/commands/account-commands.mjs";
import { checkImports } from "../support/architecture.mjs";
import { readJson } from "../support/files.mjs";
import { LAUNCHER, ROOT } from "../support/home.mjs";
import { npmPack } from "../support/packed.mjs";

const read = (name) => readFileSync(join(ROOT, name), "utf8");

test("the tarball contains the runtime, not the development files", () => {
  const files = npmPack().files.map(({ path }) => path);
  for (const needed of [
    "bin/mcp-pool",
    "src/index.mjs",
    "pi/mcp-pool.mjs",
    "vendor/pi-mcp.mjs",
    "vendor/THIRD_PARTY_NOTICES.md",
  ])
    assert.ok(files.includes(needed), needed);
  for (const needed of ["skills/mcp-pool/SKILL.md", "plugin.json", "mcp_config.json", ".claude-plugin/plugin.json"])
    assert.ok(files.includes(needed), needed);
  assert.deepEqual(
    files.filter((path) => /^(test|scripts|architecture\.json|tsconfig\.json)|\.tgz$/.test(path)),
    [],
  );
  execFileSync("sh", ["-n", LAUNCHER]);
});

test("the three manifests name one version, and the package's home", () => {
  const [npm, claude, agy] = ["package.json", ".claude-plugin/plugin.json", "plugin.json"].map((name) =>
    readJson(join(ROOT, name)),
  );
  assert.deepEqual([claude.version, agy.version], [npm.version, npm.version]);
  const url = "https://github.com/Orbit-Labs-AI/mcp-pool";
  for (const manifest of [npm, claude, agy]) assert.equal(manifest.homepage, url);
  assert.deepEqual(npm.repository, { type: "git", url: `git+${url}.git` });
  assert.equal(npm.bugs.url, `${url}/issues`);
  for (const manifest of [claude, agy]) assert.equal(manifest.repository, url);
  assert.equal(npm.keywords.includes("pi-package"), false);
  assert.deepEqual(npm.pi, { extensions: ["./pi/mcp-pool.mjs"], skills: ["./skills"] });
});

test("runtime imports respect architecture.json and contain no cycles", () => {
  checkImports();
});

test("both READMEs name every command there is, and promise no option that there is not", () => {
  const commands = [...ACCOUNT_COMMANDS, ...SETUP_COMMANDS];
  const optionsOf = (text) => text.match(/--[a-z][a-z-]*/g) ?? [];
  const known = new Set(commands.flatMap(({ usage }) => optionsOf(usage)));
  for (const name of ["README.md", "README.zh-CN.md"]) {
    const text = read(name);
    for (const command of commands)
      assert.match(text, new RegExp(`mcp-pool (?:[a-z-]+ \\\\?\\| )*${command.name}\\b`), `${name}: ${command.name}`);
    const table = text.split("\n").filter((line) => line.startsWith("| `mcp-pool"));
    assert.deepEqual(
      table.flatMap(optionsOf).filter((option) => !known.has(option)),
      [],
      name,
    );
  }
});
