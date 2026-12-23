/** @import { Entry, MenuOptions, PoolAdmin, PoolStatus, Run } from "./types.d.mts" */

const BACK = "Back";
const NEW_ACCOUNT = "+ Add new account...";

/** False for Back and Esc. @param {any} ui @param {string} title @param {Entry[]} entries @param {MenuOptions} [options] */
async function choose(ui, title, entries, { last = BACK, ...options } = {}) {
  const picked = await ui.select(title, [...entries.map(([label]) => label), last], options);
  const entry = entries.find(([label]) => label === picked);
  await entry?.[1]();
  return entry !== undefined;
}

const stateOf = ({ enabled, authenticated }) => (!enabled ? "disabled" : authenticated ? "ready" : "not signed in");

const chooseStrategy = (ui, /** @type {PoolStatus[]} */ pools, /** @type {Run} */ run) =>
  choose(
    ui,
    "Select pool:",
    pools.map(({ pool, strategy }) => [
      `${pool} (current: ${strategy})`,
      () =>
        choose(ui, `Select strategy for ${pool}:`, [
          [
            "least-spend — keep spend / remaining balance in step across accounts",
            () => run("strategy", pool, "least-spend"),
          ],
          [
            "least-in-flight-rr — fewest in-flight requests, then weighted round-robin",
            () => run("strategy", pool, "least-in-flight-rr"),
          ],
        ]),
    ]),
  );

async function signIn(ui, /** @type {PoolStatus} */ { pool, accounts }, /** @type {Run} */ run) {
  const blocked = { blockedKind: "auth" };
  const open = (account, ...options) =>
    choose(
      ui,
      `How to open OAuth for ${pool}/${account}?`,
      [
        [
          "Copy URL manually (recommended for the 2nd+ account, in a private window)",
          () => run("login", pool, account, "--no-browser", ...options),
        ],
        ["Open the default browser automatically", () => run("login", pool, account, ...options)],
      ],
      { last: "Cancel", ...blocked },
    );
  await choose(
    ui,
    `Select ${pool} account to sign in:`,
    [
      ...accounts
        .filter(({ authType }) => authType === "oauth")
        .map(
          ({ name, authenticated }) =>
            /** @type {Entry} */ ([
              `${name} (${authenticated ? "signed in — sign in again" : "not signed in"})`,
              () => open(name, ...(authenticated ? ["--force"] : [])),
            ]),
        ),
      [
        NEW_ACCOUNT,
        async () => {
          const name = (await ui.input(`New ${pool} account name:`, "account-2"))?.trim();
          if (name) await open(name);
        },
      ],
    ],
    blocked,
  );
}

const manageAccounts = (ui, /** @type {PoolStatus[]} */ pools, /** @type {Run} */ run) =>
  choose(
    ui,
    "Pick account to manage:",
    pools.flatMap(({ pool, accounts }) =>
      accounts.map((account) => [
        `${pool}/${account.name} [${stateOf(account)}]`,
        () =>
          choose(ui, `Action for ${pool}/${account.name}:`, [
            ["Enable", () => run("enable", pool, account.name)],
            ["Disable", () => run("disable", pool, account.name)],
            // An API key is not signed out by this, it would stay in use: that account can be disabled or removed.
            ...(account.authType === "api-key"
              ? []
              : [/** @type {Entry} */ (["Sign out (clear tokens)", () => run("logout", pool, account.name)])]),
            ["Remove account from pool", () => run("remove", pool, account.name)],
          ]),
      ]),
    ),
  );

// Every entry runs the command that could be typed instead.
/** @param {any} ui @param {PoolAdmin} admin @param {Run} run */
export async function showMenu(ui, admin, run) {
  for (let isOpen = true; isOpen;) {
    const { pools } = await admin.status();
    const ready = pools.map(
      ({ pool, activeCount, totalConfigured }) => `${pool}: ${activeCount}/${totalConfigured} ready`,
    );
    isOpen = await choose(
      ui,
      `MCP Multi-Account Pool (${ready.join(" · ")})`,
      [
        ["View status & spend stats", () => run("status")],
        ["Sync remote info / balances", () => run("sync")],
        ["Switch load-balancing strategy...", () => chooseStrategy(ui, pools, run)],
        ...pools.map(
          (pool) => /** @type {Entry} */ ([`Sign in: ${pool.pool} account...`, () => signIn(ui, pool, run)]),
        ),
        ["Test all signed-in accounts", () => run("test")],
        ["Manage accounts (enable / disable / sign out / remove)", () => manageAccounts(ui, pools, run)],
        ["Reset stats & clear cooldowns", () => run("reset-stats")],
      ],
      { last: "Close" },
    );
  }
}
