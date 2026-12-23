export type { PoolAdmin } from "../admin/pool-admin.mjs";
export type { Front } from "../commands/types.d.mts";
export type { PoolStatus } from "../words/types.d.mts";

/** Runs a command as if it had been typed. */
export type Run = (name: string, ...words: string[]) => Promise<void>;

/** An entry of a menu, and what it does. */
export type Entry = [label: string, act: () => unknown];

export interface MenuOptions {
  /** The entry that leaves the menu. */
  last?: string;
  blockedKind?: string;
}

export interface Session {
  signal: AbortSignal;
  /** What kept a pool's server from being registered. */
  notes?: string[];
}
