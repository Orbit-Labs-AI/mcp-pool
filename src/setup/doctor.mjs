import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { credentialOf } from "../accounts/credential.mjs";
import { displayPath, poolHome } from "../base/paths.mjs";
import { IDENTITY, PACKAGE_ROOT } from "../identity.mjs";
import { PoolConfig } from "../store/config.mjs";
import { SignInStore } from "../store/sign-ins.mjs";
import { HOSTS } from "./hosts/index.mjs";
import { PluginHome } from "./plugin-home.mjs";
import { setupFor } from "./setup.mjs";
import { step } from "./step.mjs";

const digestOf = (path) =>
  existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16) : null;

function problemsOf(plugin, kind, hosts, config) {
  const { packageName, version } = IDENTITY;
  return [
    ...(kind === "checkout"
      ? [
          `${plugin.shown} is a git checkout: hosts load unreleased code. Move the checkout aside first, then run npx ${packageName}@${version} install`,
        ]
      : []),
    ...(plugin.version && plugin.version !== version
      ? [
          `${plugin.shown} holds ${plugin.version}, this package is ${version}; run mcp-pool install from the release you want`,
        ]
      : []),
    ...hosts
      .filter(({ state }) => state === "warning" || state === "error")
      .map(({ host, detail }) => `${host}: ${detail}`),
    ...config.sharedSignIns.map(
      ({ id, owner }) =>
        `${id} shares its sign-in with ${owner}, so it is left out; rename it or set another authServer`,
    ),
  ];
}

// `mcp-pool doctor --json` prints this: scripts rely on the names, and compare `parity` between machines.
export function examine(pluginHome) {
  const home = poolHome();
  const config = new PoolConfig(home);
  const signIns = SignInStore.in(home);
  const plugin = new PluginHome(pluginHome);
  const kind = !plugin.version ? "missing" : plugin.isCheckout ? "checkout" : "release";
  const installed = { kind, version: plugin.version ?? null };
  const pools = config.poolNames.map((name) => {
    const spec = config.pool(name);
    return {
      name,
      strategy: spec.strategy,
      accounts: spec.accounts.map(({ name: account, enabled, authType }) => ({ name: account, enabled, authType })),
      signedIn: spec.accounts
        .filter((account) => credentialOf(account, spec, signIns).works)
        .map(({ name: account }) => account),
    };
  });
  const setup = setupFor(config);
  const hosts = HOSTS.map((host) =>
    host.isPresent ? host.attempt("status", plugin, setup) : { host: host.name, ...step("skipped", "not installed") },
  );
  const configDigest = digestOf(config.path);
  return {
    version: IDENTITY.version,
    package: displayPath(PACKAGE_ROOT),
    pluginHome: { path: plugin.shown, ...installed },
    data: { home: displayPath(home), configDigest },
    pools,
    hosts,
    problems: problemsOf(plugin, kind, hosts, config),
    parity: {
      pluginHome: installed,
      configDigest,
      pools: pools.map(({ signedIn: _signedIn, ...pool }) => pool),
      hosts: Object.fromEntries(hosts.map(({ host, state }) => [host, state])),
    },
  };
}
