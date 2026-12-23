import { isNumber, roundSpend } from "../base/amounts.mjs";
import { bestOf, totalWeight, turnOf } from "./selection.mjs";

/** @import { Account, PickerParts, Turn } from "./types.d.mts" */

export class Picker {
  #spec;
  #roster;
  #statistics;
  #load;
  #last = Promise.resolve();

  constructor(/** @type {PickerParts} */ { spec, roster, statistics, load }) {
    this.#spec = spec;
    this.#roster = roster;
    this.#statistics = statistics;
    this.#load = load;
  }

  // One pick waits for the other and reserves its account, so that each sees the calls that went out before it. An account that
  // rests is not picked, unless it only lost its connection and is the first to be asked: the network is often back at once.
  /** @param {Set<string>} asked @returns {Promise<Turn | undefined>} */
  next(asked, { cost = 0, evenResting = false } = {}) {
    const pick = this.#last.then(async () => {
      const account = await this.#pick(asked, evenResting);
      return account && { account, release: this.#load.reserve(account.name, cost) };
    });
    this.#last = pick.catch(() => undefined);
    return pick;
  }

  get upcoming() {
    return this.#best(this.#roster.candidates().ready)[0];
  }

  money(/** @type {Account} */ account) {
    const { spend = 0, spendOffset = 0, postBalanceSpend = 0, remoteBalance } = this.#statistics.of(account.name);
    const { budget } = account;
    const spent = roundSpend(spend + spendOffset);
    const reserved = this.#load.cost(account.name);
    const { remaining, limit } = remoteBalance ?? {};
    if (!isNumber(remaining))
      return { spent, reserved, remaining: budget === null ? null : roundSpend(budget - spent), limit: budget };
    const isLimited = isNumber(limit) && limit > 0;
    return { spent, reserved, remaining: roundSpend(remaining - postBalanceSpend), limit: isLimited ? limit : budget };
  }

  async #pick(asked, evenResting) {
    const { ready, resting, interrupted } = this.#roster.candidates(asked);
    if (ready.length === 0) return evenResting ? resting[0] : asked.size === 0 ? interrupted[0] : undefined;
    const best = this.#best(ready);
    // The round-robin is shared by all processes. It moves on only when the choice comes down to it.
    return best.length > 1 ? turnOf(best, await this.#statistics.nextSlot(totalWeight(best))) : best[0];
  }

  #best(/** @type {Account[]} */ accounts) {
    const { strategy } = this.#spec();
    const calls = (name) => this.#load.calls(name);
    return bestOf(accounts, { strategy, calls, money: (account) => this.money(account) });
  }
}
