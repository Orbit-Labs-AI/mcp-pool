#!/usr/bin/env node
// The `mcp-pool` command. bin/mcp-pool finds Node.js and runs this file.
const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
  process.stderr.write(`mcp-pool needs Node.js 22.19 or newer; this is ${process.version} (${process.execPath}).\n`);
  process.exit(1);
}

const words = process.argv.slice(2);
/** Agents and servers wait for what these start, so nothing else is loaded for them. */
const started = {
  serve: words.length === 2 && (async () => (await import("./server/pool-server.mjs")).servePool(words[1])),
  "refresh-tokens": async () => (await import("./accounts/refresh-process.mjs")).runRefreshCommand(),
};
const run = started[words[0] ?? ""] || (async () => (await import("./cli/cli.mjs")).runCli(words));
try {
  await run();
} catch (error) {
  const { errorMessage } = await import("./base/redact.mjs");
  process.stderr.write(`mcp-pool error: ${errorMessage(error)}\n`);
  process.exit(1);
}
