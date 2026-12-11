// Setup commands: install, uninstall, doctor, migrate and paths.
import { existsSync } from "node:fs";
import { print } from "./cli-format.mjs";
import { configExists, getPoolSpec, listPoolNames } from "./config.mjs";
import { PoolCredentialStore } from "./credentials.mjs";
import { deployPlugin, installedVersion, linkCli, removePluginHome, resolvePluginHome, unlinkCli } from "./deploy.mjs";
import { findExecutable, forEachHost, HOSTS, selectHosts } from "./hosts.mjs";
import {
  findLegacyLeftovers,
  getPiAgentDir,
  legacyInstallExists,
  migrateFromPi,
  removeLegacyInstall,
} from "./migrate.mjs";
import { PACKAGE_ROOT, PACKAGE_VERSION, displayPath, getPoolHome, getPoolPaths } from "./paths.mjs";

const STATE_MARKS = { ok: "✓", changed: "✓", planned: "…", skipped: "-", missing: "✗", warning: "!", error: "✗" };

function line(label, entry) {
  return `  ${STATE_MARKS[entry.state] ?? "?"} ${label.padEnd(8)} ${entry.detail}`;
}

function hostList(flags) {
  return flags.hosts ? String(flags.hosts).split(",") : undefined;
}

function failed(entries) {
  return entries.some((entry) => entry.state === "error");
}

function legacyHint() {
  const { files, servers } = findLegacyLeftovers();
  if (files.length === 0 && servers.length === 0) {
    return [];
  }
  const items = [...files.map(displayPath), ...servers.map((name) => `mcp.json server "${name}"`)];
  return [
    "",
    `Legacy pi-only mcp-pool files remain: ${items.join(", ")}.`,
    "Remove them with: mcp-pool migrate --remove-legacy",
  ];
}

export function cmdInstall(_positionals, flags) {
  const dryRun = Boolean(flags["dry-run"]);
  const home = getPoolHome();
  const pluginHome = resolvePluginHome(flags["plugin-home"]);
  const lines = [`mcp-pool ${PACKAGE_VERSION} → ${displayPath(pluginHome)}${dryRun ? " (dry run)" : ""}`];
  const deploy = deployPlugin(pluginHome, { dryRun, force: Boolean(flags.force) });
  lines.push(line("plugin", deploy));
  if (!dryRun && !configExists(home) && legacyInstallExists()) {
    const migration = migrateFromPi({ home });
    for (const entry of migration.report) {
      lines.push(`    migrate: ${entry}`);
    }
  }
  const link = linkCli(pluginHome, { dryRun });
  lines.push(line("command", link));
  const hosts = forEachHost(selectHosts(hostList(flags)), (host) => host.install(pluginHome, { dryRun, home }));
  for (const entry of hosts) {
    lines.push(line(entry.host, entry));
  }
  print(lines, legacyHint());
  if (failed(hosts)) {
    process.exitCode = 1;
  }
}

export function cmdUninstall(_positionals, flags) {
  const dryRun = Boolean(flags["dry-run"]);
  const home = getPoolHome();
  const pluginHome = resolvePluginHome(flags["plugin-home"]);
  const hosts = forEachHost(selectHosts(hostList(flags)), (host) => host.uninstall(pluginHome, { dryRun, home }));
  const lines = hosts.map((entry) => line(entry.host, entry));
  lines.push(line("command", unlinkCli(pluginHome, { dryRun })));
  if (flags["remove-files"]) {
    lines.push(line("plugin", removePluginHome(pluginHome, { dryRun })));
  }
  lines.push("", `Pools, sign-ins and statistics stay in ${displayPath(home)}; delete that directory to remove them.`);
  print(lines);
  if (failed(hosts)) {
    process.exitCode = 1;
  }
}

function dataSummary(home) {
  if (!configExists(home)) {
    return `${displayPath(home)} (no config.json yet: default exa and tavily pools)`;
  }
  const credentials = PoolCredentialStore.create(home);
  const pools = listPoolNames(home).map((name) => {
    const spec = getPoolSpec(name, home);
    const signedIn = spec.accounts.filter(
      (account) => credentials.inspectAccountAuth(account, spec.url).authenticated
    ).length;
    return `${name} ${signedIn}/${spec.accounts.length}`;
  });
  return `${displayPath(home)} (signed in: ${pools.join(", ") || "no pools"})`;
}

export function cmdDoctor(_positionals, flags) {
  const home = getPoolHome();
  const pluginHome = resolvePluginHome(flags["plugin-home"]);
  const command = findExecutable("mcp-pool");
  const deployed = installedVersion(pluginHome);
  const lines = [
    `mcp-pool ${PACKAGE_VERSION}`,
    `  package:     ${displayPath(PACKAGE_ROOT)}`,
    `  plugin home: ${displayPath(pluginHome)} (${deployed ? `version ${deployed}` : "not deployed"})`,
    `  data:        ${dataSummary(home)}`,
    `  node:        ${process.version} (${displayPath(process.execPath)})`,
    `  command:     ${command ? displayPath(command) : "mcp-pool is not on PATH"}`,
    "Hosts:",
  ];
  const hosts = forEachHost(HOSTS, (host) =>
    host.detect() ? host.status(pluginHome, { home }) : { host: host.name, state: "skipped", detail: "not installed" }
  );
  for (const entry of hosts) {
    lines.push(line(entry.host, entry));
  }
  print(lines, legacyHint());
}

export function cmdMigrate(_positionals, flags) {
  const agentDir = typeof flags.from === "string" ? flags.from : getPiAgentDir();
  if (!existsSync(agentDir)) {
    throw new Error(`No pi agent directory at ${agentDir}.`);
  }
  const home = getPoolHome();
  const results = [migrateFromPi({ home, agentDir, overwrite: Boolean(flags.overwrite) })];
  if (flags["remove-legacy"] && results[0].ok) {
    results.push(removeLegacyInstall({ home, agentDir }));
  }
  print(results.flatMap(({ report }) => report.map((entry) => `  ${entry}`)));
  if (results.some(({ ok }) => !ok)) {
    process.exitCode = 1;
  }
}

export function cmdPaths() {
  const paths = getPoolPaths();
  print(
    `home:   ${paths.home}`,
    `config: ${paths.configPath}`,
    `auth:   ${paths.authPath}`,
    `state:  ${paths.statePath}`,
    `cache:  ${paths.cacheDir}`,
    `plugin: ${resolvePluginHome()}`
  );
}
