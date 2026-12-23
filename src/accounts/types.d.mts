import type { SignInStore } from "../store/sign-ins.mjs";

export type { Account, AccountStats, PoolSpec, SignInState } from "../store/types.d.mts";
export type { SignInStore };

/** How a person is asked to approve a sign-in. */
export interface Prompt {
  approve: (url: string, callbackUrl: string) => void;
  /** The URL the browser was sent to, for a browser on another machine. */
  redirected?: (signal: AbortSignal) => Promise<string>;
}

export interface BrowserSignIn {
  pool: string;
  account: string;
  serverUrl: string;
  oauthSettings: Record<string, unknown>;
  callbackPort?: number;
  signal?: AbortSignal;
  prompt: Prompt;
}

/** What a server hands to the refresh process. Those of older releases do too: names and meaning stay. */
export interface RefreshJob {
  authPath: string;
  lockDir: string;
  authServer: string;
  serverUrl: string;
  oauthSettings: Record<string, unknown>;
  /** The digest of the access token to replace. */
  token: string | null;
  /** The WWW-Authenticate header that refused it. */
  challenge: string | null;
}

export interface RefreshResult {
  outcome: "refreshed" | "signed-out" | "failed";
  /** Why there are no new tokens though the sign-in still stands. A failure without one needs a new sign-in. */
  reason?: string;
}

export interface UnderWay {
  result: Promise<RefreshResult>;
  /** Until when requests wait for it. */
  waitUntil: number;
}

export interface TokenSourceOptions {
  store: SignInStore;
  authServer: string;
  serverUrl: string;
  oauthSettings?: Record<string, unknown>;
  waitMs?: number;
}
