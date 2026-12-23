export type { Account, PoolSpec } from "../store/types.d.mts";

export interface Approval {
  url: string;
  callbackUrl: string;
  /** The accounts that are signed in already: the browser may still be theirs. */
  others: string[];
}

/** How a person is asked to approve a sign-in. */
export interface SignInPrompt {
  approve: (approval: Approval) => void;
  redirected?: (signal: AbortSignal) => Promise<string>;
}

export interface SignInOptions {
  /** Replaces a sign-in that works. */
  force?: boolean;
  callbackPort?: number;
  signal?: AbortSignal;
  prompt: SignInPrompt;
}

/** Where a key is kept. One source: the other is cleared. */
export interface KeySource {
  variable?: string;
  service?: string;
  mode?: string;
  weight?: number;
}

export interface Which {
  pool?: string;
  account?: string;
}
