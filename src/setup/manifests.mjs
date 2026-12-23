import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { peekJson, writeJson } from "../base/files.mjs";
import { displayPath } from "../base/paths.mjs";
import { step } from "./step.mjs";

/** @import { PoolServer } from "./types.d.mts" */

/** From these two hosts read what servers to start. */
const MANIFESTS = {
  claude: {
    file: join(".claude-plugin", "plugin.json"),
    /** Without a time limit: Claude Code's own is about 28 hours. */
    entry: ({ name }) => ({ command: "${CLAUDE_PLUGIN_ROOT}/bin/mcp-pool", args: ["serve", name] }),
  },
  agy: {
    file: "mcp_config.json",
    /** Antigravity ends a call after three minutes unless its server names another limit. */
    entry: ({ name, timeoutSeconds }) => ({
      command: "sh",
      args: ["${PLUGIN_ROOT}/bin/mcp-pool", "serve", name],
      timeoutSeconds,
    }),
  },
};

export const servedPools = (plugin, host) =>
  Object.keys(peekJson(join(plugin.path, MANIFESTS[host].file)).mcpServers ?? {});

export function writeManifests(plugin, /** @type {PoolServer[]} */ pools, { dryRun = false } = {}) {
  const outdated = Object.values(MANIFESTS).flatMap(({ file, entry }) => {
    const path = join(plugin.path, file);
    const manifest = peekJson(path);
    const mcpServers = Object.fromEntries(pools.map((pool) => [pool.name, entry(pool)]));
    return isDeepStrictEqual(manifest.mcpServers, mcpServers) ? [] : [{ path, manifest: { ...manifest, mcpServers } }];
  });
  const names = pools.map(({ name }) => name).join(", ") || "no pools";
  if (outdated.length === 0) return step("ok", `Claude Code and Antigravity serve ${names}`);
  if (plugin.isCheckout)
    return step("warning", `${plugin.shown} is a git checkout; its manifests do not list ${names}`);
  if (dryRun) return step("planned", `list ${names} in ${outdated.map(({ path }) => displayPath(path)).join(", ")}`);
  for (const { path, manifest } of outdated) writeJson(path, manifest, 0o644);
  return step("changed", `Claude Code and Antigravity now serve ${names}`);
}
