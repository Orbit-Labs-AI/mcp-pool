// pi extension: registers every configured pool as an MCP server (tools mcp__<pool>__*) and adds
// the /mcp-pool command for sign-in, status and account management inside pi.
import { getPoolSpec, listPoolNames } from "../src/config.mjs";
import { errorMessage } from "../src/fsutil.mjs";
import { LAUNCHER_PATH, getPoolHome } from "../src/paths.mjs";

const SIGN_IN_PREFIX = "Sign in: ";
const SIGN_IN_SUFFIX = " account...";
const MENU = {
  status: "View status & spend stats",
  sync: "Sync remote info / balances",
  strategy: "Switch load-balancing strategy...",
  test: "Test all signed-in accounts",
  manage: "Manage accounts (enable / disable / sign out / remove)",
  reset: "Reset stats & clear cooldowns",
  close: "Close",
};
const registrationErrors = [];
let modulesPromise;

function loadModules() {
  modulesPromise ??= Promise.all([
    import("../src/balancer.mjs"),
    import("../src/config.mjs"),
    import("../src/credentials.mjs"),
    import("../src/format.mjs"),
    import("../src/login.mjs"),
    import("../src/oauth.mjs"),
    import("../src/state.mjs"),
  ]).then(([balancer, config, credentials, format, login, oauth, state]) => ({
    balancer,
    config,
    credentials,
    format,
    login,
    oauth,
    state,
  }));
  return modulesPromise;
}

function serverConfig(spec) {
  const config = {
    command: LAUNCHER_PATH,
    args: ["serve", spec.name],
    timeout: spec.timeoutSeconds,
    description: spec.description,
  };
  if (spec.exposure) {
    config.exposure = spec.exposure;
  }
  return config;
}

function registerPoolServers(pi) {
  const home = getPoolHome();
  for (const name of listPoolNames(home)) {
    try {
      pi.registerMcpServer(name, serverConfig(getPoolSpec(name, home)));
    } catch (error) {
      registrationErrors.push(`${name}: ${errorMessage(error)}`);
    }
  }
}

async function getAllSnapshots(mods, { sync = false } = {}) {
  const home = getPoolHome();
  const snapshots = [];
  for (const poolName of mods.config.listPoolNames(home)) {
    const pool = mods.balancer.McpAccountPool.create({ poolName, home });
    try {
      if (sync) {
        await pool.syncRemoteInfo({ force: true });
      }
      snapshots.push(pool.getStatusSnapshot());
    } finally {
      await pool.close();
    }
  }
  return snapshots;
}

function formatSnapshots(mods, snapshots) {
  const text = snapshots.map((snapshot) => mods.format.formatPoolStatusText(snapshot)).join("\n\n");
  return registrationErrors.length > 0 ? `${text}\n\nNot registered: ${registrationErrors.join("; ")}` : text;
}

function makeLoginPrompt(ctx, label, signedInNames, openUrl) {
  let shownUrl = "";
  const tip =
    signedInNames.length > 0
      ? `\nTip: ${signedInNames.join(", ")} already signed in; use a private window or switch accounts on the sign-in page.`
      : "";
  const promptForRedirectUrl = async (signal) => {
    const title = `Sign in ${label}: approve in the browser or paste the loopback redirect URL (Esc to cancel)`;
    return (
      (await ctx.ui.input(title, shownUrl || "Paste the complete redirect URL", { signal, blockedKind: "auth" })) ?? ""
    );
  };
  return {
    showAuthorizationUrl(url) {
      shownUrl = url.href;
      ctx.ui.notify(`[${label}] Open the authorization URL:\n${url.href}${tip}`, "info");
      openUrl?.(url.href);
    },
    promptForRedirectUrl: ctx.hasUI ? promptForRedirectUrl : undefined,
  };
}

function reportSignIn(ctx, label, { info, duplicate }, refreshed) {
  const suffix = info.sub ? ` (sub:${info.sub.slice(0, 10)}…)` : "";
  let message = `${label}: ${refreshed ? "refreshed" : "signed in"}${suffix}. Running sessions use it automatically.`;
  if (duplicate) {
    message += `\n⚠️ Same identity as "${duplicate.name}": sign in again in a private window with another account.`;
  }
  ctx.ui.notify(message, duplicate ? "warning" : "info");
}

async function runSignIn(mods, ctx, poolName, accountName, { force = false, noBrowser = false } = {}) {
  let prepared;
  try {
    prepared = mods.login.prepareAccountLogin(poolName, accountName, getPoolHome());
  } catch (error) {
    ctx.ui.notify(errorMessage(error), "error");
    return;
  }
  const { credentialStore, stateStore, spec, account, othersSignedIn } = prepared;
  const label = `${poolName}/${account.name}`;
  const openUrl = noBrowser || mods.oauth.isSshSession() ? undefined : (url) => mods.oauth.openBrowserUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300_000);
  try {
    const result = await mods.oauth.signInPoolAccount({
      poolName,
      accountName: account.name,
      authServer: account.authServer,
      serverUrl: spec.url,
      credentialStore,
      oauthSettings: spec.oauth,
      force,
      signal: controller.signal,
      prompt: makeLoginPrompt(
        ctx,
        label,
        othersSignedIn.map((a) => a.name),
        openUrl
      ),
    });
    stateStore.clearAccountHealth(poolName, account.name);
    reportSignIn(ctx, label, mods.login.inspectSignIn(credentialStore, spec, account), Boolean(result.refreshed));
  } catch (error) {
    ctx.ui.notify(`Sign-in failed for ${label}: ${errorMessage(error)}`, "error");
  } finally {
    clearTimeout(timer);
  }
}

async function testAccount(pool, status) {
  const prefix = `  • ${status.name}: `;
  if (!status.enabled) {
    return { text: `${prefix}skipped (disabled)` };
  }
  if (!status.authenticated) {
    return { text: `${prefix}skipped (not signed in)` };
  }
  const started = Date.now();
  try {
    const conn = pool.getConnection(pool.findAccountByName(status.name));
    await conn.getClient();
    const duplicate = status.duplicateOf ? `, DUPLICATE:${status.duplicateOf}` : "";
    return { text: `${prefix}OK (${Date.now() - started}ms, ${conn.tools.length} tools${duplicate})` };
  } catch (error) {
    return { failed: true, text: `${prefix}FAILED (${errorMessage(error)})` };
  }
}

async function runTests(mods, ctx, poolFilter) {
  const home = getPoolHome();
  const names = poolFilter ? [poolFilter] : mods.config.listPoolNames(home);
  const lines = [];
  let hadFailure = false;
  for (const poolName of names) {
    const pool = mods.balancer.McpAccountPool.create({ poolName, home });
    try {
      lines.push(`[${poolName}]`);
      for (const status of pool.getStatusSnapshot().accounts) {
        const outcome = await testAccount(pool, status);
        lines.push(outcome.text);
        hadFailure ||= Boolean(outcome.failed);
      }
    } finally {
      await pool.close();
    }
  }
  ctx.ui.notify(lines.join("\n"), hadFailure ? "warning" : "info");
}

async function chooseStrategy(mods, ctx, snapshots) {
  const poolPick = await ctx.ui.select("Select pool:", [
    ...snapshots.map((s) => `${s.pool} (current: ${s.strategy})`),
    "Back",
  ]);
  if (!poolPick || poolPick === "Back") {
    return;
  }
  const poolName = poolPick.split(" ")[0];
  const strategyPick = await ctx.ui.select(`Select strategy for ${poolName}:`, [
    "least-spend — keep spend / remaining balance in step across accounts",
    "least-in-flight-rr — fewest in-flight requests, then weighted round-robin",
    "Back",
  ]);
  if (!strategyPick || strategyPick === "Back") {
    return;
  }
  const normalized = mods.config.setPoolStrategy(poolName, strategyPick.split(" ")[0], getPoolHome());
  ctx.ui.notify(`Set the strategy of ${poolName} to ${normalized}.`, "info");
}

async function pickLoginAccount(ctx, snapshot) {
  const items = [
    ...snapshot.accounts.map((a) => `${a.name} (${a.authenticated ? "signed in — sign in again" : "not signed in"})`),
    "+ Add new account...",
    "Back",
  ];
  const pick = await ctx.ui.select(`Select ${snapshot.pool} account to sign in:`, items, { blockedKind: "auth" });
  if (!pick || pick === "Back") {
    return undefined;
  }
  if (pick !== "+ Add new account...") {
    return { accountName: pick.split(" ")[0], force: pick.includes("signed in —") };
  }
  const entered = await ctx.ui.input(`New ${snapshot.pool} account name:`, "account-2");
  return entered?.trim() ? { accountName: entered.trim(), force: false } : undefined;
}

async function chooseLogin(mods, ctx, snapshots, poolName) {
  const snapshot = snapshots.find((s) => s.pool === poolName);
  const choice = snapshot ? await pickLoginAccount(ctx, snapshot) : undefined;
  if (!choice) {
    return;
  }
  const mode = await ctx.ui.select(
    `How to open OAuth for ${poolName}/${choice.accountName}?`,
    [
      "Copy URL manually (recommended for the 2nd+ account, in a private window)",
      "Open the default browser automatically",
      "Cancel",
    ],
    { blockedKind: "auth" }
  );
  if (!mode || mode === "Cancel") {
    return;
  }
  await runSignIn(mods, ctx, poolName, choice.accountName, {
    force: choice.force,
    noBrowser: mode.startsWith("Copy URL"),
  });
}

function removeCredentials(mods, poolName, accountName) {
  const home = getPoolHome();
  const spec = mods.config.getPoolSpec(poolName, home);
  const account = spec.accounts.find((a) => a.name === accountName);
  if (account) {
    mods.credentials.PoolCredentialStore.create(home).removeAccount(account.authServer, spec.url);
  }
}

async function changeAccount(mods, ctx, poolName, accountName, operation) {
  if (operation === "Enable" || operation === "Disable") {
    mods.config.setAccountPatchInConfig(poolName, accountName, { enabled: operation === "Enable" }, getPoolHome());
    ctx.ui.notify(`${operation}d ${poolName}/${accountName}.`, "info");
  } else if (operation.startsWith("Sign out")) {
    removeCredentials(mods, poolName, accountName);
    ctx.ui.notify(`Signed out ${poolName}/${accountName}.`, "info");
  } else if (
    operation.startsWith("Remove") &&
    (await ctx.ui.confirm("Remove account", `Remove ${poolName}/${accountName} and its stored tokens?`))
  ) {
    removeCredentials(mods, poolName, accountName);
    mods.config.removeAccountFromConfig(poolName, accountName, getPoolHome());
    ctx.ui.notify(`Removed ${poolName}/${accountName}.`, "info");
  }
}

function menuAccountState(account) {
  if (!account.enabled) {
    return "disabled";
  }
  return account.authenticated ? "ready" : "not signed in";
}

async function manageAccount(mods, ctx, snapshots) {
  const choices = snapshots.flatMap((s) => s.accounts.map((a) => `${s.pool}/${a.name} [${menuAccountState(a)}]`));
  const target = await ctx.ui.select("Pick account to manage:", [...choices, "Back"]);
  if (!target || target === "Back") {
    return;
  }
  const [poolName, accountName] = target.split(" ")[0].split("/");
  const operation = await ctx.ui.select(`Action for ${poolName}/${accountName}:`, [
    "Enable",
    "Disable",
    "Sign out (clear tokens)",
    "Remove account from pool",
    "Back",
  ]);
  if (operation && operation !== "Back") {
    await changeAccount(mods, ctx, poolName, accountName, operation);
  }
}

async function resetStats(mods, ctx, poolName) {
  mods.state.PoolStateStore.create(getPoolHome()).resetPoolStats(poolName);
  ctx.ui.notify(
    poolName ? `Reset statistics of ${poolName}.` : "Reset statistics and cleared cooldowns of all pools.",
    "info"
  );
}

async function runMenuAction(mods, ctx, snapshots, action) {
  if (action.startsWith(SIGN_IN_PREFIX)) {
    await chooseLogin(mods, ctx, snapshots, action.slice(SIGN_IN_PREFIX.length, -SIGN_IN_SUFFIX.length));
    return;
  }
  const actions = {
    [MENU.status]: () => ctx.ui.notify(formatSnapshots(mods, snapshots), "info"),
    [MENU.sync]: async () => ctx.ui.notify(formatSnapshots(mods, await getAllSnapshots(mods, { sync: true })), "info"),
    [MENU.strategy]: () => chooseStrategy(mods, ctx, snapshots),
    [MENU.test]: () => runTests(mods, ctx),
    [MENU.manage]: () => manageAccount(mods, ctx, snapshots),
    [MENU.reset]: () => resetStats(mods, ctx),
  };
  await actions[action]?.();
}

async function runInteractiveMenu(mods, ctx) {
  for (;;) {
    const snapshots = await getAllSnapshots(mods);
    const summary = snapshots.map((s) => `${s.pool}: ${s.activeCount}/${s.totalConfigured} ready`).join(" · ");
    const signIn = snapshots.map((s) => `${SIGN_IN_PREFIX}${s.pool}${SIGN_IN_SUFFIX}`);
    const items = [MENU.status, MENU.sync, MENU.strategy, ...signIn, MENU.test, MENU.manage, MENU.reset, MENU.close];
    const action = await ctx.ui.select(`MCP Multi-Account Pool (${summary})`, items);
    if (!action || action === MENU.close) {
      return;
    }
    await runMenuAction(mods, ctx, snapshots, action);
  }
}

async function showStatus(mods, ctx, tokens) {
  const sync = tokens[0] === "sync" || tokens.includes("--sync");
  const poolFilter = tokens.slice(1).find((token) => !token.startsWith("--"));
  const snapshots = await getAllSnapshots(mods, { sync });
  ctx.ui.notify(formatSnapshots(mods, poolFilter ? snapshots.filter((s) => s.pool === poolFilter) : snapshots), "info");
}

function commandStrategy(mods, ctx, [, poolName, strategy]) {
  if (!poolName || !strategy) {
    ctx.ui.notify("Usage: /mcp-pool strategy <pool> <least-spend|least-in-flight-rr>", "warning");
    return;
  }
  const normalized = mods.config.setPoolStrategy(poolName, strategy, getPoolHome());
  ctx.ui.notify(`Set the strategy of ${poolName} to ${normalized}.`, "info");
}

async function commandLogin(mods, ctx, tokens) {
  const flags = new Set(tokens.filter((token) => token.startsWith("--")));
  const [poolName, accountName] = tokens.slice(1).filter((token) => !token.startsWith("--"));
  if (!poolName) {
    ctx.ui.notify("Usage: /mcp-pool login <pool> [account] [--force] [--no-browser]", "warning");
    return;
  }
  await runSignIn(mods, ctx, poolName, accountName ?? mods.login.defaultLoginAccount(poolName, getPoolHome()), {
    force: flags.has("--force"),
    noBrowser: flags.has("--no-browser"),
  });
}

async function handleCommand(rawArgs, ctx) {
  const mods = await loadModules();
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
  try {
    switch (tokens[0]) {
      case undefined:
        await (ctx.hasUI ? runInteractiveMenu(mods, ctx) : showStatus(mods, ctx, []));
        break;
      case "status":
      case "sync":
        await showStatus(mods, ctx, tokens);
        break;
      case "strategy":
        commandStrategy(mods, ctx, tokens);
        break;
      case "login":
        await commandLogin(mods, ctx, tokens);
        break;
      case "test":
        await runTests(mods, ctx, tokens[1]);
        break;
      case "reset-stats":
        await resetStats(mods, ctx, tokens[1]);
        break;
      default:
        ctx.ui.notify("Unknown subcommand. Use /mcp-pool [status|sync|strategy|login|test|reset-stats].", "warning");
    }
  } catch (error) {
    ctx.ui.notify(`mcp-pool: ${errorMessage(error)}`, "error");
  }
}

function argumentCompletions(prefix) {
  const suggestions = [
    { value: "status", label: "status — pool accounts, spend and usage" },
    { value: "sync", label: "sync — refresh remote team info and live balances" },
    { value: "strategy ", label: "strategy <pool> <least-spend|least-in-flight-rr>" },
    ...listPoolNames(getPoolHome()).map((pool) => ({
      value: `login ${pool} `,
      label: `login ${pool} [account] — sign in a ${pool} account`,
    })),
    { value: "test", label: "test — check connectivity of signed-in accounts" },
    { value: "reset-stats", label: "reset-stats — clear cooldowns, spend and counters" },
  ];
  const matches = suggestions.filter((suggestion) => suggestion.value.startsWith(prefix));
  return matches.length > 0 ? matches : null;
}

export default function mcpPoolExtension(pi) {
  registerPoolServers(pi);
  pi.registerCommand("mcp-pool", {
    description: "Manage the multi-account MCP pools (Exa, Tavily): sign-in, status, strategy",
    getArgumentCompletions: argumentCompletions,
    handler: handleCommand,
  });
}
