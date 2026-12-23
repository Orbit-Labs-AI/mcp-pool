import { execFileSync } from "node:child_process";
import { errorMessage, rememberSecret } from "../base/redact.mjs";

/** Every read of the keychain starts a program, for which the whole process waits. */
const KEYCHAIN_LASTS_MS = 30_000;
const fromKeychain = /** @type {Map<string, { at: number, key?: string, error?: Error }>} */ (new Map());

function readKeychain(service) {
  const args = ["find-generic-password", "-s", service, "-w"];
  try {
    return { key: execFileSync("security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() };
  } catch (cause) {
    return { error: new Error(`Failed to read macOS keychain item "${service}": ${errorMessage(cause)}`, { cause }) };
  }
}

function keychainItem(service, fresh) {
  let item = fromKeychain.get(service);
  if (!item || fresh || Date.now() - item.at > KEYCHAIN_LASTS_MS) {
    item = { at: Date.now(), ...readKeychain(service) };
    fromKeychain.set(service, item);
  }
  if (item.error) throw item.error;
  return item.key;
}

function read({ variable, service }, account, fresh) {
  const key = variable ? process.env[variable]?.trim() : service && keychainItem(service, fresh);
  if (variable && !key) throw new Error(`Environment variable ${variable} is not set for account "${account.name}".`);
  if (!variable && !service) throw new Error(`API-key account "${account.name}" needs apiKeyEnv or keychainService.`);
  rememberSecret(key);
  return key;
}

export const accountKey = (account, { fresh = false } = {}) =>
  read({ variable: account.apiKeyEnv, service: account.keychainService }, account, fresh);

export function readableKey(account) {
  try {
    return accountKey(account);
  } catch {
    return undefined;
  }
}

/** A key for the account's usage or balance. */
export function secondKey(account, variableField, serviceField) {
  const source = { variable: account[variableField], service: account[serviceField] };
  if (!source.variable && !source.service) return undefined;
  try {
    return read(source, account, false);
  } catch {
    return undefined;
  }
}
