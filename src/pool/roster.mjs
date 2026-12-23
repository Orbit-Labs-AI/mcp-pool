import { credentialOf } from "../accounts/credential.mjs";
import { revisionOf } from "../base/files.mjs";
import { findAccount } from "../store/spec.mjs";

/** @import { Account, RosterParts } from "./types.d.mts" */

// Providers refuse valid credentials too, during an outage of their sign-in, and an account that takes no calls would never
// find out that it is over.
const REFUSAL_LASTS_MS = 60 * 60_000;

export class Roster {
  #spec;
  #signIns;
  #statistics;
  #seen;

  constructor(/** @type {RosterParts} */ { spec, signIns, statistics }) {
    this.#spec = spec;
    this.#signIns = signIns;
    this.#statistics = statistics;
    this.#seen = revisionOf(signIns.files.authPath);
  }

  get accounts() {
    return this.#spec().accounts;
  }

  find(name) {
    return /** @type {Account | undefined} */ (findAccount(this.accounts, name));
  }

  credential(account) {
    return credentialOf(account, this.#spec(), this.#signIns);
  }

  isSignedIn(account) {
    return this.credential(account).works;
  }

  isRefused(account) {
    const stats = this.#statistics.of(account.name);
    if (!stats.needsAuth || Date.now() - (stats.lastFailureAt ?? 0) > REFUSAL_LASTS_MS) return false;
    return !this.credential(account).changedSince(stats);
  }

  isUsable(account) {
    return account.enabled && this.isSignedIn(account) && !this.isRefused(account);
  }

  get usable() {
    return this.accounts.filter((account) => this.isUsable(account));
  }

  restOf(account) {
    const { cooldownUntil = 0, cooldownReason } = this.#statistics.of(account.name);
    return { until: cooldownUntil, reason: cooldownReason };
  }

  /** The first to be back stands first. */
  candidates(asked = new Set()) {
    const now = Date.now();
    const usable = this.usable
      .filter(({ name }) => !asked.has(name))
      .map((account) => ({ account, ...this.restOf(account) }));
    const resting = usable.filter(({ until }) => until > now).sort((a, b) => a.until - b.until);
    const accountsOf = (entries) => entries.map(({ account }) => account);
    return {
      ready: accountsOf(usable.filter(({ until }) => until <= now)),
      resting: accountsOf(resting),
      interrupted: accountsOf(resting.filter(({ reason }) => reason === "transient")),
    };
  }

  // auth.json only says when to look: it changes with every token refresh of every account.
  takeUpSignIns() {
    const revision = revisionOf(this.#signIns.files.authPath);
    if (revision === this.#seen) return [];
    this.#seen = revision;
    const back = this.accounts.filter((account) => {
      const stats = this.#statistics.of(account.name);
      return stats.needsAuth && this.credential(account).changedSince(stats);
    });
    for (const { name } of back) this.#statistics.recovered(name);
    return back;
  }
}
