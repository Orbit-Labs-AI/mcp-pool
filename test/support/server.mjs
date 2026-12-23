import { spawn } from "node:child_process";
import { LAUNCHER } from "./home.mjs";

const CLIENT = { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } };

/** `mcp-pool serve <pool>` as an agent host runs it, spoken to line by line. */
export class ServerProcess {
  notifications = [];
  /** What it wrote to the host's log. */
  log = "";
  #child;
  #waiting = new Map();
  #ids = 0;

  constructor(home, { pool = "exa", command = LAUNCHER, args = ["serve", pool], env = {} } = {}) {
    this.#child = spawn(command, args, { env: { ...process.env, MCP_POOL_HOME: home, ...env }, stdio: "pipe" });
    this.exited = new Promise((resolve) => this.#child.on("exit", (code, signal) => resolve({ code, signal })));
    this.#child.stderr.setEncoding("utf8").on("data", (chunk) => (this.log += chunk));
    let text = "";
    this.#child.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (text + chunk).split("\n");
      text = lines.pop();
      for (const line of lines.filter(Boolean)) this.#receive(JSON.parse(line));
    });
  }

  /** Starts one for a test, which ends it. */
  static start(t, home, options) {
    const server = new ServerProcess(home, options);
    t.after(() => server.leave());
    return server;
  }

  #receive(message) {
    const resolve = this.#waiting.get(message.id);
    this.#waiting.delete(message.id);
    if (resolve) resolve(message);
    else this.notifications.push(message);
  }

  write(line) {
    this.#child.stdin.write(`${line}\n`);
  }

  notify(method, params) {
    this.write(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  request(method, params) {
    const id = ++this.#ids;
    const answer = new Promise((resolve) => this.#waiting.set(id, resolve));
    this.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return answer;
  }

  /** What a host does first. Returns the server's introduction. */
  async initialize() {
    const { result } = await this.request("initialize", CLIENT);
    this.notify("notifications/initialized");
    return result;
  }

  async call(name, args = {}) {
    const { result, error } = await this.request("tools/call", { name, arguments: args });
    if (error) throw new Error(error.message);
    return result;
  }

  kill(signal) {
    this.#child.kill(signal);
  }

  /** The host closes the pipe. */
  leave() {
    this.#child.stdin.end();
    return this.exited;
  }
}
