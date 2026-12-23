import { displayPath, poolHome } from "../base/paths.mjs";
import { errorMessage } from "../base/redact.mjs";
import { PoolConfig } from "../store/config.mjs";
import { FormerInstall } from "./former-install.mjs";
import { HOSTS, selectHosts } from "./hosts/index.mjs";
import { writeManifests } from "./manifests.mjs";
import { linkCommand, PluginHome, unlinkCommand } from "./plugin-home.mjs";
import { step } from "./step.mjs";

/** @import { Choices } from "./types.d.mts" */

export const setupFor = (config, dryRun = false) => ({
  dryRun,
  poolNames: config.poolNames,
  pools() {
    const { servers } = config;
    for (const { name } of servers) config.pool(name);
    return servers;
  },
});

export async function* install(/** @type {Choices} */ { hosts, pluginHome, dryRun = false, force = false }) {
  const home = poolHome();
  const config = new PoolConfig(home);
  const plugin = new PluginHome(pluginHome);
  // Before anything changes: a host nobody knows stops it here.
  const selected = selectHosts(hosts);
  yield { part: "plugin", ...plugin.deploy({ dryRun, force }) };
  const former = new FormerInstall();
  if (!dryRun && !config.exists && former.exists) {
    const { ok, report } = await former.importInto(home);
    for (const line of report) yield { part: "migrate", ...step(ok ? "changed" : "error", line) };
    // Hosts registered now would serve the default pools without the user's accounts.
    if (!ok)
      throw new Error(
        "the migration failed, so no agent host was registered; fix the error above and run install again.",
      );
  }
  yield { part: "servers", ...writeManifests(plugin, config.servers, { dryRun }) };
  yield { part: "command", ...linkCommand(plugin, { dryRun, formerLauncher: former.launcher }) };
  for (const host of selected) {
    const { host: part, ...done } = host.attempt("install", plugin, setupFor(config, dryRun));
    yield { part, ...done };
  }
}

/** A host that cannot tell counts. */
function stillLoading(plugin, config, done) {
  return HOSTS.filter((host) => !done.includes(host) && host.isPresent)
    .filter((host) => ["ok", "warning", "error"].includes(host.attempt("status", plugin, setupFor(config)).state))
    .map(({ name }) => name);
}

export function* uninstall(/** @type {Choices} */ { hosts, pluginHome, dryRun = false, removeFiles = false }) {
  const config = new PoolConfig();
  const plugin = new PluginHome(pluginHome);
  const selected = selectHosts(hosts);
  let isDone = true;
  for (const host of selected) {
    const { host: part, ...done } = host.attempt("uninstall", plugin, { dryRun, poolNames: [], pools: () => [] });
    isDone &&= done.state !== "error";
    yield { part, ...done };
  }
  const users = hosts ? stillLoading(plugin, config, selected) : [];
  if (users.length > 0) {
    const them = `${users.join(", ")} still ${users.length === 1 ? "uses" : "use"} them`;
    yield { part: "files", ...step("skipped", `The mcp-pool command and the plugin files stay: ${them}.`) };
    return;
  }
  if (!isDone) {
    yield { part: "files", ...step("skipped", "A host could not be unregistered; fix that and run uninstall again.") };
    return;
  }
  yield { part: "command", ...unlinkCommand(plugin, { dryRun }) };
  if (removeFiles) yield { part: "plugin", ...plugin.remove({ dryRun }) };
}

export async function migrate({ from, overwrite = false, remove = false }) {
  const former = new FormerInstall(from);
  const imported = await former.importInto(poolHome(), { overwrite });
  if (!remove || !imported.ok) return imported;
  const removed = await former.remove(poolHome());
  return { ok: removed.ok, report: [...imported.report, ...removed.report] };
}

export function leftoversOf(former = new FormerInstall()) {
  try {
    return former.leftovers;
  } catch (error) {
    return [`${displayPath(former.launcher)}: ${errorMessage(error)}`];
  }
}
