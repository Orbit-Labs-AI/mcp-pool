import { dirname } from "node:path";
import { ensureDir, readJson, revisionOf, toJson } from "./files.mjs";
import { lock, tryLock } from "./lock.mjs";
import { errorMessage } from "./redact.mjs";

const RETRY_AFTER_MS = [250, 1000, 5000];
const DEFAULTS = { staleMs: 10_000, flushWaitMs: 30_000, retryMs: 15, maxPending: 10_000 };

/** @import { QueueHealth } from "./types.d.mts" */

// Many processes update this file all the time. An update that finds it locked is answered from the file and this process's
// unsaved updates, and saved in the background: it neither holds up a tool call nor gets lost.
/** @template {object} T */
export class QueuedJson {
  #path;
  #parse;
  #options;
  #unsaved = /** @type {((state: T) => unknown)[]} */ ([]);
  #flushing = /** @type {Promise<void> | undefined} */ (undefined);
  #retryTimer;
  #retries = 0;
  #seen = /** @type {{ revision: string, state?: T }} */ ({ revision: "" });
  #health = /** @type {QueueHealth} */ ({ droppedUpdates: 0, recoveredCorruptState: 0, lastError: null });

  constructor(path, /** @type {{ parse: (file: any) => T } & Partial<typeof DEFAULTS>} */ { parse, ...options }) {
    this.#path = path;
    this.#parse = parse;
    this.#options = { ...DEFAULTS, ...options };
  }

  get path() {
    return this.#path;
  }

  get health() {
    return { pendingUpdates: this.#unsaved.length, ...this.#health };
  }

  /** To be read only: the file is parsed once per change. */
  get current() {
    const revision = this.#unsaved.length ? "" : revisionOf(this.#path);
    if (!revision || revision !== this.#seen.revision) this.#seen = { revision, state: this.#look() };
    return /** @type {T} */ (this.#seen.state);
  }

  /** Never fails for a file that is busy or cannot be written. @template R @param {(state: T) => R} edit @returns {R} */
  update(edit) {
    const saved = this.#save(this.#tryLock(), edit);
    if (saved) return saved.result;
    const result = edit(this.#look());
    this.#enqueue(edit);
    return result;
  }

  // Waits a moment for a busy lock first: for what two processes must not both take from one state.
  /** @template R @param {(state: T) => R} edit @param {number} waitMs @returns {Promise<R>} */
  async updateInTurn(edit, waitMs) {
    const saved = this.#save(await this.#lock(waitMs, 2), edit);
    return saved ? saved.result : this.update(edit);
  }

  async flush({ waitMs = this.#options.flushWaitMs } = {}) {
    await this.#flushing;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    await this.#saveQueue(waitMs);
    return this.#unsaved.length === 0;
  }

  #look() {
    let state;
    try {
      ({ state } = this.#read());
    } catch (error) {
      this.#health.lastError = errorMessage(error);
      state = this.#parse({});
    }
    this.#replay(state);
    return state;
  }

  /** Only JSON that does not parse is given up. A file that cannot be read right now still holds the history. */
  #read() {
    try {
      return { state: this.#parse(readJson(this.#path) ?? {}), corrupt: false };
    } catch (error) {
      if (error?.code) throw error;
      return { state: this.#parse({}), corrupt: true };
    }
  }

  #replay(state) {
    this.#unsaved = this.#unsaved.filter((edit) => {
      try {
        edit(state);
        return true;
      } catch {
        this.#health.droppedUpdates += 1;
        return false;
      }
    });
  }

  #tryLock() {
    try {
      ensureDir(dirname(this.#path));
      return tryLock(this.#path, { staleMs: this.#options.staleMs });
    } catch (error) {
      this.#health.lastError = errorMessage(error);
      return undefined;
    }
  }

  async #lock(waitMs, retryMs) {
    try {
      ensureDir(dirname(this.#path));
      return await lock(this.#path, { staleMs: this.#options.staleMs, waitMs, retryMs, keepFresh: false });
    } catch (error) {
      this.#health.lastError = errorMessage(error);
      return undefined;
    }
  }

  #save(handle, edit) {
    if (!handle) return undefined;
    try {
      const { state, corrupt } = this.#read();
      this.#replay(state);
      const result = edit?.(state);
      if (!handle.commitFile(this.#path, toJson(state))) {
        this.#health.lastError = "another process took over the state lock before saving";
        return undefined;
      }
      if (corrupt) this.#health.recoveredCorruptState += 1;
      this.#unsaved = [];
      this.#health.lastError = null;
      return { result };
    } catch (error) {
      this.#health.lastError = errorMessage(error);
      return undefined;
    } finally {
      handle.release();
    }
  }

  #enqueue(edit) {
    this.#unsaved.push(edit);
    const overflow = this.#unsaved.length - this.#options.maxPending;
    if (overflow > 0) {
      this.#unsaved.splice(0, overflow);
      this.#health.droppedUpdates += overflow;
    }
    this.#saveSoon();
  }

  #saveSoon() {
    if (this.#flushing || this.#retryTimer) return;
    this.#flushing = this.#saveQueue(this.#options.flushWaitMs).finally(() => {
      this.#flushing = undefined;
      if (this.#unsaved.length === 0) {
        this.#retries = 0;
        return;
      }
      const delay = RETRY_AFTER_MS[Math.min(this.#retries++, RETRY_AFTER_MS.length - 1)];
      this.#retryTimer = setTimeout(() => {
        this.#retryTimer = undefined;
        this.#saveSoon();
      }, delay).unref();
    });
  }

  async #saveQueue(waitMs) {
    if (this.#unsaved.length === 0) return;
    const handle = await this.#lock(waitMs, this.#options.retryMs);
    if (this.#unsaved.length === 0) handle?.release();
    else this.#save(handle);
  }
}
