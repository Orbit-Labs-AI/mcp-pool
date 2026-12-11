// Deployment of the package into the plugin directory every host loads, and the `mcp-pool` command link.
import { cpSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readJsonFile, readJsonFileLenient, readSymlink } from "./fsutil.mjs";
import { getPiAgentDir, legacyPiPaths } from "./migrate.mjs";
import { PACKAGE_ROOT, PACKAGE_VERSION, displayPath } from "./paths.mjs";

const DEFAULT_PLUGIN_HOME = join(homedir(), ".agents", "plugins", "mcp-pool");

function expandHome(path) {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** The plugin directory: --plugin-home, $MCP_POOL_PLUGIN_HOME or ~/.agents/plugins/mcp-pool. */
export function resolvePluginHome(explicit) {
  const value = (typeof explicit === "string" && explicit.trim()) || process.env.MCP_POOL_PLUGIN_HOME?.trim();
  return value ? resolve(expandHome(value)) : DEFAULT_PLUGIN_HOME;
}

function samePath(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

export function installedVersion(pluginHome) {
  return readJsonFileLenient(join(pluginHome, "package.json")).version;
}

function packageEntries() {
  const manifest = readJsonFile(join(PACKAGE_ROOT, "package.json"));
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  return ["package.json", ...files].filter((entry) => existsSync(join(PACKAGE_ROOT, entry)));
}

/** Copies this package into `target` (replacing an older copy), unless it already runs from there. */
export function deployPlugin(target, { dryRun = false, force = false } = {}) {
  if (samePath(PACKAGE_ROOT, target)) {
    return { state: "ok", detail: `${displayPath(target)} (running in place)` };
  }
  if (existsSync(join(target, ".git")) && !force) {
    throw new Error(`${displayPath(target)} is a git checkout; refusing to replace it (pass --force to override).`);
  }
  const previousVersion = installedVersion(target);
  const was = previousVersion ? ` (was ${previousVersion})` : "";
  if (dryRun) {
    return { state: "planned", detail: `copy ${PACKAGE_VERSION} to ${displayPath(target)}${was}` };
  }
  const staging = `${target}.staging-${process.pid}`;
  const previous = `${target}.previous-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  for (const entry of packageEntries()) {
    cpSync(join(PACKAGE_ROOT, entry), join(staging, entry), { recursive: true });
  }
  if (existsSync(target)) {
    renameSync(target, previous);
  }
  renameSync(staging, target);
  rmSync(previous, { recursive: true, force: true });
  return { state: "changed", detail: `copied ${PACKAGE_VERSION} to ${displayPath(target)}${was}` };
}

function cliLinkPath() {
  return join(homedir(), ".local", "bin", "mcp-pool");
}

/** A link may be replaced when it is dangling or points at the launcher of the former pi-only mcp-pool. */
function isReplaceableLink(target) {
  return !existsSync(target) || target === resolve(legacyPiPaths(getPiAgentDir()).launcherPath);
}

/** Links ~/.local/bin/mcp-pool to the plugin's launcher, keeping any other existing command. */
export function linkCli(pluginHome, { dryRun = false } = {}) {
  const linkPath = cliLinkPath();
  const launcher = join(pluginHome, "bin", "mcp-pool");
  const current = readSymlink(linkPath);
  const detail = `${displayPath(linkPath)} → ${displayPath(launcher)}`;
  if (current.target === launcher) {
    return { state: "ok", detail };
  }
  if (current.exists && !(current.target && isReplaceableLink(current.target))) {
    const points = current.target ? ` → ${displayPath(current.target)}` : " (not a symlink)";
    return { state: "skipped", detail: `kept ${displayPath(linkPath)}${points}` };
  }
  if (dryRun) {
    return { state: "planned", detail: `link ${detail}` };
  }
  mkdirSync(dirname(linkPath), { recursive: true });
  if (current.exists) {
    rmSync(linkPath, { force: true });
  }
  symlinkSync(launcher, linkPath);
  return { state: "changed", detail };
}

export function unlinkCli(pluginHome, { dryRun = false } = {}) {
  const linkPath = cliLinkPath();
  if (readSymlink(linkPath).target !== join(pluginHome, "bin", "mcp-pool")) {
    return { state: "skipped", detail: "no command link" };
  }
  if (dryRun) {
    return { state: "planned", detail: `remove ${displayPath(linkPath)}` };
  }
  rmSync(linkPath, { force: true });
  return { state: "changed", detail: `removed ${displayPath(linkPath)}` };
}

/** Deletes a deployed copy (never a git checkout or the running package). */
export function removePluginHome(pluginHome, { dryRun = false } = {}) {
  if (!existsSync(pluginHome)) {
    return { state: "skipped", detail: `${displayPath(pluginHome)} does not exist` };
  }
  if (existsSync(join(pluginHome, ".git")) || samePath(PACKAGE_ROOT, pluginHome)) {
    return { state: "skipped", detail: `kept ${displayPath(pluginHome)} (source checkout or running package)` };
  }
  if (dryRun) {
    return { state: "planned", detail: `remove ${displayPath(pluginHome)}` };
  }
  rmSync(pluginHome, { recursive: true, force: true });
  return { state: "changed", detail: `removed ${displayPath(pluginHome)}` };
}
