import { revisionOf } from "../base/files.mjs";
import { errorMessage } from "../base/redact.mjs";
import { UnknownPoolError } from "../store/spec.mjs";

export class LiveSpec {
  #config;
  #name;
  #log;
  #seen;
  current;

  constructor(config, name, log) {
    this.#config = config;
    this.#name = name;
    this.#log = log;
    this.#seen = revisionOf(config.path);
    this.current = config.pool(name);
  }

  refresh() {
    const revision = revisionOf(this.#config.path);
    if (revision === this.#seen) return false;
    this.#seen = revision;
    try {
      this.current = this.#config.pool(this.#name);
    } catch (error) {
      if (!(error instanceof UnknownPoolError)) {
        this.#log(`Keeping the previous configuration: ${errorMessage(error)}`);
        return false;
      }
      // Unlike a file that does not parse for a moment: nobody may use its accounts any more.
      this.#log("The pool was removed from config.json; it takes no more calls.");
      this.current = { ...this.current, accounts: [] };
    }
    return true;
  }
}
