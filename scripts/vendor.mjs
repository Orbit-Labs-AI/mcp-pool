#!/usr/bin/env node
// Rebuilds vendor/pi-mcp.mjs: a single-file ESM bundle of the pinned @earendil-works/pi-mcp
// release, so the plugin runs without node_modules in every agent host.
// Usage: node scripts/vendor.mjs   (needs npm and network access; works in a temporary directory)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PI_MCP_VERSION = "1.11.0";
const ESBUILD_VERSION = "0.28.2";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTFILE = join(ROOT, "vendor", "pi-mcp.mjs");

// The exact API surface mcp-pool uses. Everything else is tree-shaken away.
const ENTRY = `export {
  JSON_RPC_ERROR_CODES,
  LATEST_PROTOCOL_VERSION,
  McpAuthRequiredError,
  McpClient,
  McpConnectionClosedError,
  McpError,
  McpHttpError,
  McpSessionExpiredError,
  McpTimeoutError,
  SUPPORTED_PROTOCOL_VERSIONS,
  StreamableHttpTransport,
  mcpNamespace,
} from "@earendil-works/pi-mcp";
export {
  McpOAuthAuthorizationRequiredError,
  McpRefreshLockBusyError,
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from "@earendil-works/pi-mcp/oauth";
`;

// The marker is assembled so that tools do not mistake this script itself for generated code.
const GENERATED_MARKER = ["@", "generated"].join("");
const BANNER = [
  "// @ts-nocheck",
  `// ${GENERATED_MARKER} by scripts/vendor.mjs: rebuild it with that script instead of changing it here.`,
  `// Bundled from @earendil-works/pi-mcp@${PI_MCP_VERSION} (MIT, Copyright (c) 2026 Earendil Inc.,`,
  "// https://github.com/earendil-works/pi/tree/main/packages/mcp), which includes code derived from",
  "// the MCP TypeScript SDK (MIT, Copyright (c) 2024 Anthropic, PBC). See vendor/THIRD_PARTY_NOTICES.md.",
].join("\n");

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
}

function main() {
  const work = mkdtempSync(join(tmpdir(), "mcp-pool-vendor-"));
  try {
    const manifest = {
      name: "mcp-pool-vendor",
      private: true,
      type: "module",
      dependencies: { "@earendil-works/pi-mcp": PI_MCP_VERSION, esbuild: ESBUILD_VERSION },
    };
    writeFileSync(join(work, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(work, "entry.mjs"), ENTRY);
    run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error"], work);
    run(
      join(work, "node_modules", ".bin", "esbuild"),
      [
        "entry.mjs",
        "--bundle",
        "--platform=node",
        "--format=esm",
        "--target=node22",
        "--legal-comments=eof",
        `--banner:js=${BANNER}`,
        `--outfile=${OUTFILE}`,
      ],
      work,
    );
    const size = readFileSync(OUTFILE).length;
    process.stdout.write(`Wrote ${OUTFILE} (${size} bytes) from @earendil-works/pi-mcp@${PI_MCP_VERSION}.\n`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main();
