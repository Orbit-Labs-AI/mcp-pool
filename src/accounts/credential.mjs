import { providerOf } from "../providers/index.mjs";
import { accountKey, readableKey } from "../store/api-keys.mjs";
import { digestOf } from "../store/sign-ins.mjs";
import { identityOf, isSignedIn } from "./claims.mjs";
import { TokenSource } from "./token-source.mjs";

/** @import { Account, AccountStats, PoolSpec, SignInStore } from "./types.d.mts" */

/** How an account proves who it is. Everything that differs between a sign-in and an API key is behind this. */
class Credential {
  constructor(/** @type {Account} */ account, /** @type {PoolSpec} */ spec) {
    this.account = account;
    this.spec = spec;
  }

  /** Names the credentials without holding them. @returns {string} */
  digest() {
    throw new Error("Each kind of credential names itself.");
  }

  changedSince(/** @type {Partial<AccountStats>} */ stats) {
    return this.digest() !== stats.authDigestAtFailure;
  }
}

class OAuthSignIn extends Credential {
  kind = "sign-in";
  #store;

  constructor(/** @type {Account} */ account, /** @type {PoolSpec} */ spec, /** @type {SignInStore} */ store) {
    super(account, spec);
    this.#store = store;
  }

  get #state() {
    return this.#store.find(this.account.authServer, this.spec.url).state;
  }

  get works() {
    return isSignedIn(this.#state);
  }

  get identity() {
    return identityOf(this.#state);
  }

  get bearer() {
    return this.#state?.tokens?.access_token;
  }

  digest() {
    const { tokens, tokensExpireAt = null } = this.#state ?? {};
    const { access_token: access = null, refresh_token: refresh = null } = tokens ?? {};
    return digestOf(JSON.stringify({ access, refresh, tokensExpireAt }));
  }

  changedSince(stats) {
    if (!stats.authTokenDigestAtFailure) return super.changedSince(stats);
    // A refresh that the refusal set off changes what is stored, but not the token that was refused: with the whole
    // record compared, the account came back and failed again at every call.
    return digestOf(this.bearer ?? "") !== stats.authTokenDigestAtFailure;
  }

  transport() {
    const { url, oauth } = this.spec;
    const source = { store: this.#store, authServer: this.account.authServer, serverUrl: url, oauthSettings: oauth };
    return { url, authProvider: new TokenSource(source) };
  }

  async forget() {
    return !this.account.sharedSignInWith && this.#store.remove(this.account.authServer, this.spec.url);
  }
}

class ApiKey extends Credential {
  kind = "api-key";
  identity = {};

  get works() {
    return Boolean(this.bearer);
  }

  get bearer() {
    return readableKey(this.account);
  }

  digest() {
    return digestOf(JSON.stringify({ key: this.bearer ?? null }));
  }

  transport() {
    const { account } = this;
    const usual = providerOf(this.spec.provider).apiKey;
    const key = accountKey(account, { fresh: true });
    const url = new URL(this.spec.url);
    const mode = account.apiKeyMode || usual.mode;
    if (mode === "query") {
      url.searchParams.set(account.apiKeyQueryParam || usual.queryParam, key);
      return { url: url.href, headers: {} };
    }
    const header = mode === "header" ? account.apiKeyHeader || usual.header : "Authorization";
    const value = header.toLowerCase() === "authorization" ? `Bearer ${key}` : key;
    return { url: url.href, headers: { [header]: value } };
  }

  /** The key stays where the user keeps it. */
  async forget() {
    return false;
  }
}

/** @param {Account} account @param {PoolSpec} spec @param {SignInStore} store */
export const credentialOf = (account, spec, store) =>
  account.authType === "api-key" ? new ApiKey(account, spec) : new OAuthSignIn(account, spec, store);
