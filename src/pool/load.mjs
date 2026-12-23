import { roundSpend } from "../base/amounts.mjs";

export class Load {
  #running = /** @type {Set<{ account: string, cost: number }>} */ (new Set());

  reserve(account, cost = 0) {
    const call = { account, cost };
    this.#running.add(call);
    return () => void this.#running.delete(call);
  }

  #of(account) {
    return [...this.#running].filter((call) => call.account === account);
  }

  calls(account) {
    return this.#of(account).length;
  }

  cost(account) {
    return roundSpend(this.#of(account).reduce((sum, { cost }) => sum + cost, 0));
  }
}
