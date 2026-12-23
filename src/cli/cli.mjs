import { PoolAdmin } from "../admin/pool-admin.mjs";
import { ACCOUNT_COMMANDS } from "../commands/account-commands.mjs";
import { CommandTable, helpOf, UsageError } from "../commands/command.mjs";
import { IDENTITY } from "../identity.mjs";
import { SETUP_COMMANDS } from "./setup-commands.mjs";
import { print, TERMINAL } from "./terminal.mjs";

const COMMANDS = new CommandTable("mcp-pool", [...ACCOUNT_COMMANDS, ...SETUP_COMMANDS]);

const help = () => [
  `mcp-pool ${IDENTITY.version}: multi-account load balancing for remote MCP servers (Exa, Tavily)`,
  "",
  "Accounts:",
  helpOf("mcp-pool", ACCOUNT_COMMANDS),
  "",
  "Setup:",
  helpOf("mcp-pool", SETUP_COMMANDS),
  "",
  "Pools live in $MCP_POOL_HOME (default ~/.config/mcp-pool): config.json, auth.json (OAuth tokens), state.json.",
  "The plugin directory every host loads is ~/.agents/plugins/mcp-pool (override with $MCP_POOL_PLUGIN_HOME).",
  "",
  "Strategies:",
  "  least-spend         Keep spend in step across accounts (USD for Exa, credits for Tavily), or the",
  "                      remaining balance/budget when every account has one.",
  "  least-in-flight-rr  Fewest in-flight requests, then weighted round-robin.",
];

/** The command is the first word; options may stand before it. */
function splitCommand(argv) {
  const at = argv[0]?.startsWith("-") ? argv.findIndex((word) => COMMANDS.has(word)) : 0;
  return { name: argv[at], given: argv.toSpliced(at, 1) };
}

export async function runCli(argv) {
  const { name, given } = splitCommand(argv);
  if (name === "version" || (!name && argv.includes("--version"))) return print(IDENTITY.version);
  if (!name || name === "help" || given.some((word) => word === "--help" || word === "-h")) return print(help());
  try {
    await COMMANDS.run(name, given, { admin: new PoolAdmin(), front: TERMINAL });
  } catch (error) {
    if (error instanceof UsageError && !error.message.startsWith("Usage:"))
      error.message += ' Run "mcp-pool --help" for usage.';
    throw error;
  }
}
