import { PoolAdmin } from "../admin/pool-admin.mjs";
import { errorMessage } from "../base/redact.mjs";
import { ACCOUNT_COMMANDS } from "../commands/account-commands.mjs";
import { Command, CommandTable, helpOf, UsageError } from "../commands/command.mjs";
import { refreshesSettled } from "../store/refresh-lock.mjs";
import { WORDS } from "../words/results.mjs";
import { piFront } from "./front.mjs";
import { showMenu } from "./menu.mjs";

export { refreshesSettled };

const PROGRAM = "/mcp-pool";
const help = new Command("help", "", "List the commands and their arguments", (_input, { front }) =>
  front.say(helpOf(PROGRAM, ACCOUNT_COMMANDS)),
);
const COMMANDS = new CommandTable(PROGRAM, [...ACCOUNT_COMMANDS, help]);

export async function runCommand(line, ctx, session) {
  if (session.signal.aborted) return;
  const front = piFront(ctx, session);
  const context = { admin: new PoolAdmin(), front };
  const run = async (name, ...words) => {
    try {
      await COMMANDS.run(name, words, context);
    } catch (error) {
      const isMisuse = error instanceof UsageError;
      front.say(isMisuse ? error.message : `mcp-pool: ${errorMessage(error)}`, isMisuse ? "warning" : "error");
    }
  };
  const [name, ...words] = line.trim().split(/\s+/).filter(Boolean);
  if (name) return run(name, ...words);
  return ctx.hasUI ? showMenu(ctx.ui, context.admin, run) : run("status");
}

export function completions(line) {
  const admin = new PoolAdmin();
  const valuesOf = (word, before) =>
    word === "pool" ? admin.poolNames : word === "account" ? admin.accountNames(before[0]) : [];
  const items = COMMANDS.complete(line, valuesOf);
  return items.length > 0 ? items : null;
}

export async function noticeLostSignIns(ctx, signal) {
  const lost = await new PoolAdmin().lostSignIns();
  if (lost.length > 0 && !signal.aborted) piFront(ctx, { signal }).say(WORDS.lost(lost), "warning");
}
