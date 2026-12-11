// Account credentials: OAuth state in auth.json (shared by every agent host) and API keys from
// environment variables or the macOS keychain.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import {
  ensureDir,
  errorMessage,
  getFileMtimeMs,
  normalizeUrl,
  readJsonFile,
  readJsonFileLenient,
  writeJsonAtomic,
} from "./fsutil.mjs";
import { LockBusyError, lock, withLockSync } from "./lock.mjs";
import { McpRefreshLockBusyError, mcpNamespace } from "../vendor/pi-mcp.mjs";
import { getPoolHome, getPoolPaths } from "./paths.mjs";

const AUTH_LOCK = { staleMs: 10_000, attempts: 100, delayMs: 20 };
const REFRESH_LOCK = { staleMs: 20_000, waitMs: 25_000, retryMs: 100 };

function readKeychain(service, accountName) {
  try {
    return execFileSync("security", ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    throw new Error(
      `Failed to read macOS keychain item "${service}" for account "${accountName}": ${errorMessage(error)}`,
      {
        cause: error,
      }
    );
  }
}

function resolveSecret({ name, envVar, keychainService }) {
  if (envVar) {
    const value = process.env[envVar]?.trim();
    if (!value) {
      throw new Error(`Environment variable ${envVar} is not set for account "${name}".`);
    }
    return value;
  }
  if (keychainService) {
    return readKeychain(keychainService, name);
  }
  throw new Error(`API-key account "${name}" needs apiKeyEnv or keychainService.`);
}

export function resolveAccountApiKey(account) {
  if (account.authType !== "api-key") {
    return undefined;
  }
  return resolveSecret({ name: account.name, envVar: account.apiKeyEnv, keychainService: account.keychainService });
}

/** An optional secondary key (Tavily usage key, Exa service key); undefined when unset or unreadable. */
export function resolveOptionalKey(account, envField, keychainField) {
  const envVar = account[envField];
  const keychainService = account[keychainField];
  if (!envVar && !keychainService) {
    return undefined;
  }
  try {
    return resolveSecret({ name: account.name, envVar, keychainService });
  } catch {
    return undefined;
  }
}

function hasAccountApiKeyConfigured(account) {
  if (account.authType !== "api-key") {
    return false;
  }
  try {
    return Boolean(resolveAccountApiKey(account));
  } catch {
    return false;
  }
}

function decodeJwtPayload(token) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) {
    return undefined;
  }
  try {
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return undefined; // An opaque token carries no claims.
  }
}

function stringClaim(claims, key) {
  return typeof claims?.[key] === "string" ? claims[key] : undefined;
}

function millisClaim(claims, key) {
  return typeof claims?.[key] === "number" ? claims[key] * 1000 : undefined;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

/** Non-secret JWT claims used to tell accounts apart and to detect duplicate sign-ins. */
export function inspectTokenClaims(tokens, tokensExpireAt) {
  const hasAccess = isNonEmptyString(tokens?.access_token);
  const hasRefresh = isNonEmptyString(tokens?.refresh_token);
  if (!hasAccess && !hasRefresh) {
    return { authenticated: false };
  }
  const claims = hasAccess ? decodeJwtPayload(tokens.access_token) : undefined;
  const sub = stringClaim(claims, "sub");
  const teamId = stringClaim(claims, "exa:team_id");
  const email = stringClaim(claims, "email");
  const expiresAt = typeof tokensExpireAt === "number" ? tokensExpireAt : millisClaim(claims, "exp");
  const hasExpiry = typeof expiresAt === "number";
  const now = Date.now();
  const identityParts = [sub, teamId, email].filter(Boolean);
  return {
    authenticated: true,
    hasAccess,
    hasRefresh,
    sub,
    teamId,
    email,
    iat: millisClaim(claims, "iat"),
    expiresAt,
    isExpired: hasExpiry && expiresAt <= now,
    expiresInSec: hasExpiry ? Math.round((expiresAt - now) / 1000) : undefined,
    identityKey: identityParts.length > 0 ? identityParts.join("|") : undefined,
  };
}

/**
 * OAuth state of every pool account, keyed by "<mcp namespace of the auth key>|<server URL>".
 * Writers take a file lock and replace the file atomically, so lock-free readers stay consistent.
 */
export class PoolCredentialStore {
  constructor({ authPath, lockDir }) {
    this.authPath = authPath;
    this.lockDir = lockDir;
    this.cache = undefined;
  }

  static create(home = getPoolHome()) {
    const { authPath, lockDir } = getPoolPaths(home);
    return new PoolCredentialStore({ authPath, lockDir });
  }

  storeKey(authServer, serverUrl) {
    return `${mcpNamespace(authServer)}|${normalizeUrl(serverUrl, "server URL")}`;
  }

  /** All states; cached until auth.json changes. Treat the result as read-only. */
  readStates() {
    const mtime = getFileMtimeMs(this.authPath);
    if (mtime === 0) {
      return {};
    }
    if (this.cache?.mtime !== mtime) {
      this.cache = { mtime, states: readJsonFileLenient(this.authPath) };
    }
    return this.cache.states;
  }

  mutate(fn) {
    ensureDir(dirname(this.authPath));
    return withLockSync(this.authPath, AUTH_LOCK, () => {
      const states = readJsonFile(this.authPath);
      const { result, mutated } = fn(states);
      if (mutated) {
        writeJsonAtomic(this.authPath, states, 0o600);
        this.cache = undefined;
      }
      return result;
    });
  }

  /** The store interface that the MCP OAuth provider reads and writes for one account. */
  forAccount(authServer, serverUrl) {
    const key = this.storeKey(authServer, serverUrl);
    return {
      load: () => structuredClone(this.readStates()[key]),
      save: (state) =>
        this.mutate((states) => {
          states[key] = state;
          return { result: undefined, mutated: true };
        }),
      withRefreshLock: (fn) => this.withRefreshLock(key, fn),
    };
  }

  /** Serializes token refreshes for one account across every process that shares this store. */
  async withRefreshLock(key, fn) {
    ensureDir(this.lockDir);
    const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
    let release;
    try {
      release = await lock(join(this.lockDir, `refresh-${hash}`), REFRESH_LOCK);
    } catch (error) {
      if (error instanceof LockBusyError) {
        throw new McpRefreshLockBusyError();
      }
      throw error;
    }
    try {
      return await fn();
    } finally {
      release();
    }
  }

  peekState(authServer, serverUrl) {
    return this.readStates()[this.storeKey(authServer, serverUrl)];
  }

  peekTokens(authServer, serverUrl) {
    return this.peekState(authServer, serverUrl)?.tokens;
  }

  inspectAccountAuth(account, serverUrl) {
    if (account.authType === "api-key") {
      return {
        authType: "api-key",
        authenticated: hasAccountApiKeyConfigured(account),
        source: account.apiKeyEnv ? `env:${account.apiKeyEnv}` : `keychain:${account.keychainService}`,
      };
    }
    const state = this.peekState(account.authServer, serverUrl);
    return {
      authType: "oauth",
      ...inspectTokenClaims(state?.tokens, state?.tokensExpireAt),
      hasClientRegistration: Boolean(state?.clientInformation),
    };
  }

  removeAccount(authServer, serverUrl) {
    const key = this.storeKey(authServer, serverUrl);
    return this.mutate((states) => {
      if (!(key in states)) {
        return { result: false, mutated: false };
      }
      delete states[key];
      return { result: true, mutated: true };
    });
  }

  /** Adds states whose keys are missing (or all of them with `overwrite`); returns the keys written. */
  importStates(entries, { overwrite = false } = {}) {
    return this.mutate((states) => {
      const written = [];
      for (const [key, state] of Object.entries(entries)) {
        if (!overwrite && key in states) {
          continue;
        }
        states[key] = state;
        written.push(key);
      }
      return { result: written, mutated: written.length > 0 };
    });
  }
}
