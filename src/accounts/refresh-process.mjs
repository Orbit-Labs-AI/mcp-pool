// A refresh token is spent as soon as the provider answers. A process that ends before it saved the answer signs the
// account out for good, and hosts end their servers sooner than a refresh takes: Antigravity 0.35 s after it closed stdin,
// Claude Code 0.5 s after its first signal, a closed terminal at once. So no process a host can end refreshes.
import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { createMcpAuthProvider, McpOAuthAuthorizationRequiredError } from "../../vendor/pi-mcp.mjs";
import { errorMessage } from "../base/redact.mjs";
import { IDENTITY } from "../identity.mjs";
import { digestOf, SignInStore } from "../store/sign-ins.mjs";
import { OAUTH_CLIENT } from "./oauth-client.mjs";

/** @import { RefreshJob, RefreshResult } from "./types.d.mts" */

/** The command for one refresh. A server of an older release starts it too: job and result keep their form. */
export const REFRESH_COMMAND = "refresh-tokens";

const RETRY_PAUSE_MS = 300;
/** Giving up before a late answer costs the sign-in, and the MCP client gives up after 15 seconds by itself. */
const ANSWER_LIMIT_MS = 120_000;
/** New tokens exist nowhere else until they are saved. */
const SAVE_LIMIT_MS = 60_000;

function parseJson(json) {
  try {
    return JSON.parse(json) ?? {};
  } catch {
    return {};
  }
}

/** undici only says "fetch failed" and keeps the rest as the cause. */
const networkReason = (error) => errorMessage(error?.cause?.message || error?.cause?.code || error);

class TokenRequest {
  /** Why there are no new tokens, though the provider did not refuse the sign-in itself. */
  #reason;
  #answered = false;
  #job;
  #record;

  constructor(/** @type {SignInStore} */ store, /** @type {RefreshJob} */ job) {
    this.#job = job;
    this.#record = store.record(job.authServer, job.serverUrl);
  }

  async send(accessToken) {
    const { serverUrl, oauthSettings, challenge } = this.#job;
    const provider = createMcpAuthProvider({
      serverUrl,
      store: {
        load: () => this.#record.load(),
        save: (state) => this.#save(state),
        withRefreshLock: (refresh) => this.#record.withRefreshLock(refresh),
      },
      settings: () => oauthSettings,
      onChallenge: () => {},
      ...OAUTH_CLIENT,
    });
    const headers = challenge ? { "www-authenticate": challenge } : undefined;
    const response = new Response(null, { status: 401, headers });
    const fetching = (input, init) => this.#fetch(input, init);
    try {
      await provider.onUnauthorized({ token: accessToken, response, serverUrl: new URL(serverUrl), fetch: fetching });
      return undefined;
    } catch (error) {
      return error instanceof McpOAuthAuthorizationRequiredError ? this.#reason : errorMessage(error);
    }
  }

  async #fetch(input, init) {
    const asksForTokens = init?.body instanceof URLSearchParams;
    try {
      const signal = asksForTokens ? AbortSignal.timeout(ANSWER_LIMIT_MS) : init?.signal;
      const response = await fetch(input, { ...init, signal });
      this.#reason = response.ok ? undefined : `HTTP ${response.status}`;
      if (asksForTokens) await this.#read(response.clone());
      return response;
    } catch (error) {
      this.#reason = networkReason(error);
      throw error;
    }
  }

  /** Only one answer ends a sign-in: that this refresh token is no good. */
  async #read(response) {
    const { error, error_description: detail } = parseJson(await response.text());
    if (error === "invalid_grant") {
      this.#reason = undefined;
    } else if (typeof error === "string") {
      // The MCP client also deletes the tokens when the provider does not know who asks (invalid_client). That passes: the
      // provider looks our client document up on another site. As a failed request it costs nothing.
      throw new Error(detail ? `${error}: ${detail}` : error);
    } else {
      this.#answered = response.ok;
      this.#reason ??= "the provider's answer holds no tokens";
    }
  }

  async #save(state) {
    for (const end = Date.now() + SAVE_LIMIT_MS; ; await sleep(1_000)) {
      try {
        return await this.#record.save(state);
      } catch (error) {
        if (this.#answered && Date.now() <= end) continue;
        this.#reason = errorMessage(error);
        throw error;
      }
    }
  }
}

/** @param {RefreshJob} job @returns {Promise<RefreshResult>} */
export async function refreshHere(job) {
  const store = new SignInStore(job);
  const signIn = () => {
    const { tokens, tokensExpireAt } = store.find(job.authServer, job.serverUrl).state ?? {};
    return { tokens, tokensExpireAt };
  };
  const before = signIn();
  const accessToken = before.tokens?.access_token;
  // Otherwise another process refreshed, or signed the account out, since the server looked.
  if ((accessToken ? digestOf(accessToken) : null) === job.token) {
    let reason = await new TokenRequest(store, job).send(accessToken);
    if (reason) {
      // A dropped connection is usually back at once, and some providers repeat a lost answer only for a few seconds.
      await sleep(RETRY_PAUSE_MS);
      reason = await new TokenRequest(store, job).send(accessToken);
    }
    if (JSON.stringify(signIn()) === JSON.stringify(before)) return { outcome: "failed", reason };
  }
  return { outcome: signIn().tokens?.access_token ? "refreshed" : "signed-out" };
}

// Undefined when no process can run here. One that was killed is a failure: whoever ended it may end this process next, and
// it must not have asked for tokens by then.
/** @param {RefreshJob} job @returns {Promise<RefreshResult | undefined>} */
export function refreshApart(job) {
  return new Promise((resolve) => {
    // A session of its own: signals for the host's process group or its terminal do not reach it.
    const child = spawn(IDENTITY.launcher, [REFRESH_COMMAND], { detached: true, stdio: ["pipe", "pipe", "ignore"] });
    // Nor does this process stay for it.
    for (const handle of /** @type {any[]} */ ([child, child.stdin, child.stdout])) handle.unref();
    let output = "";
    child.on("error", () => resolve(undefined));
    child.on("close", (_code, signal) => {
      const result = parseJson(output);
      if (typeof result.outcome === "string") resolve(result);
      else resolve(signal ? { outcome: "failed", reason: `its process was ended (${signal})` } : undefined);
    });
    child.stdin.on("error", () => {
      // It ended before it read the job; "close" follows.
    });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.stdin.end(JSON.stringify(job));
  });
}

export async function runRefreshCommand() {
  // Told to end (a shutdown, `killall node`), it still finishes: the answer it waits for comes only once.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => {});
  const result = await refreshHere(JSON.parse(await text(process.stdin)));
  process.stdout.on("error", () => process.exit(0));
  process.stdout.write(JSON.stringify(result), () => process.exit(0));
}
