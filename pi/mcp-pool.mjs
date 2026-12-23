import { errorMessage } from "../src/base/redact.mjs";
import { IDENTITY } from "../src/identity.mjs";
import { PoolConfig } from "../src/store/config.mjs";
import { hostTimeoutSeconds } from "../src/store/spec.mjs";

const LOOK_FOR_LOST_SIGN_INS_MS = 3_000;
/** How long Pi waits at its end for a token refresh, whose answer would be lost with it. */
const LAST_REFRESH_MS = 3_000;

let loading;
const session = () => (loading ??= import("../src/pi/session.mjs"));

/** Returns what kept a pool from it: a broken config.json must not keep Pi from starting. */
function registerPools(pi) {
  const config = new PoolConfig();
  const problems = [];
  const attempt = (name, act) => {
    try {
      return act();
    } catch (error) {
      problems.push(`${name}: ${errorMessage(error)}`);
      return undefined;
    }
  };
  for (const name of attempt("config", () => config.poolNames) ?? []) {
    attempt(name, () => {
      const { timeoutSeconds, description, exposure } = config.pool(name);
      pi.registerMcpServer(name, {
        command: IDENTITY.launcher,
        args: ["serve", name],
        timeout: hostTimeoutSeconds(timeoutSeconds),
        description,
        ...(exposure ? { exposure } : {}),
      });
    });
  }
  return problems.length > 0 ? [`Not registered: ${problems.join("; ")}`] : [];
}

export default function mcpPoolExtension(pi) {
  const controller = new AbortController();
  const { signal } = controller;
  const notes = registerPools(pi);
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const look = async () => (await session()).noticeLostSignIns(ctx, signal);
    const timer = setTimeout(() => void look().catch(() => undefined), LOOK_FOR_LOST_SIGN_INS_MS).unref();
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  });
  pi.on("session_shutdown", async () => {
    controller.abort();
    await (await loading)?.refreshesSettled({ waitMs: LAST_REFRESH_MS });
  });
  pi.registerCommand("mcp-pool", {
    description: "Manage the multi-account MCP pools (Exa, Tavily): sign-in, status, strategy",
    // One that fails ends Pi's editor: config.json may not read, or an update may have replaced this package.
    getArgumentCompletions: (line) =>
      session()
        .then(({ completions }) => completions(line))
        .catch(() => null),
    handler: async (line, ctx) => (await session()).runCommand(line, ctx, { signal, notes }),
  });
}
