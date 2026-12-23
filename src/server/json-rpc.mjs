import { createInterface } from "node:readline";
import { JSON_RPC_ERROR_CODES, McpError } from "../../vendor/pi-mcp.mjs";
import { errorMessage, redactData, redactKnownSecrets, redactSecrets } from "../base/redact.mjs";

export class StdioRpc {
  #methods;
  #notifications;
  #running = /** @type {Map<string | number, AbortController>} */ (new Map());

  constructor({ methods, notifications }) {
    this.#methods = new Map(Object.entries(methods));
    this.#notifications = new Map(Object.entries(notifications));
  }

  listen(onLeave) {
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, onLeave);
    // A write to a pipe that the host closed would end the process at once, before its statistics are saved.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", onLeave);
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.on("line", (line) => line.trim() && this.#receive(line));
    lines.on("close", onLeave);
  }

  notify(method, params) {
    this.#send({ method, params });
  }

  cancel(id) {
    this.#running.get(id)?.abort();
  }

  cancelAll() {
    for (const id of this.#running.keys()) this.cancel(id);
  }

  #send(message) {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  }

  #receive(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      const failure = { code: JSON_RPC_ERROR_CODES.parseError, message: "Parse error: invalid JSON" };
      return this.#send({ id: null, error: failure });
    }
    if (typeof message?.method !== "string") return;
    if (message.id === undefined || message.id === null) this.#notifications.get(message.method)?.(message.params);
    else void this.#answer(message);
  }

  async #answer({ id, method, params }) {
    const run = this.#methods.get(method);
    const controller = new AbortController();
    this.#running.set(id, controller);
    try {
      if (!run) throw new McpError(JSON_RPC_ERROR_CODES.methodNotFound, `Unsupported method: ${method}`);
      const result = await run(params ?? {}, controller.signal);
      // Only errors get pattern matching: a retrieved page may discuss unrelated keys.
      this.#send({ id, result: redactData(result, result?.isError ? redactSecrets : redactKnownSecrets) });
    } catch (error) {
      // An upstream's error can quote the request's URL, with an API key in its query.
      const failure =
        error instanceof McpError
          ? { code: error.code, message: redactSecrets(error.message), data: redactData(error.data) }
          : { code: JSON_RPC_ERROR_CODES.internalError, message: errorMessage(error) };
      this.#send({ id, error: failure });
    } finally {
      this.#running.delete(id);
    }
  }
}
