import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const expandHome = (path) => (path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);

export function displayPath(path) {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

export const slug = (name) =>
  String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

export function poolHome(env = process.env) {
  const explicit = env.MCP_POOL_HOME?.trim();
  if (explicit) return resolve(explicit);
  return join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "mcp-pool");
}

export function poolFiles(home = poolHome()) {
  const cache = join(home, "cache");
  return {
    config: join(home, "config.json"),
    auth: join(home, "auth.json"),
    state: join(home, "state.json"),
    locks: join(home, "locks"),
    cache,
    tools: (pool) => join(cache, `${slug(pool)}-tools.json`),
  };
}

export function piAgentDir(env = process.env) {
  return env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}
