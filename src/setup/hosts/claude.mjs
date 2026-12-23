import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { isRecord, readJson } from "../../base/files.mjs";
import { expandHome } from "../../base/paths.mjs";
import { servedPools } from "../manifests.mjs";
import { findProgram, runProgram } from "../programs.mjs";
import { step } from "../step.mjs";
import { AgentHost, driftOf } from "./host.mjs";

const VARIABLE = "CLAUDE_CODE_PLUGIN_DIRS";

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");

function loadsPlugin({ path }) {
  const settings = readJson(join(claudeHome(), "settings.json")) ?? {};
  const folders = [process.env[VARIABLE], settings.env?.[VARIABLE]]
    .filter(Boolean)
    .flatMap((value) => String(value).split(delimiter))
    .map((folder) => resolve(expandHome(folder.trim())));
  return folders.includes(path) || folders.includes(dirname(path));
}

function userServers({ launcher }) {
  const { mcpServers } = readJson(join(homedir(), ".claude.json")) ?? {};
  const servers = isRecord(mcpServers) ? mcpServers : {};
  return {
    all: Object.keys(servers),
    owned: Object.keys(servers).filter((name) => servers[name]?.command === launcher),
  };
}

/** Without the plugin folder in Claude Code's settings, the pools are servers of the user. */
export class ClaudeHost extends AgentHost {
  name = "claude";

  get isPresent() {
    return existsSync(claudeHome()) || findProgram("claude") !== undefined;
  }

  status(plugin, { poolNames }) {
    if (loadsPlugin(plugin))
      return driftOf(servedPools(plugin, "claude"), poolNames) ?? step("ok", `plugin mcp-pool@inline (${VARIABLE})`);
    const { owned } = userServers(plugin);
    return owned.length > 0
      ? step("ok", `user-scope MCP servers ${owned.join(", ")}`)
      : step("missing", "not registered");
  }

  install(plugin, { dryRun = false, pools }) {
    if (loadsPlugin(plugin)) return step("ok", `loaded as plugin mcp-pool@inline (${VARIABLE})`);
    const names = pools().map(({ name }) => name);
    if (dryRun) return step("planned", `claude mcp add-json --scope user ${names.join(", ")}`);
    const claude = findProgram("claude");
    if (!claude) return step("error", "claude command not found");
    const { all, owned } = userServers(plugin);
    const foreign = names.find((name) => all.includes(name) && !owned.includes(name));
    if (foreign) return step("error", `a different user-scope MCP server "${foreign}" exists`);
    const stale = owned.filter((name) => !names.includes(name));
    const missing = names.filter((name) => !owned.includes(name));
    const server = (name) => JSON.stringify({ type: "stdio", command: plugin.launcher, args: ["serve", name] });
    const changes = [
      ...stale.map((name) => ["remove", "--scope", "user", name]),
      ...missing.map((name) => ["add-json", "--scope", "user", name, server(name)]),
    ];
    for (const change of changes) {
      const { ok, output } = runProgram(claude, ["mcp", ...change]);
      if (!ok) return step("error", output);
    }
    if (changes.length === 0) return step("ok", "already registered");
    const done = [
      missing.length > 0 && `added ${missing.join(", ")}`,
      stale.length > 0 && `removed ${stale.join(", ")}`,
    ];
    return step("changed", `user-scope MCP servers: ${done.filter(Boolean).join("; ")}`);
  }

  uninstall(plugin, { dryRun = false }) {
    const { owned } = userServers(plugin);
    if (owned.length === 0) {
      const isLoaded = loadsPlugin(plugin);
      return step(
        "skipped",
        isLoaded ? `loaded through ${VARIABLE}; removing the plugin directory unloads it` : "not registered",
      );
    }
    if (dryRun) return step("planned", `claude mcp remove --scope user ${owned.join(", ")}`);
    const claude = findProgram("claude");
    const isLeft = (name) => !claude || !runProgram(claude, ["mcp", "remove", "--scope", "user", name]).ok;
    const left = owned.filter(isLeft);
    return left.length > 0
      ? step("error", `could not remove ${left.join(", ")}`)
      : step("changed", `removed ${owned.join(", ")}`);
  }
}
