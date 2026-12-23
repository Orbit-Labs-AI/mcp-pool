import { signInThroughBrowser } from "../accounts/browser-sign-in.mjs";
import { credentialOf } from "../accounts/credential.mjs";
import { TokenSource } from "../accounts/token-source.mjs";
import { poolHome } from "../base/paths.mjs";
import { errorMessage } from "../base/redact.mjs";
import { AccountPool } from "../pool/account-pool.mjs";
import { PoolConfig } from "../store/config.mjs";
import { SignInStore } from "../store/sign-ins.mjs";
import { findAccount, UnknownPoolError } from "../store/spec.mjs";
import { Statistics } from "../store/statistics.mjs";

/** @import { Account, KeySource, PoolSpec, SignInOptions, Which } from "./types.d.mts" */

const cancelled = (signal) =>
  new Promise((_, reject) => {
    const giveUp = () => reject(new Error("Sign-in cancelled"));
    if (signal?.aborted) giveUp();
    signal?.addEventListener("abort", giveUp, { once: true });
  });

/** Everything returns data. The words are up to whoever asked. */
export class PoolAdmin {
  #home;
  #config;
  #signIns;
  #statistics;

  constructor(home = poolHome()) {
    this.#home = home;
    this.#config = new PoolConfig(home);
    this.#signIns = SignInStore.in(home);
    this.#statistics = new Statistics(home);
  }

  get poolNames() {
    return this.#config.poolNames;
  }

  accountNames(pool) {
    return this.#config.pool(pool).accounts.map(({ name }) => name);
  }

  async setStrategy(pool, strategy) {
    return { pool, strategy: await this.#config.setStrategy(pool, strategy) };
  }

  async setWeight(pool, name, weight) {
    const { name: account } = await this.#config.changeAccount(pool, name, { weight });
    return { pool, account, weight };
  }

  async setBudget(pool, name, budget) {
    const { name: account } = await this.#config.changeAccount(pool, name, { budget });
    return { pool, account, budget, provider: this.#config.pool(pool).provider };
  }

  async setSpend(pool, name, amount) {
    const { spec, account } = this.#find(pool, name);
    const spend = this.#statistics.pool(pool).calibrate(account.name, amount);
    await this.#statistics.saved();
    return { pool, account: account.name, provider: spec.provider, ...spend };
  }

  async setEnabled(pool, name, enabled) {
    const { name: account } = await this.#config.changeAccount(pool, name, { enabled });
    if (enabled) await this.#recover(pool, account);
    return { pool, account, enabled };
  }

  async addKey(pool, name, /** @type {KeySource} */ { variable, service, mode, weight }) {
    const { name: account } = await this.#config.addAccount(pool, name, {
      authType: "api-key",
      apiKeyEnv: variable,
      keychainService: service,
      ...(mode ? { apiKeyMode: mode } : {}),
      ...(weight ? { weight } : {}),
    });
    return { pool, account, source: variable ? `env:${variable}` : `keychain:${service}` };
  }

  async signOut(pool, name) {
    const { spec, account } = this.#find(pool, name);
    const wasSignedIn = await credentialOf(account, spec, this.#signIns).forget();
    return { pool, account: account.name, wasSignedIn };
  }

  /** One added later under its name is another account. */
  async remove(pool, name) {
    const { account } = await this.signOut(pool, name);
    await this.#config.removeAccount(pool, account);
    this.#statistics.pool(pool).forget(account);
    await this.#statistics.saved();
    return { pool, account };
  }

  async resetStatistics(pool) {
    const [name] = pool ? this.#pools(pool) : [];
    this.#statistics.reset(name);
    await this.#statistics.saved();
    return { pool };
  }

  /** @param {{ pool?: string, sync?: boolean }} [look] */
  async status({ pool, sync = false } = {}) {
    const { seen, problems } = await this.#look(pool, async (opened) => {
      const synced = sync ? await opened.syncBalances() : undefined;
      return { status: opened.status(), synced };
    });
    return {
      pools: seen.map(({ status }) => status),
      synced: seen.flatMap(({ synced }) => synced ?? []),
      problems,
    };
  }

  /** All at once: each account has a connection of its own. @param {Which} [which] */
  async test({ pool, account } = {}) {
    if (account) this.#find(pool, account);
    const { seen: tested, problems } = await this.#look(pool, async (opened) => {
      const { accounts } = opened.status();
      const chosen = account ? [findAccount(accounts, account)] : accounts;
      return { pool: opened.name, accounts: await Promise.all(chosen.map((entry) => probe(opened, entry))) };
    });
    return { tested, problems };
  }

  /** Each account once: the pool goes on without it, unnoticed for days. */
  async lostSignIns() {
    const { seen } = await this.#look(undefined, async (opened) =>
      opened
        .status()
        .accounts.filter((account) => account.enabled && account.authType === "oauth" && account.requests > 0)
        .filter((account) => !account.eligible && opened.noticeSignedOut(account.name))
        .map((account) => ({ pool: opened.name, account: account.name })),
    );
    return seen.flat();
  }

  /** Signed out, or refused by the provider. */
  accountsToSignIn(pool, { all = false } = {}) {
    return this.#pools(pool).flatMap((name) => {
      const spec = this.#config.pool(name);
      const statistics = this.#statistics.pool(name);
      const isFine = (account) =>
        credentialOf(account, spec, this.#signIns).works && !statistics.of(account.name).needsAuth;
      return spec.accounts
        .filter((account) => account.enabled && account.authType === "oauth" && (all || !isFine(account)))
        .map((account) => ({ pool: name, account: account.name }));
    });
  }

  nextToSignIn(pool) {
    const [first] = this.accountsToSignIn(pool);
    if (first) return first.account;
    const { accounts } = this.#config.pool(pool);
    if (!findAccount(accounts, "primary")) return "primary";
    let number = 2;
    while (findAccount(accounts, `account-${number}`)) number += 1;
    return `account-${number}`;
  }

  // A sign-in that still stands is only renewed, for which nobody has to open a browser, unless `force` replaces it. Until the
  // new one is finished nothing changes.
  async signIn(pool, name, /** @type {SignInOptions} */ { force = false, callbackPort, signal, prompt }) {
    const spec = this.#config.pool(pool);
    const known = findAccount(spec.accounts, name);
    const account = known ?? this.#config.planned(pool, name);
    if (account.authType !== "oauth") throw new Error("An API-key account cannot sign in through OAuth.");
    if (account.sharedSignInWith)
      throw new Error(`Account shares its sign-in with ${account.sharedSignInWith}; rename it first.`);
    const { authServer } = account;
    const tokens = new TokenSource({
      store: this.#signIns,
      authServer,
      serverUrl: spec.url,
      oauthSettings: spec.oauth,
    });
    const renewed = !force && Boolean(await Promise.race([tokens.renew(), cancelled(signal)]));
    if (!renewed) {
      const others = spec.accounts.filter(
        (other) => other.name !== account.name && credentialOf(other, spec, this.#signIns).works,
      );
      const state = await signInThroughBrowser({
        pool,
        account: account.name,
        serverUrl: spec.url,
        oauthSettings: spec.oauth,
        callbackPort,
        signal,
        prompt: {
          approve: (url, callbackUrl) =>
            prompt.approve({ url, callbackUrl, others: others.map((other) => other.name) }),
          redirected: prompt.redirected?.bind(prompt),
        },
      });
      // Before it is stored: refused when another account, added meanwhile, already keeps its sign-in there.
      if (!known) await this.#config.addAccount(pool, account.name);
      await this.#signIns.replace(authServer, spec.url, state);
    }
    await this.#recover(pool, account.name);
    return { pool, account: account.name, renewed, ...this.#identity(spec, account) };
  }

  #identity(/** @type {PoolSpec} */ spec, /** @type {Account} */ account) {
    const identityOf = (one) => /** @type {any} */ (credentialOf(one, spec, this.#signIns).identity);
    const { sub, teamId, identityKey } = identityOf(account);
    const same = spec.accounts.find(
      (other) => identityKey && other.name !== account.name && identityOf(other).identityKey === identityKey,
    );
    return { sub, teamId, duplicateOf: same?.name };
  }

  async #recover(pool, account) {
    this.#statistics.pool(pool).recovered(account);
    await this.#statistics.saved();
  }

  #pools(name) {
    const { poolNames } = this;
    if (!name) return poolNames;
    if (!poolNames.includes(name)) throw new UnknownPoolError(name, poolNames);
    return [name];
  }

  #find(pool, name) {
    const spec = this.#config.pool(pool);
    const account = findAccount(spec.accounts, name);
    if (!account) throw new Error(`Account "${name}" not found in pool "${pool}".`);
    return { spec, account };
  }

  // Opens one pool, or all of them side by side. One that does not load hides neither the others nor its own reason.
  /** @template R @param {string | undefined} name @param {(pool: AccountPool) => Promise<R>} use */
  async #look(name, use) {
    const problems = /** @type {string[]} */ ([]);
    const looks = this.#pools(name).map(async (pool) => {
      let opened;
      try {
        opened = new AccountPool({ name: pool, home: this.#home });
        return [await use(opened)];
      } catch (error) {
        problems.push(`${pool}: ${errorMessage(error)}`);
        return [];
      } finally {
        await opened?.close();
      }
    });
    return { seen: (await Promise.all(looks)).flat(1), problems };
  }
}

async function probe(/** @type {AccountPool} */ pool, { name, enabled, authenticated, sub, duplicateOf }) {
  if (!enabled) return { name, skipped: "disabled" };
  if (!authenticated) return { name, skipped: "not signed in" };
  const startedAt = Date.now();
  try {
    const { length: tools } = await pool.reach(name);
    return { name, ms: Date.now() - startedAt, tools, sub, duplicateOf };
  } catch (error) {
    return { name, error: errorMessage(error) };
  }
}
