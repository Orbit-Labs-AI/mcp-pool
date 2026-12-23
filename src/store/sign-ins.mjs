import { createHash } from "node:crypto";
import { join } from "node:path";
import { revisionOf } from "../base/files.mjs";
import { poolFiles, poolHome } from "../base/paths.mjs";
import { rememberSecret } from "../base/redact.mjs";
import { SharedJson } from "../base/shared-json.mjs";
import { withRefreshLock } from "./refresh-lock.mjs";
import { signInNamespace } from "./spec.mjs";

/** @import { SignInFile, SignInFiles } from "./types.d.mts" */

const LOCK = { staleMs: 10_000, waitMs: 10_000, retryMs: 20, keepFresh: false };

/** Names a secret without holding it. Processes of several releases compare these in state.json: keep the formula. */
export const digestOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const tokensDigest = (state) => digestOf(JSON.stringify(state?.tokens ?? null));

/** What a sign-in belongs to: the query of a pool's URL only says which of the server's tools to offer. */
function serverOf(url) {
  const { origin, pathname } = URL.parse(url) ?? {};
  return origin && `${origin}${pathname?.replace(/\/$/, "")}`;
}

function keysOf(states, authServer, serverUrl) {
  const prefix = `${signInNamespace(authServer)}|`;
  const server = serverOf(serverUrl);
  return Object.keys(states).filter((key) => key.startsWith(prefix) && serverOf(key.slice(prefix.length)) === server);
}

/** One sign-in, as the MCP client's OAuth code reads and writes it. */
class SignInRecord {
  #store;
  #key;
  #refreshedFrom;
  #refreshing = false;

  constructor(store, key) {
    this.#store = store;
    this.#key = key;
  }

  /** From the file or not at all: another process may have spent the refresh token that was read before. */
  load() {
    const state = this.#store.read()[this.#key];
    if (this.#refreshing) {
      const digest = tokensDigest(state);
      this.#refreshedFrom ??= digest;
      // Discovery can outlast a new login. Never spend a token whose replacement we cannot save.
      if (digest !== this.#refreshedFrom) return undefined;
    }
    return state;
  }

  async save(state) {
    const saved = await this.#store.change((states) => {
      // Signed out, or in again, while the refresh ran: its tokens must not bring the old sign-in back.
      if (this.#refreshedFrom && tokensDigest(states[this.#key]) !== this.#refreshedFrom) return;
      states[this.#key] = state;
      return true;
    });
    // A failed commit must still allow a retry against the original tokens.
    if (saved && this.#refreshing) this.#refreshedFrom = tokensDigest(state);
  }

  withRefreshLock(refresh) {
    return this.#store.withRefreshLock(this.#key, async () => {
      this.#refreshing = true;
      try {
        return await refresh();
      } finally {
        this.#refreshing = false;
        this.#refreshedFrom = undefined;
      }
    });
  }
}

/** auth.json: the OAuth sign-ins of every account, by "<namespace of the account>|<URL of the server>". */
export class SignInStore {
  #file;
  #locks;
  #seen = { revision: "", states: /** @type {SignInFile} */ ({}) };

  constructor(/** @type {SignInFiles} */ { authPath, lockDir }) {
    // Through to the disk: a crash soon after a refresh must not bring the spent refresh token back.
    this.#file = /** @type {SharedJson<SignInFile>} */ (new SharedJson(authPath, { lock: LOCK, durable: true }));
    this.#locks = lockDir;
  }

  static in(home = poolHome()) {
    const { auth, locks } = poolFiles(home);
    return new SignInStore({ authPath: auth, lockDir: locks });
  }

  get files() {
    return { authPath: this.#file.path, lockDir: this.#locks };
  }

  read() {
    const states = this.#file.read();
    for (const state of Object.values(states)) {
      rememberSecret(state?.tokens?.access_token);
      rememberSecret(state?.tokens?.refresh_token);
    }
    return states;
  }

  /** To be read only. While the file cannot be read, nobody is signed out: what was read last still holds. */
  get states() {
    const revision = revisionOf(this.#file.path);
    if (!revision) return {};
    if (revision !== this.#seen.revision) {
      try {
        this.#seen = { revision, states: this.read() };
      } catch {
        return this.#seen.states;
      }
    }
    return this.#seen.states;
  }

  /** @template R @param {(states: SignInFile) => R} edit */
  change(edit) {
    return this.#file.change(edit);
  }

  withRefreshLock(key, refresh) {
    return withRefreshLock(join(this.#locks, `refresh-${digestOf(key)}`), refresh);
  }

  key(authServer, serverUrl) {
    return `${signInNamespace(authServer)}|${new URL(serverUrl).href}`;
  }

  // The sign-in made for this very URL, else the newest with the same server. That one stays under its own URL, by which the
  // provider may know the client that signed in.
  find(authServer, serverUrl) {
    const { states } = this;
    const exact = this.key(authServer, serverUrl);
    const newest = keysOf(states, authServer, serverUrl)
      .filter((key) => states[key]?.tokens)
      .sort((a, b) => (states[b]?.tokensExpireAt ?? 0) - (states[a]?.tokensExpireAt ?? 0))[0];
    const key = states[exact]?.tokens ? exact : (newest ?? exact);
    return { url: key.slice(signInNamespace(authServer).length + 1), state: states[key] };
  }

  tokens(authServer, serverUrl) {
    return this.find(authServer, serverUrl).state?.tokens;
  }

  record(authServer, serverUrl) {
    return new SignInRecord(this, this.key(authServer, serverUrl));
  }

  replace(authServer, serverUrl, state) {
    return this.change((states) => {
      for (const key of keysOf(states, authServer, serverUrl)) delete states[key];
      states[this.key(authServer, serverUrl)] = state;
    });
  }

  /** An older one left behind would count again. */
  remove(authServer, serverUrl) {
    return this.change((states) => {
      const keys = keysOf(states, authServer, serverUrl);
      for (const key of keys) delete states[key];
      return keys.length > 0;
    });
  }

  // `overwrite` also replaces an older one, whose refresh token is spent.
  take(entries, { overwrite = false } = {}) {
    const renewedAt = (state) => (state?.tokens ? (state.tokensExpireAt ?? 0) : -1);
    return this.change((states) => {
      const taken = Object.entries(entries).filter(
        ([key, state]) => !(key in states) || (overwrite && renewedAt(state) > renewedAt(states[key])),
      );
      Object.assign(states, Object.fromEntries(taken));
      return taken.length;
    });
  }
}
