import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Root of the installed package, which is also the plugin directory every agent host loads. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** POSIX launcher that every host starts; it finds Node.js even when the host's PATH lacks it. */
export const LAUNCHER_PATH = join(PACKAGE_ROOT, "bin", "mcp-pool");

function readPackageVersion() {
  try {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const PACKAGE_VERSION = readPackageVersion();

export function sanitizeSlug(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Directory with config.json, auth.json, state.json and caches: $MCP_POOL_HOME or ~/.config/mcp-pool. */
export function getPoolHome(env = process.env) {
  const explicit = env.MCP_POOL_HOME?.trim();
  if (explicit) {
    return resolve(explicit);
  }
  const configBase = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  return join(configBase, "mcp-pool");
}

export function getPoolPaths(home = getPoolHome()) {
  return {
    home,
    configPath: join(home, "config.json"),
    authPath: join(home, "auth.json"),
    statePath: join(home, "state.json"),
    cacheDir: join(home, "cache"),
    lockDir: join(home, "locks"),
    cachePath: (poolName) => join(home, "cache", `${sanitizeSlug(poolName)}-tools.json`),
  };
}

/** Replaces the home directory prefix with ~ for display. */
export function displayPath(path) {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
