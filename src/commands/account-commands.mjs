import { STRATEGIES } from "../store/spec.mjs";
import { WORDS } from "../words/results.mjs";
import { Command, UsageError } from "./command.mjs";
import { signIn } from "./sign-in.mjs";

/** @import { Context, Look } from "./types.d.mts" */

const POOL_AND_ACCOUNT = "<pool> <account>";

/** @type {(...given: ConstructorParameters<typeof Command<Context>>) => Command<Context>} */
const command = (...given) => new Command(...given);

function number(text, isValid, misused) {
  const value = Number(text);
  if (text?.trim() && Number.isFinite(value) && isValid(value)) return value;
  throw misused();
}

/** @param {Look} look @param {Context} context */
async function showStatus({ pool, sync = false, json = false }, { admin, front }) {
  const { pools, synced, problems } = await admin.status({ pool, sync });
  const level = problems.length > 0 ? "error" : synced.some(({ errors }) => errors.length > 0) ? "warning" : "info";
  if (json) {
    const report = { pools, ...(sync ? { sync: synced } : {}), ...(problems.length > 0 ? { problems } : {}) };
    return front.say(JSON.stringify(report, null, 2), level);
  }
  const parts = [
    ...synced.map(WORDS.synced),
    ...pools.map((status) => front.statusText(status)),
    ...front.notes,
    ...(problems.length > 0 ? [WORDS.problems(problems)] : []),
  ];
  front.say(parts.join("\n\n") || "No pools are configured.", level);
}

/** The same on the command line and in Pi. */
export const ACCOUNT_COMMANDS = [
  command(
    "status",
    "[pool] [--sync] [--json]",
    "Accounts, spend, cooldowns and identities",
    ({ args, options }, context) => showStatus({ pool: args[0], ...options }, context),
  ),
  command("sync", "[pool]", "Refresh team names and live balances first", ({ args: [pool] }, context) =>
    showStatus({ pool, sync: true }, context),
  ),
  command(
    "login",
    "[pool] [account...] [--all] [--parallel] [--force] [--no-browser] [--callback-port <port>] [--timeout <sec>]",
    "Sign accounts in; a new name adds one, --all takes those that are signed out or were refused",
    signIn,
  ),
  command(
    "logout",
    POOL_AND_ACCOUNT,
    "Delete an account's tokens",
    async ({ args: [pool, account] }, { admin, front }) =>
      front.say(WORDS.signedOut(await admin.signOut(pool, account))),
  ),
  command(
    "remove",
    POOL_AND_ACCOUNT,
    "Delete an account, its tokens and its statistics",
    async ({ args: [pool, account] }, { admin, front }) => {
      if (!(await front.confirm("Remove account", `Remove ${pool}/${account} and its stored tokens?`))) return;
      front.say(WORDS.removed(await admin.remove(pool, account)));
    },
  ),
  command(
    "enable",
    POOL_AND_ACCOUNT,
    "Use an account again, at once",
    async ({ args: [pool, account] }, { admin, front }) =>
      front.say(WORDS.enabled(await admin.setEnabled(pool, account, true))),
  ),
  command("disable", POOL_AND_ACCOUNT, "Leave an account out", async ({ args: [pool, account] }, { admin, front }) =>
    front.say(WORDS.enabled(await admin.setEnabled(pool, account, false))),
  ),
  command(
    "weight",
    "<pool> <account> <1-100>",
    "An account's share of the calls",
    async ({ args: [pool, account, weight], misused }, { admin, front }) => {
      const share = number(weight, (value) => Number.isInteger(value) && value >= 1 && value <= 100, misused);
      front.say(WORDS.weight(await admin.setWeight(pool, account, share)));
    },
  ),
  command(
    "add-key",
    "<pool> <account> (--env <VAR> | --keychain <service>) [--mode header|bearer|query] [--weight <n>]",
    "Add an account that signs in with an API key",
    async ({ args: [pool, account], options, misused }, { admin, front }) => {
      const { env: variable, keychain: service, mode } = options;
      if (!variable && !service) throw misused();
      if (variable && service) throw new UsageError("Give the key's source once: --env <VAR> or --keychain <service>.");
      const weight = options.weight && number(options.weight, (value) => value >= 1, misused);
      front.say(WORDS.key(await admin.addKey(pool, account, { variable, service, mode, weight })));
    },
  ),
  command(
    "strategy",
    `<pool> <${STRATEGIES.join("|")}>`,
    "How a pool chooses the account of a call",
    async ({ args: [pool, strategy] }, { admin, front }) =>
      front.say(WORDS.strategy(await admin.setStrategy(pool, strategy))),
  ),
  command(
    "set-spend",
    "<pool> <account> <amount>",
    "Correct what an account counts as having spent",
    async ({ args: [pool, account, amount], misused }, { admin, front }) =>
      front.say(
        WORDS.spend(
          await admin.setSpend(
            pool,
            account,
            number(amount, (value) => value >= 0, misused),
          ),
        ),
      ),
  ),
  command(
    "set-budget",
    "<pool> <account> <amount>|clear",
    "What an account may spend, for strategies that look at it",
    async ({ args: [pool, account, amount], misused }, { admin, front }) => {
      const isNone = ["clear", "none"].includes(String(amount).toLowerCase());
      const budget = isNone ? undefined : number(amount, (value) => value > 0, misused);
      front.say(WORDS.budget(await admin.setBudget(pool, account, budget)));
    },
  ),
  command(
    "test",
    "[pool] [account]",
    "Connect the signed-in accounts and report failures",
    async ({ args: [pool, account] }, { admin, front }) => {
      const { tested, problems } = await admin.test({ pool, account });
      const failed = problems.length > 0 || tested.some(({ accounts }) => accounts.some(({ error }) => error));
      const parts = [...tested.map(WORDS.tested), ...(problems.length > 0 ? [WORDS.problems(problems)] : [])];
      front.say(parts.join("\n\n"), failed ? "error" : "info");
    },
  ),
  command("reset-stats", "[pool]", "Clear counters, spend and cooldowns", async ({ args: [pool] }, { admin, front }) =>
    front.say(WORDS.reset(await admin.resetStatistics(pool))),
  ),
];
