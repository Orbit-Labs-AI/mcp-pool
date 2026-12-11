// `mcp-pool login`: OAuth sign-in from a terminal.
import { createInterface } from "node:readline";
import { print } from "./cli-format.mjs";
import { errorMessage } from "./fsutil.mjs";
import {
  defaultLoginAccount,
  inspectSignIn,
  pendingLoginTargets,
  pendingLoginTargetsForAllPools,
  prepareAccountLogin,
} from "./login.mjs";
import { isSshSession, openBrowserUrl, signInPoolAccount } from "./oauth.mjs";
import { getPoolHome } from "./paths.mjs";

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

/** Reads one line from the terminal; without a terminal it only waits for the browser callback. */
function promptLine(question, signal) {
  if (!process.stdin.isTTY) {
    return waitForAbort(signal);
  }
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const onAbort = () => {
      rl.close();
      reject(new Error("aborted"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    rl.question(question, (answer) => {
      signal?.removeEventListener("abort", onAbort);
      rl.close();
      resolve(answer);
    });
  });
}

function terminalPrompt(label, { openBrowser, ssh, parallel }) {
  return {
    showAuthorizationUrl(url, redirectUrl) {
      print(`[${label}] Authorization URL:\n  ${url.href}`, `[${label}] Callback URI: ${redirectUrl}`);
      if (openBrowser && !openBrowserUrl(url.href)) {
        print(`[${label}] Could not open a browser; open the URL above manually.`);
      }
      if (ssh) {
        print(
          `[${label}] SSH session: open the URL on your local machine, approve access, then paste the redirected http://127.0.0.1:... URL below.`
        );
      }
    },
    promptForRedirectUrl: parallel
      ? undefined
      : (signal) =>
          promptLine(
            `[${label}] Waiting for the browser callback (or paste the redirected URL and press Enter): `,
            signal
          ),
  };
}

function reportSignIn(label, result, signIn, poolName) {
  const { info, duplicate } = signIn;
  const ids = [info.sub && `sub=${info.sub}`, info.teamId && `team=${info.teamId}`].filter(Boolean);
  const idText = ids.length > 0 ? ` (${ids.join(", ")})` : "";
  print(`[${label}] ✓ ${result.refreshed ? "Refreshed the existing session" : "Signed in"}${idText}.`);
  if (duplicate) {
    print(
      `[${label}] ⚠️ This sign-in has the same identity as "${duplicate.name}", so both slots would share one quota. Sign in with another account in a private window: mcp-pool login ${poolName} ${label.split("/")[1]} --force --no-browser`
    );
  }
}

async function loginSingleAccount({ poolName, accountName, flags, home, parallel }) {
  const { credentialStore, stateStore, spec, account, othersSignedIn } = prepareAccountLogin(
    poolName,
    accountName,
    home
  );
  const label = `${poolName}/${account.name}`;
  const timeoutSec = Math.max(15, Number(flags.timeout ?? 300) || 300);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
  const ssh = isSshSession();
  print("", `[${label}] Starting OAuth sign-in (auth key: ${account.authServer})...`);
  if (othersSignedIn.length > 0) {
    print(
      `[${label}] Already signed in: ${othersSignedIn.map((a) => a.name).join(", ")}. Open the link below in a private window, or switch accounts on the sign-in page, so that you do not authorize the same account twice.`
    );
  }
  try {
    const result = await signInPoolAccount({
      poolName,
      accountName: account.name,
      authServer: account.authServer,
      serverUrl: spec.url,
      credentialStore,
      oauthSettings: spec.oauth,
      force: Boolean(flags.force),
      callbackPort: flags["callback-port"] ? Number(flags["callback-port"]) : undefined,
      signal: controller.signal,
      prompt: terminalPrompt(label, { openBrowser: !flags["no-browser"] && !ssh, ssh, parallel }),
    });
    stateStore.clearAccountHealth(poolName, account.name);
    reportSignIn(label, result, inspectSignIn(credentialStore, spec, account), poolName);
  } finally {
    clearTimeout(timer);
  }
}

function collectTargets(positionals, flags, home) {
  const [poolName, ...accountNames] = positionals;
  const force = Boolean(flags.force);
  if (!poolName) {
    if (!flags.all) {
      throw new Error("Missing pool name. Usage: mcp-pool login <pool> [account...] | mcp-pool login --all");
    }
    return pendingLoginTargetsForAllPools({ force, home });
  }
  if (flags.all) {
    return pendingLoginTargets(poolName, { force, home });
  }
  if (accountNames.length > 0) {
    return accountNames.map((accountName) => ({ poolName, accountName }));
  }
  return [{ poolName, accountName: defaultLoginAccount(poolName, home) }];
}

async function loginInParallel(targets, flags, home) {
  if (flags["callback-port"]) {
    throw new Error("--callback-port cannot be combined with --parallel for several accounts.");
  }
  print(`Launching ${targets.length} OAuth sign-ins in parallel (each uses its own local callback port)...`);
  const results = await Promise.allSettled(
    targets.map((target) => loginSingleAccount({ ...target, flags, home, parallel: true }))
  );
  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      return;
    }
    const { poolName, accountName } = targets[index];
    process.stderr.write(`[${poolName}/${accountName}] ✗ ${errorMessage(result.reason)}\n`);
    process.exitCode = 1;
  });
}

export async function cmdLogin(positionals, flags) {
  const home = getPoolHome();
  const targets = collectTargets(positionals, flags, home);
  if (targets.length === 0) {
    print(
      'All configured OAuth accounts are already signed in. Name a new account (for example "mcp-pool login exa account-2") or pass --force to sign in again.'
    );
    return;
  }
  if (flags.parallel && targets.length > 1) {
    await loginInParallel(targets, flags, home);
    return;
  }
  for (const target of targets) {
    await loginSingleAccount({ ...target, flags, home, parallel: false });
  }
}
