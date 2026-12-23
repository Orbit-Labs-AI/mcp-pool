import { join, resolve } from "node:path";
import { AccountPool } from "../../src/pool/account-pool.mjs";
import { SignInStore } from "../../src/store/sign-ins.mjs";
import { Statistics } from "../../src/store/statistics.mjs";
import { tempDir, writeFiles } from "./files.mjs";
import { Upstream } from "./upstream.mjs";

/** The package itself. */
export const ROOT = resolve(import.meta.dirname, "..", "..");
export const LAUNCHER = join(ROOT, "bin", "mcp-pool");

/** Three accounts and their tokens. */
export const ACCOUNTS = [{ name: "primary" }, { name: "backup" }, { name: "third" }];
const TOKENS = { primary: "tok_a", backup: "tok_b", third: "tok_c" };

const authServerOf = (name) => (name === "primary" ? "exa" : `exa-${name}`);

/** An access token whose claims anyone can read, as the providers' are. */
export const jwt = (claims) =>
  ["header", Buffer.from(JSON.stringify(claims)).toString("base64url"), "signature"].join(".");

/** The settings of a pool with quick limits, for the server at `url`. */
export const poolSettings = (url, accounts = ACCOUNTS, more = {}) => ({
  url,
  provider: "exa",
  strategy: "least-in-flight-rr",
  cooldownSeconds: 60,
  quotaCooldownSeconds: 600,
  timeoutSeconds: 15,
  accounts,
  ...more,
});

/** Writes config.json. Every write is a new file, as mcp-pool's own are. */
export const configure = (home, pools) => writeFiles(home, { "config.json": { version: 1, pools } });

/** A data folder with these pools. */
export function homeWith(t, pools) {
  const home = tempDir(t, "mcp-pool-");
  configure(home, pools);
  return home;
}

/** Signs an account of the pool exa in, with this access token. */
export const signIn = (home, name, url, token, more = {}) =>
  SignInStore.in(home)
    .record(authServerOf(name), url)
    .save({
      serverUrl: url,
      tokens: { access_token: token, token_type: "Bearer" },
      tokensExpireAt: Date.now() + 3_600_000,
      ...more,
    });

export const tokensOf = (home, name, url) => SignInStore.in(home).tokens(authServerOf(name), url);

/**
 * The pool exa with three signed-in accounts and the server behind them.
 * @param {{ after: (end: () => unknown) => void }} t
 */
export async function startPool(t, { settings = {}, accounts = ACCOUNTS, ...options } = {}) {
  const upstream = await Upstream.start(t, options);
  const home = homeWith(t, { exa: poolSettings(upstream.url, accounts, settings) });
  for (const { name, authType } of accounts)
    if (!authType && TOKENS[name]) await signIn(home, name, upstream.url, TOKENS[name]);
  const pool = openPool(t, home);
  return {
    upstream,
    home,
    pool,
    statistics: new Statistics(home).pool("exa"),
    /** Writes the pool anew, with other settings. */
    configure: (next, nextAccounts = accounts) =>
      configure(home, { exa: poolSettings(upstream.url, nextAccounts, { ...settings, ...next }) }),
    /** One account's line of the status. */
    account: (name) => pool.status().accounts.find((account) => account.name === name),
    search: (args = {}, callOptions = {}) => pool.callTool("web_search_exa", { query: "q", ...args }, callOptions),
  };
}

export function openPool(t, home, options = {}) {
  const pool = new AccountPool({ name: "exa", home, ...options });
  t.after(() => pool.close());
  return pool;
}
