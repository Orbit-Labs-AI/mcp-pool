import { errorMessage } from "../base/redact.mjs";
import { WORDS } from "../words/results.mjs";
import { UsageError } from "./command.mjs";

/** @import { Context, Target } from "./types.d.mts" */

const SHORTEST_SEC = 15;
const USUAL_SEC = 300;

/** @param {any[]} words @param {Record<string, any>} options @param {Context} context @returns {Target[]} */
function targetsOf([pool, ...accounts], { all, force }, { admin }) {
  if (!pool && !all) throw new UsageError("Name a pool, or give --all for every account that needs a sign-in.");
  if (all) return admin.accountsToSignIn(pool, { all: force });
  const names = accounts.length > 0 ? accounts : [admin.nextToSignIn(pool)];
  return names.map((account) => ({ pool, account }));
}

/** @param {Target} target @param {Record<string, any>} options @param {boolean} several @param {Context} context */
async function signInOne({ pool, account }, options, several, { admin, front }) {
  const label = `${pool}/${account}`;
  const limit = Math.max(SHORTEST_SEC, Number(options.timeout) || USUAL_SEC);
  const signal = AbortSignal.any([AbortSignal.timeout(limit * 1000), ...(front.signal ? [front.signal] : [])]);
  const prompt = front.signInPrompt(label, { browser: options["no-browser"] !== true, several });
  const callbackPort = options["callback-port"] ? Number(options["callback-port"]) : undefined;
  const done = await admin.signIn(pool, account, { force: options.force, callbackPort, signal, prompt });
  front.say(WORDS.signedIn(done), done.duplicateOf ? "warning" : "info");
}

/** One account after another. With --parallel all at once, each with a callback port of its own. */
export async function signIn({ args, options }, /** @type {Context} */ context) {
  const { front } = context;
  const targets = targetsOf(args, options, context);
  if (targets.length === 0) {
    return front.say(
      'All configured OAuth accounts are already signed in. Name a new account (for example "login exa account-2") or pass --force to sign in again.',
    );
  }
  const several = options.parallel === true && targets.length > 1;
  if (several && options["callback-port"])
    throw new UsageError("--callback-port cannot be combined with --parallel for several accounts.");
  const run = async (target) => {
    try {
      await signInOne(target, options, several, context);
    } catch (error) {
      front.say(`[${target.pool}/${target.account}] ✗ Sign-in failed: ${errorMessage(error)}`, "error");
    }
  };
  if (several) return void (await Promise.all(targets.map(run)));
  for (const target of targets) if (!front.signal?.aborted) await run(target);
}
