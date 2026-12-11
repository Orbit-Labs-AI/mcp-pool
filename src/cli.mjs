// Command-line interface.
import { McpAccountPool } from "./balancer.mjs";
import { print, printPoolStatus } from "./cli-format.mjs";
import { cmdLogin } from "./cli-login.mjs";
import { cmdDoctor, cmdInstall, cmdMigrate, cmdPaths, cmdUninstall } from "./cli-setup.mjs";
import {
  ensureAccountInConfig,
  getPoolSpec,
  listPoolNames,
  removeAccountFromConfig,
  setAccountPatchInConfig,
  setPoolStrategy,
} from "./config.mjs";
import { SUPPORTED_STRATEGIES, formatCost } from "./cost.mjs";
import { PoolCredentialStore } from "./credentials.mjs";
import { errorMessage } from "./fsutil.mjs";
import { PACKAGE_VERSION, getPoolHome } from "./paths.mjs";
import { runStdioServer } from "./server.mjs";
import { PoolStateStore } from "./state.mjs";

const HELP = `mcp-pool ${PACKAGE_VERSION}: multi-account load balancing for remote MCP servers (Exa, Tavily)

Accounts:
  mcp-pool status [pool] [--sync] [--json]
  mcp-pool sync [pool]
  mcp-pool login <pool> [account...] [--all] [--parallel] [--force] [--no-browser] [--callback-port <port>] [--timeout <sec>]
  mcp-pool login --all [--force] [--no-browser] [--timeout <sec>]
  mcp-pool logout <pool> <account>
  mcp-pool remove <pool> <account>
  mcp-pool enable|disable <pool> <account>
  mcp-pool weight <pool> <account> <1-100>
  mcp-pool add-key <pool> <account> (--env <VAR> | --keychain <service>) [--mode header|bearer|query] [--weight <n>]
  mcp-pool strategy <pool> <least-spend|least-in-flight-rr>
  mcp-pool set-spend <pool> <account> <amount>
  mcp-pool set-budget <pool> <account> <amount|clear>
  mcp-pool test [pool] [account]
  mcp-pool reset-stats [pool]

Setup:
  mcp-pool install [--hosts pi,codex,claude,agy] [--plugin-home <dir>] [--dry-run] [--force]
  mcp-pool uninstall [--hosts ...] [--plugin-home <dir>] [--remove-files] [--dry-run]
  mcp-pool doctor
  mcp-pool migrate [--from <pi agent dir>] [--overwrite] [--remove-legacy]
  mcp-pool paths
  mcp-pool serve <pool>          (started by agent hosts: stdio MCP server for one pool)

Pools live in $MCP_POOL_HOME (default ~/.config/mcp-pool): config.json, auth.json (OAuth tokens), state.json.
The plugin directory every host loads is ~/.agents/plugins/mcp-pool (override with $MCP_POOL_PLUGIN_HOME).

Strategies:
  least-spend         Keep spend in step across accounts (USD for Exa, credits for Tavily), or the
                      remaining balance/budget when every account has one.
  least-in-flight-rr  Fewest in-flight requests, then weighted round-robin.
`;

const VALUE_FLAGS = new Set([
  "timeout",
  "callback-port",
  "env",
  "keychain",
  "mode",
  "weight",
  "hosts",
  "plugin-home",
  "from",
]);

function parseFlags(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
    } else if (!arg.startsWith("--")) {
      positionals.push(arg);
    } else if (arg.includes("=")) {
      flags[arg.slice(2, arg.indexOf("="))] = arg.slice(arg.indexOf("=") + 1);
    } else if (VALUE_FLAGS.has(arg.slice(2)) && i + 1 < argv.length) {
      flags[arg.slice(2)] = argv[++i];
    } else {
      flags[arg.slice(2)] = true;
    }
  }
  return { positionals, flags };
}

function requireArgs(values, usage) {
  if (values.some((value) => value === undefined || value === "")) {
    throw new Error(`Usage: ${usage}`);
  }
}

function findAccount(poolName, accountName, home) {
  const spec = getPoolSpec(poolName, home);
  const account = spec.accounts.find((a) => a.name.toLowerCase() === accountName.toLowerCase());
  if (!account) {
    throw new Error(`Account "${accountName}" not found in pool "${poolName}".`);
  }
  return { spec, account };
}

function poolNamesFrom(positionals, home) {
  return positionals[0] ? [positionals[0]] : listPoolNames(home);
}

async function withPool(poolName, home, fn) {
  const pool = McpAccountPool.create({ poolName, home });
  try {
    return await fn(pool);
  } finally {
    await pool.close();
  }
}

async function cmdStatus(positionals, flags) {
  const home = getPoolHome();
  const snapshots = [];
  const syncs = [];
  for (const poolName of poolNamesFrom(positionals, home)) {
    await withPool(poolName, home, async (pool) => {
      if (flags.sync) {
        syncs.push(await pool.syncRemoteInfo({ force: true }));
      }
      snapshots.push(pool.getStatusSnapshot());
    });
  }
  if (flags.json) {
    print(JSON.stringify(flags.sync ? { pools: snapshots, sync: syncs } : { pools: snapshots }, null, 2));
    return;
  }
  for (const snapshot of snapshots) {
    printPoolStatus(snapshot);
  }
  print("");
}

async function cmdSync(positionals) {
  const home = getPoolHome();
  for (const poolName of poolNamesFrom(positionals, home)) {
    await withPool(poolName, home, async (pool) => {
      const res = await pool.syncRemoteInfo({ force: true });
      print(
        `[${poolName}] synced ${res.checkedAccounts} account(s): ${res.balanceCount} live balance(s), ${res.teamInfoCount} team profile(s).`
      );
      for (const { account, error } of res.errors) {
        print(`  - ${account}: ${error}`);
      }
      printPoolStatus(pool.getStatusSnapshot());
    });
  }
  print("");
}

function cmdStrategy([poolName, strategy]) {
  requireArgs([poolName, strategy], `mcp-pool strategy <pool> <${SUPPORTED_STRATEGIES.join("|")}>`);
  const normalized = setPoolStrategy(poolName, strategy, getPoolHome());
  print(`Set the strategy of "${poolName}" to "${normalized}". Running servers reload it automatically.`);
}

function cmdSetSpend([poolName, accountName, rawAmount]) {
  const amount = Number(rawAmount);
  if (!poolName || !accountName || !Number.isFinite(amount) || amount < 0) {
    throw new Error("Usage: mcp-pool set-spend <pool> <account> <non-negative number>");
  }
  const home = getPoolHome();
  const { spec, account } = findAccount(poolName, accountName, home);
  const res = PoolStateStore.create(home).setAccountSpend(poolName, account.name, amount);
  const offset = `${res.spendOffset >= 0 ? "+" : ""}${formatCost(res.spendOffset, spec.provider)}`;
  print(
    `Calibrated ${poolName}/${account.name} to ${formatCost(res.effectiveSpend, spec.provider)} (tracked=${formatCost(res.spend, spec.provider)}, offset=${offset}).`
  );
}

function cmdSetBudget([poolName, accountName, rawBudget]) {
  requireArgs([poolName, accountName, rawBudget], "mcp-pool set-budget <pool> <account> <positive number|clear>");
  const home = getPoolHome();
  if (["clear", "none"].includes(rawBudget.toLowerCase())) {
    const account = setAccountPatchInConfig(poolName, accountName, { budget: undefined }, home);
    print(`Cleared the budget of ${poolName}/${account.name}.`);
    return;
  }
  const budget = Number(rawBudget);
  if (!Number.isFinite(budget) || budget <= 0) {
    throw new Error("Budget must be a positive number or 'clear'.");
  }
  const account = setAccountPatchInConfig(poolName, accountName, { budget }, home);
  print(
    `Set the budget of ${poolName}/${account.name} to ${formatCost(budget, getPoolSpec(poolName, home).provider)}.`
  );
}

function cmdLogout([poolName, accountName]) {
  requireArgs([poolName, accountName], "mcp-pool logout <pool> <account>");
  const home = getPoolHome();
  const { spec, account } = findAccount(poolName, accountName, home);
  const removed = PoolCredentialStore.create(home).removeAccount(account.authServer, spec.url);
  print(
    removed ? `Signed out ${poolName}/${account.name}.` : `No stored OAuth tokens for ${poolName}/${account.name}.`
  );
}

function cmdRemove([poolName, accountName]) {
  requireArgs([poolName, accountName], "mcp-pool remove <pool> <account>");
  const home = getPoolHome();
  const { spec, account } = findAccount(poolName, accountName, home);
  PoolCredentialStore.create(home).removeAccount(account.authServer, spec.url);
  removeAccountFromConfig(poolName, account.name, home);
  print(`Removed ${poolName}/${account.name} and its stored credentials.`);
}

function cmdToggle([poolName, accountName], enabled) {
  requireArgs([poolName, accountName], `mcp-pool ${enabled ? "enable" : "disable"} <pool> <account>`);
  const account = setAccountPatchInConfig(poolName, accountName, { enabled }, getPoolHome());
  print(`${enabled ? "Enabled" : "Disabled"} ${poolName}/${account.name}.`);
}

function cmdWeight([poolName, accountName, rawWeight]) {
  const weight = Number(rawWeight);
  if (!poolName || !accountName || !Number.isInteger(weight) || weight < 1 || weight > 100) {
    throw new Error("Usage: mcp-pool weight <pool> <account> <integer 1-100>");
  }
  const account = setAccountPatchInConfig(poolName, accountName, { weight }, getPoolHome());
  print(`Set the weight of ${poolName}/${account.name} to ${account.weight}.`);
}

function cmdAddKey([poolName, accountName], flags) {
  if (!poolName || !accountName || (!flags.env && !flags.keychain)) {
    throw new Error(
      "Usage: mcp-pool add-key <pool> <account> (--env <VAR> | --keychain <service>) [--mode header|bearer|query] [--weight <n>]"
    );
  }
  const patch = { authType: "api-key" };
  if (flags.env) {
    patch.apiKeyEnv = String(flags.env);
  }
  if (flags.keychain) {
    patch.keychainService = String(flags.keychain);
  }
  if (flags.mode) {
    patch.apiKeyMode = String(flags.mode);
  }
  if (flags.weight) {
    patch.weight = Math.max(1, Number(flags.weight) || 1);
  }
  const entry = ensureAccountInConfig(poolName, accountName, patch, getPoolHome());
  const source = flags.env ? `env:${flags.env}` : `keychain:${flags.keychain}`;
  print(`Configured API-key account ${poolName}/${entry.name} (${source}).`);
}

async function testAccount(pool, status) {
  if (!status.enabled) {
    return { text: `  - ${status.name}: skipped (disabled)` };
  }
  if (!status.authenticated) {
    return { text: `  - ${status.name}: skipped (not signed in)` };
  }
  const started = Date.now();
  try {
    const conn = pool.getConnection(pool.findAccountByName(status.name));
    await conn.getClient();
    const notes = [`${Date.now() - started}ms`, `${conn.tools.length} tools`];
    if (status.sub) {
      notes.push(`sub:${status.sub.slice(0, 10)}…`);
    }
    if (status.duplicateOf) {
      notes.push(`⚠️ DUPLICATE OF ${status.duplicateOf}`);
    }
    return { text: `  - ${status.name}: ✓ OK (${notes.join(", ")})` };
  } catch (error) {
    return { failed: true, text: `  - ${status.name}: ✗ FAILED (${errorMessage(error)})` };
  }
}

async function cmdTest(positionals) {
  const home = getPoolHome();
  const filter = positionals[1]?.toLowerCase();
  for (const poolName of poolNamesFrom(positionals, home)) {
    await withPool(poolName, home, async (pool) => {
      print("", `=== Testing ${poolName} ===`);
      const accounts = pool.getStatusSnapshot().accounts.filter((a) => !filter || a.name.toLowerCase() === filter);
      for (const status of accounts) {
        const outcome = await testAccount(pool, status);
        print(outcome.text);
        if (outcome.failed) {
          process.exitCode = 1;
        }
      }
    });
  }
  print("");
}

function cmdResetStats([poolName]) {
  PoolStateStore.create(getPoolHome()).resetPoolStats(poolName);
  print(poolName ? `Reset statistics and cooldowns of ${poolName}.` : "Reset statistics and cooldowns of all pools.");
}

function cmdServe([poolName]) {
  requireArgs([poolName], "mcp-pool serve <pool>");
  runStdioServer(poolName);
}

const COMMANDS = {
  serve: cmdServe,
  status: cmdStatus,
  sync: cmdSync,
  strategy: cmdStrategy,
  "set-spend": cmdSetSpend,
  "set-budget": cmdSetBudget,
  login: cmdLogin,
  logout: cmdLogout,
  remove: cmdRemove,
  enable: (positionals) => cmdToggle(positionals, true),
  disable: (positionals) => cmdToggle(positionals, false),
  weight: cmdWeight,
  "add-key": cmdAddKey,
  test: cmdTest,
  "reset-stats": cmdResetStats,
  install: cmdInstall,
  uninstall: cmdUninstall,
  doctor: cmdDoctor,
  migrate: cmdMigrate,
  paths: cmdPaths,
  version: () => print(PACKAGE_VERSION),
};

export async function runCli(argv) {
  const { positionals, flags } = parseFlags(argv);
  const [command, ...rest] = positionals;
  if (flags.version && !command) {
    print(PACKAGE_VERSION);
    return;
  }
  if (!command || flags.help || command === "help") {
    print(HELP);
    return;
  }
  const handler = COMMANDS[command];
  if (!handler) {
    throw new Error(`Unknown command "${command}". Run "mcp-pool --help" for usage.`);
  }
  await handler(rest, flags);
}
