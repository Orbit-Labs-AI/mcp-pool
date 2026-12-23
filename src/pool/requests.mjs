import { errorMessage } from "../base/redact.mjs";
import { digestOf } from "../store/sign-ins.mjs";
import { failureIn, failureOf } from "./failure.mjs";
import { Round } from "./round.mjs";
import { noAnswer } from "./unavailable.mjs";

/** @import { Answer, InTurn, Request, RequestsParts, Run, Turn } from "./types.d.mts" */

export class Requests {
  #parts;

  constructor(/** @type {RequestsParts} */ parts) {
    this.#parts = parts;
  }

  /** Whoever begins a round settles it. */
  begin() {
    return new Round((account, failure, mark) => this.#parts.statistics.failed(account.name, failure, mark));
  }

  turnOf(name, cost = 0) {
    this.#parts.refresh();
    const { spec, roster, load } = this.#parts;
    const pool = spec().name;
    const account = roster.find(name);
    if (!account) {
      const known = roster.usable.map((usable) => usable.name).join(", ") || "(none)";
      throw new Error(`Account "${name}" is not configured in pool "${pool}". Authenticated accounts: ${known}.`);
    }
    if (!account.enabled) throw new Error(`Account "${account.name}" is disabled in pool "${pool}".`);
    if (!roster.isSignedIn(account))
      throw new Error(`Account "${account.name}" is not signed in. Run "mcp-pool login ${pool} ${account.name}".`);
    return { account, release: load.reserve(account.name, cost) };
  }

  // The caller records an answer without a failure: it knows what that cost.
  /** @param {Turn} turn @param {Run} run @param {Request} request @returns {Promise<Answer>} */
  async ask({ account, release }, run, { round, label, counts = true }) {
    const { spec, roster, connections, statistics, log } = this.#parts;
    const startedAt = Date.now();
    const say = (outcome) => log(`${label} -> ${account.name} (${Date.now() - startedAt}ms, ${outcome})`);
    try {
      if (counts) statistics.started(account.name);
      // Taken before the request: a sign-in that is made meanwhile is not to blame.
      const authDigest = roster.credential(account).digest();
      const connection = connections.of(account);
      try {
        const result = await connection.use((client) => run(client, connection));
        round.letIn();
        const failure = failureIn(result, spec());
        say(failure?.kind ?? "ok");
        return { account, startedAt, result, failure };
      } catch (error) {
        const failure = failureOf(error, spec());
        const token = connection.lastToken;
        const mark = { authDigest, authTokenDigest: token ? digestOf(token) : null };
        if (failure.kind === "auth" && roster.isSignedIn(account)) round.refused(account, failure, mark);
        else if (failure.asksNext) statistics.failed(account.name, failure, mark);
        if (failure.kind === "auth") connections.drop(account.name);
        say(`${failure.kind}: ${errorMessage(error)}`);
        return { account, startedAt, error, failure };
      }
    } finally {
      release();
    }
  }

  /** @template R @param {Round} round @param {(turn: Turn) => Promise<R | undefined>} answerOf @param {InTurn} [options] */
  async inTurn(round, answerOf, { cost, evenResting, signal } = {}) {
    for (;;) {
      if (signal?.aborted) throw new Error("Tool call aborted");
      this.#parts.refresh();
      const turn = await this.#parts.picker.next(round.asked, { cost, evenResting });
      if (!turn) return undefined;
      round.asked.add(turn.account.name);
      const answer = await answerOf(turn);
      if (answer !== undefined) return answer;
    }
  }

  noAnswer(round, label) {
    return noAnswer(this.#parts.spec().name, this.#parts.roster, round, label);
  }
}
