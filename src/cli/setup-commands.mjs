import { existsSync } from "node:fs";
import { REFRESH_COMMAND, runRefreshCommand } from "../accounts/refresh-process.mjs";
import { displayPath, piAgentDir, poolFiles, poolHome } from "../base/paths.mjs";
import { Command } from "../commands/command.mjs";
import { IDENTITY } from "../identity.mjs";
import { servePool } from "../server/pool-server.mjs";
import { examine } from "../setup/doctor.mjs";
import { PluginHome } from "../setup/plugin-home.mjs";
import { findProgram } from "../setup/programs.mjs";
import { install, leftoversOf, migrate, uninstall } from "../setup/setup.mjs";
import { print } from "./terminal.mjs";

const MARKS = { ok: "✓", changed: "✓", planned: "…", skipped: "-", missing: "✗", warning: "!", error: "✗" };

const lineOf = (part, { state, detail }) => `  ${MARKS[state]} ${part.padEnd(8)} ${detail}`;

/** A host's own command can take a while. */
async function printSteps(steps) {
  for await (const { part, ...done } of steps) {
    print(lineOf(part, done));
    if (done.state === "error") process.exitCode = 1;
  }
}

function printLeftovers() {
  const leftovers = leftoversOf();
  if (leftovers.length === 0) return;
  print("", `Legacy pi-only mcp-pool files remain: ${leftovers.join(", ")}.`);
  print("Remove them with: mcp-pool migrate --remove-legacy");
}

const choicesOf = (options) => ({
  hosts: options.hosts,
  pluginHome: options["plugin-home"],
  dryRun: options["dry-run"],
  force: options.force,
  removeFiles: options["remove-files"],
});

async function runInstall({ options }) {
  const choices = choicesOf(options);
  const { shown } = new PluginHome(choices.pluginHome);
  print(`mcp-pool ${IDENTITY.version} → ${shown}${choices.dryRun ? " (dry run)" : ""}`);
  await printSteps(install(choices));
  printLeftovers();
}

async function runUninstall({ options }) {
  await printSteps(uninstall(choicesOf(options)));
  print("", `Pools, sign-ins and statistics stay in ${displayPath(poolHome())}; delete that directory to remove them.`);
}

function runDoctor({ options }) {
  const report = examine(options["plugin-home"]);
  const { pluginHome, data, pools, hosts, problems } = report;
  if (problems.length > 0) process.exitCode = 1;
  if (options.json) return print(JSON.stringify(report, null, 2));
  const plugin = pluginHome.version ? `${pluginHome.kind} ${pluginHome.version}` : "not deployed";
  const config = data.configDigest ? "config.json" : "no config.json yet: default exa and tavily pools";
  const signedIn = pools.map(({ name, signedIn: names, accounts }) => `${name} ${names.length}/${accounts.length}`);
  const command = findProgram("mcp-pool");
  print(
    `mcp-pool ${report.version}`,
    `  package:     ${report.package}`,
    `  plugin home: ${pluginHome.path} (${plugin})`,
    `  data:        ${data.home} (${config}; signed in: ${signedIn.join(", ") || "no pools"})`,
    `  node:        ${process.version} (${displayPath(process.execPath)})`,
    `  command:     ${command ? displayPath(command) : "mcp-pool is not on PATH"}`,
    "Hosts:",
    hosts.map(({ host, ...found }) => lineOf(host, found)),
    problems.length > 0 ? ["Problems:", ...problems.map((problem) => `  ! ${problem}`)] : [],
  );
  printLeftovers();
}

async function runMigrate({ options }) {
  const { from = piAgentDir(), overwrite, "remove-legacy": remove } = options;
  if (!existsSync(from)) throw new Error(`No pi agent directory at ${from}.`);
  const { ok, report } = await migrate({ from, overwrite, remove });
  print(report.map((line) => `  ${line}`));
  if (!ok) process.exitCode = 1;
}

function printPaths() {
  const { config, auth, state, cache } = poolFiles();
  print(
    `home:   ${poolHome()}`,
    `config: ${config}`,
    `auth:   ${auth}`,
    `state:  ${state}`,
    `cache:  ${cache}`,
    `plugin: ${new PluginHome().path}`,
  );
}

/** What concerns this machine rather than an account. */
export const SETUP_COMMANDS = [
  new Command(
    "install",
    "[--hosts pi,codex,claude,agy] [--plugin-home <dir>] [--dry-run] [--force]",
    "Install or update the plugin and register it with every agent host",
    runInstall,
  ),
  new Command(
    "uninstall",
    "[--hosts pi,codex,claude,agy] [--plugin-home <dir>] [--remove-files] [--dry-run]",
    "Take the registrations back; --remove-files also deletes the plugin",
    runUninstall,
  ),
  new Command(
    "doctor",
    "[--json] [--plugin-home <dir>]",
    "Show how each host loads the plugin, and every problem",
    runDoctor,
  ),
  new Command(
    "migrate",
    "[--from <dir>] [--overwrite] [--remove-legacy]",
    "Take over the pools and sign-ins of the earlier pi-only mcp-pool",
    runMigrate,
  ),
  new Command("paths", "", "Print where the data and the plugin are", printPaths),
  new Command("serve", "<pool>", "The MCP server of a pool, which agent hosts start", ({ args: [pool] }) =>
    servePool(pool),
  ),
  new Command(REFRESH_COMMAND, "", "One account's token refresh, which a server starts", runRefreshCommand),
];
