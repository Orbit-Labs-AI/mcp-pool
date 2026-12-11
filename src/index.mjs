#!/usr/bin/env node
// Entry point of the `mcp-pool` command; bin/mcp-pool finds Node.js and runs this file.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
  process.stderr.write(`mcp-pool needs Node.js 22.19 or newer; this is ${process.version} (${process.execPath}).\n`);
  process.exit(1);
}

const { runCli } = await import("./cli.mjs");
try {
  await runCli(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`mcp-pool error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
