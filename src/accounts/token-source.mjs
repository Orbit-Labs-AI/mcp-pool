import { McpOAuthAuthorizationRequiredError } from "../../vendor/pi-mcp.mjs";
import { digestOf } from "../store/sign-ins.mjs";
import { refreshApart, refreshHere } from "./refresh-process.mjs";

/** @import { RefreshResult, TokenSourceOptions, UnderWay } from "./types.d.mts" */

/** An access token this close to its end is replaced before a request uses it. */
const REPLACE_BEFORE_MS = 30_000;
/** How long a request waits for a refresh. Then its call goes to another account; the refresh goes on. */
const WAIT_MS = 10_000;
const TOO_LATE = /** @type {RefreshResult} */ ({ outcome: "failed", reason: "the provider has not answered yet" });

// Shared by all connections: a request that gave up closes its connection, and the next one would start over.
const underWay = /** @type {Map<string, UnderWay>} */ (new Map());

/** The provider could not be asked for new tokens, or did not answer. The account is still signed in. */
export class TokenRefreshError extends Error {
  name = "TokenRefreshError";

  constructor(reason) {
    super(`Could not refresh the sign-in: ${reason}`);
  }
}

export class TokenSource {
  #store;
  #authServer;
  #serverUrl;
  #settings;
  #waitMs;

  constructor(
    /** @type {TokenSourceOptions} */ { store, authServer, serverUrl, oauthSettings = {}, waitMs = WAIT_MS },
  ) {
    this.#store = store;
    this.#authServer = authServer;
    this.#serverUrl = serverUrl;
    this.#settings = oauthSettings;
    this.#waitMs = waitMs;
  }

  get #signIn() {
    return this.#store.find(this.#authServer, this.#serverUrl).state ?? {};
  }

  get #name() {
    return `${this.#store.files.authPath}|${this.#store.key(this.#authServer, this.#serverUrl)}`;
  }

  async token() {
    if (underWay.has(this.#name)) await this.#result().catch(() => undefined);
    const { tokens, tokensExpireAt = Infinity } = this.#signIn;
    if (tokens?.refresh_token && tokensExpireAt - REPLACE_BEFORE_MS <= Date.now()) {
      await this.#refresh(tokens.access_token).catch((error) => {
        // The last seconds of a token are still good.
        if (tokensExpireAt <= Date.now()) throw error;
      });
    }
    return this.#signIn.tokens?.access_token;
  }

  async onUnauthorized({ token, response }) {
    const { tokens } = this.#signIn;
    if (tokens?.access_token !== token) return; // Replaced since the request went out.
    if (!tokens?.refresh_token) throw new McpOAuthAuthorizationRequiredError();
    await this.#refresh(token, response.headers.get("www-authenticate"));
  }

  async renew() {
    const { tokens } = this.#signIn;
    if (!tokens?.refresh_token) return false;
    return this.#refresh(tokens.access_token).then(
      () => true,
      () => false,
    );
  }

  async #refresh(token, challenge = null) {
    if (!underWay.has(this.#name)) this.#start(token, challenge);
    const { outcome, reason } = await this.#result();
    if (outcome === "failed" && reason) throw new TokenRefreshError(reason);
    if (outcome !== "refreshed") throw new McpOAuthAuthorizationRequiredError();
  }

  #start(token, challenge) {
    const name = this.#name;
    const job = {
      ...this.#store.files,
      authServer: this.#authServer,
      // The URL it signed in with, by which the provider may know the client.
      serverUrl: this.#store.find(this.#authServer, this.#serverUrl).url,
      oauthSettings: this.#settings,
      token: token ? digestOf(token) : null,
      challenge,
    };
    const result = refreshApart(job)
      .then((outcome) => outcome ?? refreshHere(job))
      .finally(() => underWay.delete(name));
    underWay.set(name, { result, waitUntil: Date.now() + this.#waitMs });
  }

  #result() {
    const refresh = underWay.get(this.#name);
    if (!refresh) throw new Error("No refresh is under way.");
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, Math.max(0, refresh.waitUntil - Date.now()), TOO_LATE);
    });
    return Promise.race([refresh.result, late]).finally(() => clearTimeout(timer));
  }
}
