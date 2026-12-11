// Registration of the plugin with each agent host: pi, Codex, Claude Code and Antigravity (agy).
// Each host exposes status(), install() and uninstall(), returning { host, state, detail }.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { getPoolSpec, listPoolNames } from "./config.mjs";
import {
  errorMessage,
  isPlainObject,
  readJsonFileLenient,
  readSymlink,
  writeFileAtomic,
  writeJsonAtomic,
} from "./fsutil.mjs";
import { getPiAgentDir, removeLegacyMcpJsonServers } from "./migrate.mjs";
import { displayPath } from "./paths.mjs";
import { hasTomlTable, removeTomlTable, upsertTomlTable } from "./toml.mjs";

const PACKAGE_NAME = "@orbit-labs-ai/mcp-pool";

function result(host, state, detail) {
  return { host, state, detail };
}

function expandHome(path) {
  if (path === "~") {
    return homedir();
  }
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function homeRelative(path) {
  const home = homedir();
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
}

/** Finds an executable on PATH (and in common install locations). */
export function findExecutable(name, extraDirs = []) {
  const dirs = [...(process.env.PATH ?? "").split(delimiter), ...extraDirs].filter(Boolean);
  return dirs.map((dir) => join(expandHome(dir), name)).find((candidate) => existsSync(candidate));
}

function run(command, args, { input } = {}) {
  const res = spawnSync(command, args, { encoding: "utf8", input, timeout: 120_000 });
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
  if (res.error) {
    return { ok: false, output: errorMessage(res.error) };
  }
  return { ok: res.status === 0, output };
}

function poolServers(home) {
  return listPoolNames(home).map((name) => {
    const spec = getPoolSpec(name, home);
    return { name, timeoutSeconds: spec.timeoutSeconds };
  });
}

// ---------------------------------------------------------------- pi

function piSettingsPath() {
  return join(getPiAgentDir(), "settings.json");
}

function piPackageSources() {
  const settings = readJsonFileLenient(piSettingsPath());
  const packages = Array.isArray(settings.packages) ? settings.packages : [];
  return packages
    .map((entry) => (typeof entry === "string" ? entry : entry?.source))
    .filter((source) => typeof source === "string");
}

function isLocalSource(source) {
  return !/^(npm|git|https?|ssh):/.test(source);
}

function piRegistration(pluginHome) {
  const settingsDir = dirname(piSettingsPath());
  const sources = piPackageSources();
  const local = sources.find(
    (source) => isLocalSource(source) && resolve(settingsDir, expandHome(source)) === resolve(pluginHome)
  );
  const npm = sources.find((source) => source.startsWith(`npm:${PACKAGE_NAME}`));
  return { local, npm };
}

function piCommand() {
  return findExecutable("pi", [join(getPiAgentDir(), "bin")]);
}

const piHost = {
  name: "pi",
  detect: () => existsSync(getPiAgentDir()) || Boolean(piCommand()),
  status(pluginHome) {
    const { local, npm } = piRegistration(pluginHome);
    if (local) {
      return result("pi", "ok", `package ${local} (extension: /mcp-pool command and one MCP server per pool)`);
    }
    if (npm) {
      return result(
        "pi",
        "warning",
        `registered as ${npm}; run mcp-pool install to load ${displayPath(pluginHome)} instead`
      );
    }
    return result("pi", "missing", "not registered");
  },
  install(pluginHome, { dryRun }) {
    const removed = dryRun ? [] : removeLegacyMcpJsonServers();
    const note = removed.length > 0 ? `; removed legacy mcp.json servers ${removed.join(", ")}` : "";
    const { local, npm } = piRegistration(pluginHome);
    if (npm) {
      return result("pi", "warning", `also registered as ${npm}: remove it with "pi remove ${npm}"${note}`);
    }
    if (local) {
      return result("pi", "ok", `already registered${note}`);
    }
    if (dryRun) {
      return result("pi", "planned", `pi install ${pluginHome}`);
    }
    const pi = piCommand();
    if (!pi) {
      return result("pi", "error", "pi command not found");
    }
    const res = run(pi, ["install", pluginHome]);
    return res.ok
      ? result("pi", "changed", `pi install ${displayPath(pluginHome)}${note}`)
      : result("pi", "error", res.output);
  },
  uninstall(pluginHome, { dryRun }) {
    const { local } = piRegistration(pluginHome);
    if (!local) {
      return result("pi", "skipped", "not registered");
    }
    if (dryRun) {
      return result("pi", "planned", `pi remove ${local}`);
    }
    const pi = piCommand();
    const res = pi ? run(pi, ["remove", local]) : { ok: false, output: "pi command not found" };
    return res.ok ? result("pi", "changed", `pi remove ${local}`) : result("pi", "error", res.output);
  },
};

// ---------------------------------------------------------------- Codex

function codexHome() {
  return process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

function codexConfigPath() {
  return join(codexHome(), "config.toml");
}

function readText(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

function codexServerEntries(launcher, server) {
  return {
    command: launcher,
    args: ["serve", server.name],
    startup_timeout_sec: 30,
    tool_timeout_sec: Math.ceil(server.timeoutSeconds),
  };
}

/** Asks Codex to read the edited config back; restores the previous text when it cannot. */
function verifyCodexConfig(path, previous, names, launcher) {
  const codex = findExecutable("codex");
  if (!codex) {
    return undefined;
  }
  for (const name of names) {
    const res = run(codex, ["mcp", "get", name, "--json"]);
    let command;
    try {
      command = JSON.parse(res.output).transport?.command;
    } catch {
      command = undefined;
    }
    if (command !== launcher) {
      writeFileAtomic(path, previous, 0o600);
      return `Codex could not read [mcp_servers.${name}] back (${res.output.split("\n")[0] || "unknown error"}); config.toml restored`;
    }
  }
  return undefined;
}

function codexSkillsLink() {
  return join(codexHome(), "skills", "mcp-pool");
}

/** Codex reads user skills from ~/.codex/skills, so the plugin's skills directory is linked there. */
function linkCodexSkills(pluginHome, dryRun) {
  const link = codexSkillsLink();
  const target = join(pluginHome, "skills");
  const current = readSymlink(link);
  if (current.target === target) {
    return { changed: false, detail: "skills linked" };
  }
  if (current.exists) {
    return { changed: false, detail: `kept ${displayPath(link)}` };
  }
  if (!dryRun) {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link);
  }
  return { changed: true, detail: `${dryRun ? "link" : "linked"} ${displayPath(link)}` };
}

function unlinkCodexSkills(pluginHome, dryRun) {
  const link = codexSkillsLink();
  if (readSymlink(link).target !== join(pluginHome, "skills")) {
    return "";
  }
  if (!dryRun) {
    rmSync(link, { force: true });
  }
  return `; ${dryRun ? "remove" : "removed"} ${displayPath(link)}`;
}

function combineCodexResult(config, skills, dryRun) {
  if (config.state === "error" || !skills.changed) {
    return result("codex", config.state, `${config.detail}; ${skills.detail}`);
  }
  const state = dryRun ? "planned" : "changed";
  return result("codex", config.state === "ok" ? state : config.state, `${config.detail}; ${skills.detail}`);
}

const codexHost = {
  name: "codex",
  detect: () => existsSync(codexHome()) || Boolean(findExecutable("codex")),
  status(pluginHome, { home }) {
    const text = readText(codexConfigPath());
    const names = poolServers(home).map((s) => s.name);
    const present = names.filter((name) => hasTomlTable(text, ["mcp_servers", name]));
    const launcher = join(pluginHome, "bin", "mcp-pool");
    const skills = readSymlink(codexSkillsLink()).target === join(pluginHome, "skills") ? "; skills linked" : "";
    if (present.length === names.length && text.includes(JSON.stringify(launcher))) {
      return result("codex", "ok", `[mcp_servers] ${names.join(", ")} in ${displayPath(codexConfigPath())}${skills}`);
    }
    return present.length > 0
      ? result("codex", "warning", `outdated [mcp_servers] ${present.join(", ")}`)
      : result("codex", "missing", "not registered");
  },
  install(pluginHome, options) {
    const config = this.installServers(pluginHome, options);
    if (config.state === "error") {
      return config;
    }
    return combineCodexResult(config, linkCodexSkills(pluginHome, options.dryRun), options.dryRun);
  },
  installServers(pluginHome, { dryRun, home }) {
    const path = codexConfigPath();
    const launcher = join(pluginHome, "bin", "mcp-pool");
    const servers = poolServers(home);
    const previous = readText(path);
    let next = previous;
    for (const server of servers) {
      next = upsertTomlTable(next, ["mcp_servers", server.name], codexServerEntries(launcher, server));
    }
    const names = servers.map((s) => s.name).join(", ");
    if (next === previous) {
      return result("codex", "ok", `[mcp_servers] ${names} up to date`);
    }
    if (dryRun) {
      return result("codex", "planned", `write [mcp_servers] ${names} to ${displayPath(path)}`);
    }
    writeFileAtomic(path, next, 0o600);
    const problem = verifyCodexConfig(
      path,
      previous,
      servers.map((s) => s.name),
      launcher
    );
    return problem
      ? result("codex", "error", problem)
      : result("codex", "changed", `[mcp_servers] ${names} in ${displayPath(path)}`);
  },
  uninstall(pluginHome, { dryRun, home }) {
    const path = codexConfigPath();
    const previous = readText(path);
    const launcher = JSON.stringify(join(pluginHome, "bin", "mcp-pool"));
    let next = previous;
    for (const { name } of poolServers(home)) {
      if (hasTomlTable(next, ["mcp_servers", name]) && next.includes(launcher)) {
        next = removeTomlTable(next, ["mcp_servers", name]);
      }
    }
    const skills = unlinkCodexSkills(pluginHome, dryRun);
    if (next === previous) {
      return result("codex", skills ? "changed" : "skipped", skills ? skills.slice(2) : "not registered");
    }
    if (dryRun) {
      return result("codex", "planned", `remove mcp-pool servers from ${displayPath(path)}${skills}`);
    }
    writeFileAtomic(path, next, 0o600);
    return result("codex", "changed", `removed mcp-pool servers from ${displayPath(path)}${skills}`);
  },
};

// ---------------------------------------------------------------- Claude Code

function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

/** Plugin directories that Claude Code loads at every start (CLAUDE_CODE_PLUGIN_DIRS). */
function claudePluginDirs() {
  const settings = readJsonFileLenient(join(claudeHome(), "settings.json"));
  const values = [process.env.CLAUDE_CODE_PLUGIN_DIRS, settings.env?.CLAUDE_CODE_PLUGIN_DIRS].filter(Boolean);
  return values.flatMap((value) => String(value).split(delimiter)).map((dir) => resolve(expandHome(dir.trim())));
}

function claudeLoadsPlugin(pluginHome) {
  const dirs = claudePluginDirs();
  return dirs.includes(resolve(pluginHome)) || dirs.includes(resolve(dirname(pluginHome)));
}

function claudeUserServers() {
  const servers = readJsonFileLenient(join(homedir(), ".claude.json")).mcpServers;
  return isPlainObject(servers) ? servers : {};
}

function claudeServerOwned(server, launcher) {
  return server?.command === launcher;
}

function addClaudeServers(claude, servers, launcher) {
  const existing = claudeUserServers();
  const added = [];
  for (const { name } of servers) {
    if (existing[name] && !claudeServerOwned(existing[name], launcher)) {
      return { error: `a different user-scope MCP server "${name}" exists` };
    }
    if (existing[name]) {
      continue;
    }
    const config = JSON.stringify({ type: "stdio", command: launcher, args: ["serve", name] });
    const res = run(claude, ["mcp", "add-json", "--scope", "user", name, config]);
    if (!res.ok) {
      return { error: res.output };
    }
    added.push(name);
  }
  return { added };
}

const claudeHost = {
  name: "claude",
  detect: () => existsSync(claudeHome()) || Boolean(findExecutable("claude")),
  status(pluginHome) {
    if (claudeLoadsPlugin(pluginHome)) {
      return result("claude", "ok", "plugin mcp-pool@inline (CLAUDE_CODE_PLUGIN_DIRS)");
    }
    const launcher = join(pluginHome, "bin", "mcp-pool");
    const owned = Object.entries(claudeUserServers()).filter(([, server]) => claudeServerOwned(server, launcher));
    if (owned.length > 0) {
      return result("claude", "ok", `user-scope MCP servers ${owned.map(([name]) => name).join(", ")}`);
    }
    return result("claude", "missing", "not registered");
  },
  install(pluginHome, { dryRun, home }) {
    if (claudeLoadsPlugin(pluginHome)) {
      return result("claude", "ok", "loaded as plugin mcp-pool@inline (CLAUDE_CODE_PLUGIN_DIRS)");
    }
    const servers = poolServers(home);
    if (dryRun) {
      return result("claude", "planned", `claude mcp add-json --scope user ${servers.map((s) => s.name).join(", ")}`);
    }
    const claude = findExecutable("claude");
    if (!claude) {
      return result("claude", "error", "claude command not found");
    }
    const { added, error } = addClaudeServers(claude, servers, join(pluginHome, "bin", "mcp-pool"));
    if (error) {
      return result("claude", "error", error);
    }
    return added.length > 0
      ? result("claude", "changed", `user-scope MCP servers ${added.join(", ")}`)
      : result("claude", "ok", "already registered");
  },
  uninstall(pluginHome, { dryRun }) {
    const launcher = join(pluginHome, "bin", "mcp-pool");
    const owned = Object.entries(claudeUserServers())
      .filter(([, server]) => claudeServerOwned(server, launcher))
      .map(([name]) => name);
    if (owned.length === 0) {
      const note = claudeLoadsPlugin(pluginHome)
        ? "loaded through CLAUDE_CODE_PLUGIN_DIRS; removing the plugin directory unloads it"
        : "not registered";
      return result("claude", "skipped", note);
    }
    if (dryRun) {
      return result("claude", "planned", `claude mcp remove --scope user ${owned.join(", ")}`);
    }
    const claude = findExecutable("claude");
    const failed = owned.filter((name) => !claude || !run(claude, ["mcp", "remove", "--scope", "user", name]).ok);
    return failed.length > 0
      ? result("claude", "error", `could not remove ${failed.join(", ")}`)
      : result("claude", "changed", `removed ${owned.join(", ")}`);
  },
};

// ---------------------------------------------------------------- Antigravity (agy)

function agyConfigDir() {
  return join(homedir(), ".gemini", "config");
}

function agyPluginsJsonPath() {
  return join(agyConfigDir(), "plugins.json");
}

function agyEntries() {
  const config = readJsonFileLenient(agyPluginsJsonPath());
  return Array.isArray(config.entries) ? config.entries : [];
}

/** plugins.json entries are directories scanned one level deep, so the plugin's parent directory is listed. */
function agyEntryFor(pluginHome) {
  const parent = resolve(dirname(pluginHome));
  return agyEntries().find((entry) => typeof entry?.path === "string" && resolve(expandHome(entry.path)) === parent);
}

const agyHost = {
  name: "agy",
  detect: () => existsSync(join(homedir(), ".gemini")) || Boolean(findExecutable("agy")),
  status(pluginHome) {
    const entry = agyEntryFor(pluginHome);
    return entry
      ? result("agy", "ok", `plugin from ${entry.path} (${displayPath(agyPluginsJsonPath())}); servers mcp-pool_<pool>`)
      : result("agy", "missing", "not registered");
  },
  install(pluginHome, { dryRun }) {
    const entry = agyEntryFor(pluginHome);
    if (entry) {
      return result("agy", "ok", `plugins.json already lists ${entry.path}`);
    }
    const path = homeRelative(dirname(pluginHome));
    if (dryRun) {
      return result("agy", "planned", `add ${path} to ${displayPath(agyPluginsJsonPath())}`);
    }
    const config = readJsonFileLenient(agyPluginsJsonPath());
    config.entries = [...agyEntries(), { path }];
    writeJsonAtomic(agyPluginsJsonPath(), config, 0o644);
    return result("agy", "changed", `added ${path} to ${displayPath(agyPluginsJsonPath())}`);
  },
  uninstall(pluginHome) {
    const entry = agyEntryFor(pluginHome);
    if (!entry) {
      return result("agy", "skipped", "not registered");
    }
    // The directory may hold other plugins; removing the mcp-pool directory unloads this one.
    return result(
      "agy",
      "skipped",
      `left ${entry.path} in plugins.json; removing ${displayPath(pluginHome)} unloads the plugin`
    );
  },
};

export const HOSTS = [piHost, codexHost, claudeHost, agyHost];
const HOST_NAMES = HOSTS.map((host) => host.name);

export function selectHosts(names) {
  if (!names) {
    return HOSTS.filter((host) => host.detect());
  }
  const wanted = names.map((name) => name.trim().toLowerCase()).filter(Boolean);
  const unknown = wanted.filter((name) => !HOST_NAMES.includes(name));
  if (unknown.length > 0) {
    throw new Error(`Unknown host(s): ${unknown.join(", ")}. Known hosts: ${HOST_NAMES.join(", ")}.`);
  }
  return HOSTS.filter((host) => wanted.includes(host.name));
}

/** Runs `action` for each host and turns exceptions into error results. */
export function forEachHost(hosts, action) {
  return hosts.map((host) => {
    try {
      return action(host);
    } catch (error) {
      return result(host.name, "error", errorMessage(error));
    }
  });
}
