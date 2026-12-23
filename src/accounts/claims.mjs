/** @import { SignInState } from "./types.d.mts" */

function claimsOf(token) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) return {};
  try {
    return JSON.parse(Buffer.from(String(parts[1]), "base64url").toString("utf8")) ?? {};
  } catch {
    return {}; // An opaque token.
  }
}

const textOf = (value) => (typeof value === "string" ? value : undefined);

function expiryOf(state, claims = claimsOf(state?.tokens?.access_token)) {
  if (typeof state?.tokensExpireAt === "number") return state.tokensExpireAt;
  return typeof claims.exp === "number" ? claims.exp * 1000 : undefined;
}

// An expired token without a refresh token is none: the account needs a new sign-in, not a place in the rotation.
export function isSignedIn(/** @type {SignInState | undefined} */ state) {
  const { access_token: access, refresh_token: refresh } = state?.tokens ?? {};
  return Boolean(refresh || (access && (expiryOf(state) ?? Infinity) > Date.now()));
}

// Accounts with the same `identityKey` are one account signed in twice.
export function identityOf(/** @type {SignInState | undefined} */ state) {
  if (!state?.tokens) return {};
  const claims = claimsOf(state.tokens.access_token);
  const expiresAt = expiryOf(state, claims);
  const [sub, teamId, email] = [claims.sub, claims["exa:team_id"], claims.email].map(textOf);
  return {
    sub,
    teamId,
    email,
    hasRefresh: Boolean(state.tokens.refresh_token),
    expiresInSec: expiresAt === undefined ? undefined : Math.round((expiresAt - Date.now()) / 1000),
    identityKey: [sub, teamId, email].filter(Boolean).join("|") || undefined,
  };
}
