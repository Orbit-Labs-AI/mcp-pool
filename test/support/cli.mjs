import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, tempDir, writeFiles } from "./files.mjs";
import { LAUNCHER } from "./home.mjs";

export const POOL_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run";
export const SIGN_IN_KEY = `mcp__exa|${POOL_URL}`;

/** The files of the mcp-pool that only Pi had, with one signed-in account. */
export const FORMER_INSTALL = {
  ".pi/agent/mcp-pool.json": {
    version: 1,
    pools: {
      exa: {
        url: POOL_URL,
        strategy: "least-spend",
        accounts: [{ name: "primary", authServer: "exa", enabled: true, weight: 1 }],
      },
    },
  },
  ".pi/agent/mcp-auth.json": {
    [SIGN_IN_KEY]: { serverUrl: POOL_URL, tokens: { access_token: "tok", refresh_token: "ref" } },
    "mcp__other|https://example.com/mcp": { tokens: { access_token: "keep" } },
  },
  ".pi/agent/mcp.json": {
    mcpServers: {
      exa: { command: "~/.pi/agent/bin/mcp-pool", args: ["serve", "exa"] },
      other: { url: "https://example.com/mcp" },
    },
  },
  ".pi/agent/bin/mcp-pool": "#!/bin/sh\n",
};

/** A person's home folder, thrown away after the test, in which the command line runs. */
export class UserHome {
  constructor(t, files = {}) {
    this.path = tempDir(t, "mcp-pool-home-");
    this.write(files);
  }

  file(name) {
    return join(this.path, name);
  }

  has(name) {
    return existsSync(this.file(name));
  }

  read(name) {
    return readFileSync(this.file(name), "utf8");
  }

  json(name) {
    return readJson(this.file(name));
  }

  write(files) {
    writeFiles(this.path, files);
  }

  /** The folder of config.json, auth.json and state.json. */
  get data() {
    return this.file(".config/mcp-pool");
  }

  /** The installed copy. */
  get plugin() {
    return this.file(".agents/plugins/mcp-pool");
  }

  /** Puts a program on PATH that notes how it was called, and returns what it noted. */
  program(name, { folder = "programs", script = "" } = {}) {
    const log = this.file(`${name}.log`);
    this.write({ [`${folder}/${name}`]: `#!/bin/sh\necho "$@" >> "${log}"\n${script}\n` });
    chmodSync(this.file(`${folder}/${name}`), 0o755);
    writeFileSync(log, "");
    return () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  }

  /** This person's shell. */
  get #shell() {
    return {
      cwd: this.path,
      env: {
        HOME: this.path,
        PATH: `${this.file("programs")}:/usr/bin:/bin`,
        MCP_POOL_NODE: process.execPath,
        MCP_POOL_HOME: this.data,
        PI_OFFLINE: "1",
        TMPDIR: this.path,
      },
    };
  }

  /** Runs `mcp-pool` with these words. */
  run(args, { command = LAUNCHER } = {}) {
    const { status, stdout, stderr } = spawnSync(command, args, { ...this.#shell, encoding: "utf8" });
    return { status, output: `${stdout}${stderr}` };
  }

  /** As run(), for a command that talks to a server of the test: this process has to answer meanwhile. */
  async runWithServer(args, { command = LAUNCHER } = {}) {
    const child = spawn(command, args, { ...this.#shell, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    const status = await new Promise((resolve) => child.on("close", resolve));
    return { status, output };
  }
}
