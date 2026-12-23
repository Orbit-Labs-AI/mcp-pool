import { dirname } from "node:path";
import { ensureDir, readJson, toJson } from "./files.mjs";
import { lock } from "./lock.mjs";

/** @import { SharedJsonOptions } from "./types.d.mts" */

// Several processes change this file. Every change starts from the file as it is now, under its lock.
/** @template {object} T */
export class SharedJson {
  #lock;
  #parse;
  #durable;

  /** @param {string} path @param {SharedJsonOptions<T>} options */
  constructor(path, { lock: lockOptions, parse = (file) => file ?? {}, durable = false }) {
    this.path = path;
    this.#lock = lockOptions;
    this.#parse = parse;
    this.#durable = durable;
  }

  read() {
    return this.#parse(readJson(this.path));
  }

  /** `edit` changes the content in place. @template R @param {(content: T) => R} edit @returns {Promise<R>} */
  async change(edit) {
    ensureDir(dirname(this.path));
    const handle = await lock(this.path, this.#lock);
    try {
      const file = readJson(this.path);
      const before = JSON.stringify(file ?? {});
      const content = this.#parse(file);
      const result = edit(content);
      const saved =
        JSON.stringify(content) === before || handle.commitFile(this.path, toJson(content), { durable: this.#durable });
      if (!saved) throw new Error(`Another process took over the lock on ${this.path}; nothing was saved.`);
      return result;
    } finally {
      handle.release();
    }
  }
}
