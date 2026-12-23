import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { servedPools, writeManifests } from "../../src/setup/manifests.mjs";
import { PluginHome } from "../../src/setup/plugin-home.mjs";
import { PoolConfig } from "../../src/store/config.mjs";
import { readJson, tempDir, writeFiles } from "../support/files.mjs";
import { ROOT } from "../support/home.mjs";

const FILES = [".claude-plugin/plugin.json", "mcp_config.json"];
const pools = (...names) => names.map((name) => ({ name, timeoutSeconds: 1020 }));
const servedIn = (plugin) => ["claude", "agy"].map((host) => servedPools(plugin, host));

/** A folder with the manifests as they are shipped. */
function copy(t) {
  const folder = tempDir(t);
  writeFiles(folder, Object.fromEntries(FILES.map((name) => [name, readFileSync(join(ROOT, name), "utf8")])));
  return new PluginHome(folder);
}

test("the shipped manifests serve the pools there are without a config.json, with the times they need", (t) => {
  const shipped = copy(t);
  assert.equal(writeManifests(shipped, new PoolConfig(tempDir(t)).servers).state, "ok");
  assert.deepEqual(servedIn(shipped), [
    ["exa", "tavily"],
    ["exa", "tavily"],
  ]);
});

test("an installed copy serves every pool of config.json and no other", (t) => {
  const plugin = copy(t);
  assert.equal(writeManifests(plugin, pools("exa", "brave"), { dryRun: true }).state, "planned");
  assert.deepEqual(servedIn(plugin), [
    ["exa", "tavily"],
    ["exa", "tavily"],
  ]);
  assert.equal(writeManifests(plugin, pools("exa", "brave")).state, "changed");
  assert.deepEqual(servedIn(plugin), [
    ["exa", "brave"],
    ["exa", "brave"],
  ]);
  assert.equal(readJson(join(plugin.path, FILES[0])).name, "mcp-pool", "what else it says stays");
  assert.equal(writeManifests(plugin, pools("exa", "brave")).state, "ok");
});

test("the manifests of a git checkout are never rewritten", (t) => {
  const plugin = copy(t);
  mkdirSync(join(plugin.path, ".git"));
  assert.equal(writeManifests(plugin, pools("brave")).state, "warning");
  assert.deepEqual(servedIn(plugin), [
    ["exa", "tavily"],
    ["exa", "tavily"],
  ]);
});
