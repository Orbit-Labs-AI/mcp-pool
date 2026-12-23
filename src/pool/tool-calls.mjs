import { isRecord } from "../base/files.mjs";
import { isRunId, requestedRun, runOf } from "../providers/exa-runs.mjs";
import { providerOf } from "../providers/index.mjs";
import { toolTimeoutSeconds } from "../store/spec.mjs";
import { argumentsOf } from "./catalog.mjs";
import { mayHaveRun } from "./failure.mjs";
import { whyUnavailable } from "./unavailable.mjs";

/** @import { Call, CallOptions, ToolCallsParts, Turn } from "./types.d.mts" */

function splitPin(rawArgs) {
  const { account, ...args } = rawArgs;
  // One that is no name (a number, an object) was ignored once, and the call went to any account.
  if (account !== undefined && account !== null && typeof account !== "string")
    throw new Error('"account" must be the name of a pool account, or left out.');
  return { args, pin: account?.trim() };
}

export class ToolCalls {
  #parts;

  constructor(/** @type {ToolCallsParts} */ parts) {
    this.#parts = parts;
  }

  /** @param {string} tool @param {unknown} rawArgs @param {CallOptions} [options] */
  async call(tool, rawArgs, { signal, onProgress } = {}) {
    const { spec, requests, catalog } = this.#parts;
    const given = isRecord(rawArgs) ? { ...rawArgs } : {};
    // A tool with an `account` argument of its own gets it.
    const isTools = Object.hasOwn(argumentsOf(catalog.tools, tool), "account");
    const { args, pin } = isTools ? { args: given, pin: undefined } : splitPin(given);
    const call = /** @type {Call} */ ({
      tool,
      args,
      cost: providerOf(spec().provider).estimate(tool, args),
      round: requests.begin(),
      options: { signal, timeoutMs: toolTimeoutSeconds(spec(), tool) * 1000, onProgress },
    });
    try {
      if (pin) return await this.#pinned(call, pin);
      const run = requestedRun(args);
      const owner = this.#parts.statistics.ownerOf(run);
      if (owner) return await this.#onOwner(call, run, owner);
      const answer = await requests.inTurn(call.round, (turn) => this.#try(call, turn, tool), {
        cost: call.cost,
        signal,
      });
      if (answer) return answer;
      throw requests.noAnswer(call.round, tool);
    } finally {
      call.round.settle();
    }
  }

  async #pinned(/** @type {Call} */ call, name) {
    const turn = this.#parts.requests.turnOf(name, call.cost);
    const { account, result, error, failure, asksNext } = await this.#ask(call, turn, `${call.tool}[pinned]`);
    if (error) throw error;
    if (failure && asksNext) this.#parts.statistics.failed(account.name, failure);
    return result;
  }

  /** To every other account the run does not exist. @param {Call} call */
  async #onOwner(call, run, name) {
    const { spec, requests, roster } = this.#parts;
    const pool = spec().name;
    const account = roster.find(name);
    if (!account || !roster.isUsable(account)) {
      const why = account ? whyUnavailable(pool, roster, [account]) : "It is no longer in the pool.";
      throw new Error(`Run ${run} belongs to account "${name}" of pool "${pool}", which cannot take calls now. ${why}`);
    }
    const answer = await this.#try(call, requests.turnOf(name, call.cost), `${call.tool}[affinity]`);
    if (answer) return answer;
    call.round.settle();
    const failure = call.round.failures[0]?.failure;
    const why = whyUnavailable(pool, roster, [account]);
    throw new Error(
      `Only account "${account.name}" of pool "${pool}" can see this run, and it failed (${failure?.kind}: ${failure?.message}). ${why}`,
    );
  }

  /** Undefined when the next account is to be asked. @param {Call} call @param {Turn} turn */
  async #try(call, turn, label) {
    const { account, result, error, failure, asksNext } = await this.#ask(call, turn, label);
    if (!failure || !asksNext) {
      if (error) throw error;
      return result;
    }
    if (result && call.round.meetsLimitOfTarget(account, failure)) return result;
    call.round.failures.push({ account, failure });
    return undefined;
  }

  async #ask(/** @type {Call} */ { tool, args, cost, round, options }, /** @type {Turn} */ turn, label) {
    const { requests, catalog, statistics } = this.#parts;
    let given = args;
    let isSent = false;
    const run = (client, connection) => {
      const known = argumentsOf(connection.tools.length ? connection.tools : catalog.tools, tool);
      // The service then says what the call cost.
      if (Object.hasOwn(known, "include_usage")) given = { include_usage: true, ...args };
      isSent = true;
      return client.callTool(tool, given, options);
    };
    const answer = await requests.ask(turn, run, { round, label });
    const { account, error, failure } = answer;
    if (!error) return { ...answer, asksNext: failure?.asksNext, result: this.#book(tool, given, answer) };
    // Sent to every other account as well, a call that still runs is done, and paid, several times.
    const mayRun = isSent && mayHaveRun(error);
    if (mayRun && cost > 0) {
      const runId = isRunId(args.runId) ? args.runId : undefined;
      statistics.charge(account.name, { tool, runId, cost: { estimatedCost: cost } });
    }
    return { ...answer, asksNext: failure?.asksNext && !mayRun };
  }

  #book(tool, args, { account, startedAt, result, failure }) {
    const { spec, statistics } = this.#parts;
    const provider = providerOf(spec().provider);
    const cost = provider.cost(tool, args, result);
    const runId = runOf(tool, args, result);
    const paid = (poolCost, details) => ({
      ...result,
      _meta: { ...result._meta, poolAccount: account.name, poolCost, ...details },
    });
    if (!failure) {
      const spent = statistics.answered(account.name, { startedAt, tool, runId, cost });
      return paid(spent, { poolCostUnit: provider.unit, poolCostSource: cost.source });
    }
    // An error costs only what the service says it does. A run that failed is still this account's; an error about a run
    // that somebody else started names none.
    const { reportedCost, meter } = cost;
    const failedRun = result.structuredContent?.id;
    const ownRun = isRunId(failedRun) ? failedRun : undefined;
    if (reportedCost !== undefined && (reportedCost > 0 || ownRun))
      return paid(statistics.charge(account.name, { tool, runId, ownRun, cost: { reportedCost, meter } }));
    if (ownRun) statistics.ownsRun(account.name, ownRun);
    return paid(0);
  }
}
