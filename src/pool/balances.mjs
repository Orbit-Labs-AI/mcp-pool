import { providerOf } from "../providers/index.mjs";

/** @import { BalancesParts } from "./types.d.mts" */

export class Balances {
  #spec;
  #roster;
  #statistics;
  #running = false;

  constructor(/** @type {BalancesParts} */ { spec, roster, statistics }) {
    this.#spec = spec;
    this.#roster = roster;
    this.#statistics = statistics;
  }

  isKnown(account) {
    return providerOf(this.#spec().provider).balanceSource(account) !== undefined;
  }

  refreshSoon() {
    if (this.#running) return;
    const oldest = Date.now() - Math.max(60_000, this.#spec().balanceRefreshSeconds * 1000);
    const isDue = (account) =>
      this.isKnown(account) && (this.#statistics.of(account.name).remoteBalance?.fetchedAt ?? 0) <= oldest;
    if (!this.#roster.accounts.some((account) => isDue(account) && this.#roster.isUsable(account))) return;
    this.#running = true;
    void this.sync()
      .catch(() => undefined)
      .finally(() => {
        this.#running = false;
      });
  }

  async sync({ force = false } = {}) {
    const { name, provider: service, balanceRefreshSeconds: refreshSeconds } = this.#spec();
    const accounts = this.#roster.usable;
    const provider = providerOf(service);
    const told = await Promise.all(
      accounts.map(async (account) => {
        // What is spent while the answer is on its way stays counted on top of it.
        const { remoteBalance: previous, spend: spendAtRequest } = this.#statistics.of(account.name);
        const { bearer } = this.#roster.credential(account);
        const telemetry = await provider.telemetry({ account, bearer, previous, force, refreshSeconds });
        if (telemetry.remoteBalance || telemetry.teamInfo)
          this.#statistics.told(account.name, { ...telemetry, spendAtRequest });
        return { account: account.name, ...telemetry };
      }),
    );
    return {
      pool: name,
      checkedAccounts: accounts.length,
      balanceCount: told.filter(({ remoteBalance }) => remoteBalance).length,
      teamInfoCount: told.filter(({ teamInfo }) => teamInfo).length,
      errors: told.flatMap(({ account, errors }) => errors.map((error) => ({ account, error }))),
    };
  }
}
