import { execFile } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { tempDir, writeFiles } from "./files.mjs";
import { ROOT } from "./home.mjs";
import { localModel } from "./model.mjs";

export const piProgram = join(ROOT, "node_modules", ".bin", "pi");

/** Pi uses only these settings, local test services and a temporary home. */
export async function piSandbox(t, { respond, programs = {} } = {}) {
  const root = tempDir(t, "mcp-pool-pi-");
  const cwd = join(root, "project");
  const bin = join(root, "bin");
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    SHELL: "/bin/sh",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    LANG: "en_US.UTF-8",
    PI_CODING_AGENT_DIR: join(root, "agent"),
    MCP_POOL_HOME: join(root, "mcp"),
    PI_OFFLINE: "1",
    NODE_OPTIONS: `--import=${new URL("./guard.mjs", import.meta.url).href}`,
  };
  for (const dir of [cwd, bin, env.HOME, env.TMPDIR, env.MCP_POOL_HOME]) mkdirSync(dir);
  writeFiles(env.PI_CODING_AGENT_DIR, {
    "settings.json": {
      theme: "dark",
      quietStartup: true,
      radiusIntroShown: true,
      enableInstallTelemetry: false,
      enableAnalytics: false,
      defaultProjectTrust: "never",
      cacheWarming: "off",
      retry: { enabled: false },
      compaction: { enabled: false },
    },
    "models.json": { providers: { loopback: await localModel(t, respond) } },
  });
  writeFiles(bin, programs);
  for (const name of Object.keys(programs)) chmodSync(join(bin, name), 0o755);
  const cli = (args) => {
    const running = promisify(execFile)(process.execPath, [piProgram, ...args], { cwd, env, timeout: 30_000 });
    running.child.stdin.end();
    return running;
  };
  return { env, cwd, cli };
}
