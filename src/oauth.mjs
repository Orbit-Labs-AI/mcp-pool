// OAuth sign-in for pool accounts, on a loopback callback or with a pasted redirect URL.
import { spawn } from "node:child_process";
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from "../vendor/pi-mcp.mjs";

// mcp-pool signs in with the public Client ID Metadata Document of pi (https://pi.dev/oauth), the
// client its accounts were first registered with, so existing refresh tokens stay valid. A pool can
// opt out with "oauth": { "clientRegistration": "dcr", "clientName": "mcp-pool" }.
const CLIENT_METADATA_DOCUMENTS = {
  baseUrl: "https://pi.dev/oauth",
  listsRedirectUrl(callbackUrl) {
    if (callbackUrl === undefined) {
      return true;
    }
    const url = URL.parse(callbackUrl);
    return Boolean(url) && url.hostname !== "[::1]" && url.pathname === "/callback";
  },
};

const OAUTH_CLIENT = { clientName: "pi", clientMetadataDocuments: CLIENT_METADATA_DOCUMENTS };

export function isSshSession() {
  return Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT);
}

function browserCommand(url) {
  if (process.platform === "darwin") {
    return ["open", [url]];
  }
  if (process.platform === "win32") {
    return ["cmd", ["/c", "start", "", url]];
  }
  return ["xdg-open", [url]];
}

export function openBrowserUrl(url) {
  try {
    const [command, args] = browserCommand(url);
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {
      // No browser opener available: the URL was printed for manual use.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function callbackPageText(poolName, accountName, page) {
  const pool = escapeHtml(poolName);
  const account = escapeHtml(accountName);
  if (page.ok) {
    return {
      title: `Signed in: ${pool} / ${account}`,
      heading: `Signed in to ${pool} (${account})`,
      body: "Credentials were saved to mcp-pool. Running agent sessions pick up this account automatically. You may close this tab.",
      accent: "#16a34a",
    };
  }
  const details = page.details ? `<pre>${escapeHtml(page.details)}</pre>` : "";
  return {
    title: `Sign-in failed: ${pool} / ${account}`,
    heading: `Sign-in failed for ${pool} (${account})`,
    body: `${escapeHtml(page.message || "Authorization failed.")}${details}`,
    accent: "#dc2626",
  };
}

function renderCallbackPage(poolName, accountName, page) {
  const { title, heading, body, accent } = callbackPageText(poolName, accountName, page);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f172a; color: #e2e8f0; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; }
  .card { max-width: 520px; background: #1e293b; border: 1px solid #334155; border-top: 4px solid ${accent}; border-radius: 12px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.35); }
  h1 { margin: 0 0 12px; font-size: 20px; }
  .body { line-height: 1.6; color: #cbd5e1; }
  pre { background: #0f172a; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12px; color: #fca5a5; margin-top: 12px; }
</style>
</head>
<body>
  <div class="card">
    <h1>${heading}</h1>
    <div class="body">${body}</div>
  </div>
</body>
</html>`;
}

export function createPoolAuthProvider({ serverUrl, authServer, credentialStore, oauthSettings = {}, onChallenge }) {
  return createMcpAuthProvider({
    serverUrl,
    store: credentialStore.forAccount(authServer, serverUrl),
    settings: () => oauthSettings,
    onChallenge: typeof onChallenge === "function" ? onChallenge : () => {},
    ...OAUTH_CLIENT,
  });
}

/**
 * Signs one pool account in. `prompt.showAuthorizationUrl(url, redirectUrl)` shows the authorization
 * URL; the optional `prompt.promptForRedirectUrl(signal)` accepts a pasted redirect URL (SSH sessions,
 * private browser windows). Returns { refreshed, redirectUrl }.
 */
export async function signInPoolAccount({
  poolName,
  accountName,
  authServer,
  serverUrl,
  credentialStore,
  oauthSettings = {},
  force = false,
  callbackPort,
  signal,
  prompt,
}) {
  if (force) {
    credentialStore.removeAccount(authServer, serverUrl);
  }
  const store = credentialStore.forAccount(authServer, serverUrl);
  const settings = { ...oauthSettings };
  if (callbackPort) {
    settings.callbackPort = callbackPort;
  }
  const { callback, redirectUrl } = await listenForLoopbackSignIn({
    serverUrl,
    store,
    settings,
    clientMetadataDocuments: CLIENT_METADATA_DOCUMENTS,
    renderPage: (page) => renderCallbackPage(poolName, accountName, page),
  });
  try {
    const signIn = { serverUrl, store, settings, redirectUrl, signal, ...OAUTH_CLIENT };
    const authorization = await startMcpSignIn(signIn);
    if (authorization.kind === "authorized") {
      return { refreshed: true, redirectUrl };
    }
    prompt.showAuthorizationUrl(new URL(authorization.authorizationUrl), redirectUrl);
    const promptForRedirectUrl = prompt.promptForRedirectUrl;
    const response = await waitForLoopbackSignIn({
      callback,
      authorization,
      promptForRedirectUrl: promptForRedirectUrl ? (promptSignal) => promptForRedirectUrl(promptSignal) : undefined,
      signal,
    });
    await completeMcpSignIn({ ...signIn, authorization, response });
    return { refreshed: false, redirectUrl };
  } finally {
    await callback.close();
  }
}
