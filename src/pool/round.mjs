/** @import { Account, Blame, CredentialMark, Failure } from "./types.d.mts" */

// What a refusal or a limit says about an account often shows only when others were asked too. Until the request is over,
// those wait here.
export class Round {
  asked = /** @type {Set<string>} */ (new Set());
  failures = /** @type {{ account: Account, failure: Failure }[]} */ ([]);
  #refusals = /** @type {{ account: Account, failure: Failure, mark: CredentialMark }[]} */ ([]);
  #limit = /** @type {{ account: Account, failure: Failure } | undefined} */ (undefined);
  #letIn = false;
  #blame;

  constructor(/** @type {Blame} */ blame) {
    this.#blame = blame;
  }

  letIn() {
    this.#letIn = true;
  }

  refused(account, failure, mark) {
    this.#refusals.push({ account, failure, mark });
  }

  // True for the limit of the site that the call was for: a second account got the very same, and a third would too.
  meetsLimitOfTarget(account, failure) {
    if (!failure.maybeTarget) {
      this.#blame(account, failure);
      return false;
    }
    if (this.#limit?.failure.message === failure.message) {
      this.#limit = undefined;
      return true;
    }
    this.#blameForLimit();
    this.#limit = { account, failure };
    return false;
  }

  get everyoneRefused() {
    return this.failures.length > 0 && this.#refusals.length === this.failures.length;
  }

  // A provider that let nobody in means none of the accounts: a firewall's block page or an outage of the sign-in meets
  // everyone. They only pause.
  settle() {
    this.#blameForLimit();
    for (const { account, failure, mark } of this.#refusals.splice(0)) {
      if (this.#letIn) this.#blame(account, failure, mark);
      else this.#blame(account, failure.passing());
    }
  }

  #blameForLimit() {
    if (this.#limit) this.#blame(this.#limit.account, this.#limit.failure);
    this.#limit = undefined;
  }
}
