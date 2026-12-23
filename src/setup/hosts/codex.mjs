import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readLink, writeFileAtomic } from "../../base/files.mjs";
import { displayPath } from "../../base/paths.mjs";
import { findProgram, runProgram } from "../programs.mjs";
import { step } from "../step.mjs";
import { hasTomlTable, removeTomlTable, setTomlKeys, tomlTablesWithCommand } from "../toml.mjs";
import { AgentHost } from "./host.mjs";

const TABLES = "mcp_servers";

const codexHome = () => process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
const configPath = () => join(codexHome(), "config.toml");
const readConfig = () => (existsSync(configPath()) ? readFileSync(configPath(), "utf8") : "");
const skillsLink = () => join(codexHome(), "skills", "mcp-pool");
const list = (names) => `[${TABLES}] ${names.join(", ")}`;

function verify(previous, installed, names, launcher) {
  const codex = findProgram("codex");
  if (!codex) return undefined;
  for (const name of names) {
    const { output } = runProgram(codex, ["mcp", "get", name, "--json"]);
    let command;
    try {
      command = JSON.parse(output).transport?.command;
    } catch {
      // Then it is not the launcher either.
    }
    if (command === launcher) continue;
    // The output can include the entire environment of a different server.
    const failure = `Codex could not read [${TABLES}.${name}] back`;
    if (readConfig() !== installed) return `${failure}; config.toml changed meanwhile and was left alone`;
    writeFileAtomic(configPath(), previous);
    return `${failure}; config.toml restored`;
  }
  return undefined;
}

/** Codex reads the skills of its user from its own folder. */
function linkSkills({ skills }, dryRun) {
  const link = skillsLink();
  const { exists, target } = readLink(link);
  if (target === skills) return { isNew: false, detail: "skills linked" };
  if (exists) return { isNew: false, detail: `kept ${displayPath(link)}` };
  if (!dryRun) {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(skills, link);
  }
  return { isNew: true, detail: `${dryRun ? "link" : "linked"} ${displayPath(link)}` };
}

export class CodexHost extends AgentHost {
  name = "codex";

  get isPresent() {
    return existsSync(codexHome()) || findProgram("codex") !== undefined;
  }

  status(plugin, { pools }) {
    const text = readConfig();
    const names = pools().map(({ name }) => name);
    const owned = tomlTablesWithCommand(text, TABLES, plugin.launcher);
    const stale = owned.filter((name) => !names.includes(name));
    if (stale.length > 0) return step("warning", `${list(stale)} are not pools in config.json; run mcp-pool install`);
    if (names.every((name) => owned.includes(name))) {
      const skills = readLink(skillsLink()).target === plugin.skills ? "; skills linked" : "";
      return step("ok", `${list(names)} in ${displayPath(configPath())}${skills}`);
    }
    const present = names.filter((name) => hasTomlTable(text, [TABLES, name]));
    return present.length > 0 ? step("warning", `outdated ${list(present)}`) : step("missing", "not registered");
  }

  install(plugin, { dryRun = false, pools }) {
    const servers = this.#writeServers(plugin, pools(), dryRun);
    if (servers.state === "error") return servers;
    const skills = linkSkills(plugin, dryRun);
    const state = skills.isNew && servers.state === "ok" ? (dryRun ? "planned" : "changed") : servers.state;
    return step(state, `${servers.detail}; ${skills.detail}`);
  }

  #writeServers({ launcher }, pools, dryRun) {
    const previous = readConfig();
    const shown = displayPath(configPath());
    const names = pools.map(({ name }) => name);
    const owned = tomlTablesWithCommand(previous, TABLES, launcher);
    // A table of that name that does not start mcp-pool is the user's own, often with an API key in it.
    const foreign = names.filter((name) => hasTomlTable(previous, [TABLES, name]) && !owned.includes(name));
    if (foreign.length > 0)
      return step("error", `${list(foreign)} in ${shown} do not run mcp-pool; rename or remove them first`);
    let next = previous;
    for (const stale of owned.filter((name) => !names.includes(name))) next = removeTomlTable(next, [TABLES, stale]);
    // Only these keys: Codex and its user keep settings of their own in the table.
    for (const { name, timeoutSeconds } of pools)
      next = setTomlKeys(next, [TABLES, name], {
        command: launcher,
        args: ["serve", name],
        startup_timeout_sec: 30,
        tool_timeout_sec: timeoutSeconds,
      });
    if (next === previous) return step("ok", `${list(names)} up to date`);
    if (dryRun) return step("planned", `write ${list(names)} to ${shown}`);
    writeFileAtomic(configPath(), next);
    const problem = verify(previous, next, names, launcher);
    return problem ? step("error", problem) : step("changed", `${list(names)} in ${shown}`);
  }

  /** Also tables of pools that left config.json, and none that runs something else. */
  uninstall({ launcher, skills }, { dryRun = false }) {
    const previous = readConfig();
    const owned = tomlTablesWithCommand(previous, TABLES, launcher);
    const isLinked = readLink(skillsLink()).target === skills;
    if (owned.length === 0 && !isLinked) return step("skipped", "not registered");
    if (!dryRun) {
      if (owned.length > 0)
        writeFileAtomic(
          configPath(),
          owned.reduce((text, name) => removeTomlTable(text, [TABLES, name]), previous),
        );
      if (isLinked) rmSync(skillsLink(), { force: true });
    }
    const done = [
      owned.length > 0 && `${dryRun ? "remove" : "removed"} mcp-pool servers from ${displayPath(configPath())}`,
      isLinked && `${dryRun ? "remove" : "removed"} ${displayPath(skillsLink())}`,
    ];
    return step(dryRun ? "planned" : "changed", done.filter(Boolean).join("; "));
  }
}
