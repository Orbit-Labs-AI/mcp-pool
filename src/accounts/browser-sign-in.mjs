import { spawn } from "node:child_process";
import {
  completeMcpSignIn,
  listenForLoopbackSignIn,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from "../../vendor/pi-mcp.mjs";
import { callbackPage } from "./callback-page.mjs";
import { OAUTH_CLIENT } from "./oauth-client.mjs";

/** @import { BrowserSignIn } from "./types.d.mts" */

export const isSshSession = () => Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT);

export function openBrowser(url) {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {
      // There is none: the URL was shown for use by hand.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** The sign-in listens on this address for authorization codes, which nobody else on the network may send or read. */
export function assertLoopbackCallback(callbackUrl) {
  if (callbackUrl === undefined) return;
  const url = URL.parse(String(callbackUrl));
  if (url?.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return;
  throw new Error(
    `oauth.callbackUrl must be http:// on 127.0.0.1, localhost or [::1]; got ${JSON.stringify(String(callbackUrl))}`,
  );
}

/** Keeps a sign-in under way in memory, so that whatever ends it leaves the stored one as it was. */
function draft() {
  let state;
  return {
    load: () => structuredClone(state),
    save: (next) => {
      state = structuredClone(next);
    },
    withRefreshLock: (run) => run(),
  };
}

/** @param {BrowserSignIn} request */
export async function signInThroughBrowser({ pool, account, serverUrl, oauthSettings, callbackPort, signal, prompt }) {
  assertLoopbackCallback(oauthSettings.callbackUrl);
  const store = draft();
  const settings = { ...oauthSettings, ...(callbackPort ? { callbackPort } : {}) };
  const { callback, redirectUrl } = await listenForLoopbackSignIn({
    serverUrl,
    store,
    settings,
    clientMetadataDocuments: OAUTH_CLIENT.clientMetadataDocuments,
    renderPage: (answer) => callbackPage(pool, account, answer),
  });
  try {
    const signIn = { serverUrl, store, settings, redirectUrl, signal, ...OAUTH_CLIENT };
    const authorization = await startMcpSignIn(signIn);
    prompt.approve(new URL(authorization.authorizationUrl).href, redirectUrl);
    const promptForRedirectUrl = prompt.redirected?.bind(prompt);
    const response = await waitForLoopbackSignIn({ callback, authorization, promptForRedirectUrl, signal });
    await completeMcpSignIn({ ...signIn, authorization, response });
    return store.load();
  } finally {
    await callback.close();
  }
}
