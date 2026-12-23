import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readJson, writeJson } from "../../base/files.mjs";
import { displayPath, expandHome } from "../../base/paths.mjs";
import { servedPools } from "../manifests.mjs";
import { findProgram } from "../programs.mjs";
import { step } from "../step.mjs";
import { AgentHost, driftOf } from "./host.mjs";

const pluginsFile = () => join(homedir(), ".gemini", "config", "plugins.json");

function readPlugins() {
  try {
    const plugins = readJson(pluginsFile()) ?? {};
    return Array.isArray(plugins.entries ?? []) ? plugins : undefined;
  } catch {
    return undefined;
  }
}

/** It looks for plugins inside the folders it lists, so the copy's parent folder is the entry. */
function entryFor({ path }) {
  const entries = readPlugins()?.entries ?? [];
  return entries.find((entry) => typeof entry?.path === "string" && resolve(expandHome(entry.path)) === dirname(path));
}

export class AntigravityHost extends AgentHost {
  name = "agy";

  get isPresent() {
    return existsSync(join(homedir(), ".gemini")) || findProgram("agy") !== undefined;
  }

  status(plugin, { poolNames }) {
    const entry = entryFor(plugin);
    if (!entry) return step("missing", "not registered");
    const listed = `plugin from ${entry.path} (${displayPath(pluginsFile())}); servers mcp-pool_<pool>`;
    return driftOf(servedPools(plugin, "agy"), poolNames) ?? step("ok", listed);
  }

  install(plugin, { dryRun = false }) {
    const entry = entryFor(plugin);
    if (entry) return step("ok", `plugins.json already lists ${entry.path}`);
    const path = displayPath(dirname(plugin.path));
    const file = displayPath(pluginsFile());
    if (dryRun) return step("planned", `add ${path} to ${file}`);
    // The file may list other plugins: one that does not read is the user's to repair, never replaced.
    const plugins = readPlugins();
    if (!plugins) return step("error", `${file} is not a JSON object with an entries list; fix it, then install again`);
    writeJson(pluginsFile(), { ...plugins, entries: [...(plugins.entries ?? []), { path }] }, 0o644);
    return step("changed", `added ${path} to ${file}`);
  }

  uninstall(plugin) {
    const entry = entryFor(plugin);
    if (!entry) return step("skipped", "not registered");
    // The folder may hold other plugins.
    return step("skipped", `left ${entry.path} in plugins.json; removing ${plugin.shown} unloads the plugin`);
  }
}
