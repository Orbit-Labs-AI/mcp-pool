// Account sign-in steps shared by the CLI and the pi command.
import { ensureAccountInConfig, getPoolSpec, listPoolNames, nextAutoAccountName } from "./config.mjs";
import { PoolCredentialStore } from "./credentials.mjs";
import { getPoolHome } from "./paths.mjs";
import { PoolStateStore } from "./state.mjs";

/** Adds the account to config.json when it is new, and gathers what a sign-in needs. */
export function prepareAccountLogin(poolName, accountName, home = getPoolHome()) {
  const credentialStore = PoolCredentialStore.create(home);
  const stateStore = PoolStateStore.create(home);
  const entry = ensureAccountInConfig(poolName, accountName, {}, home);
  const spec = getPoolSpec(poolName, home);
  const account = spec.accounts.find((a) => a.name.toLowerCase() === entry.name.toLowerCase());
  if (!account) {
    throw new Error(`Account no longer configured: ${poolName}/${accountName}`);
  }
  const othersSignedIn = spec.accounts.filter(
    (a) => a.name !== account.name && credentialStore.inspectAccountAuth(a, spec.url).authenticated
  );
  return { credentialStore, stateStore, spec, account, othersSignedIn };
}

/** The identity claims of a freshly signed-in account and another account with the same identity, if any. */
export function inspectSignIn(credentialStore, spec, account) {
  const info = credentialStore.inspectAccountAuth(account, spec.url);
  const duplicate = info.identityKey
    ? spec.accounts.find(
        (other) =>
          other.name !== account.name &&
          credentialStore.inspectAccountAuth(other, spec.url).identityKey === info.identityKey
      )
    : undefined;
  return { info, duplicate };
}

function isPendingOAuth(account, credentialStore, spec, force) {
  if (!account.enabled || account.authType !== "oauth") {
    return false;
  }
  return force || !credentialStore.inspectAccountAuth(account, spec.url).authenticated;
}

/** Enabled OAuth accounts that are not signed in yet (every one of them with `force`). */
export function pendingLoginTargets(poolName, { force = false, home = getPoolHome() } = {}) {
  const credentialStore = PoolCredentialStore.create(home);
  const spec = getPoolSpec(poolName, home);
  return spec.accounts
    .filter((account) => isPendingOAuth(account, credentialStore, spec, force))
    .map((account) => ({ poolName, accountName: account.name }));
}

export function pendingLoginTargetsForAllPools({ force = false, home = getPoolHome() } = {}) {
  return listPoolNames(home).flatMap((poolName) => pendingLoginTargets(poolName, { force, home }));
}

/** The first enabled OAuth account that is not signed in, else a new account name. */
export function defaultLoginAccount(poolName, home = getPoolHome()) {
  return pendingLoginTargets(poolName, { home })[0]?.accountName ?? nextAutoAccountName(poolName, home);
}
