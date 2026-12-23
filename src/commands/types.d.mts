import type { PoolAdmin } from "../admin/pool-admin.mjs";
import type { SignInPrompt } from "../admin/types.d.mts";
import type { PoolStatus } from "../words/types.d.mts";
import type { UsageError } from "./command.mjs";

/** "error": the command did not do all it was asked for. "warning": the person should look at something. */
export type Level = "info" | "warning" | "error";

/** Where a command runs, a terminal or Pi: it says things, and asks a person. */
export interface Front {
  signal?: AbortSignal;
  say: (text: string, level?: Level) => void;
  statusText: (status: PoolStatus) => string;
  /** What the status says besides. */
  notes: string[];
  confirm: (title: string, question: string) => Promise<boolean>;
  signInPrompt: (label: string, options: { browser: boolean; several: boolean }) => SignInPrompt;
}

export interface Context {
  admin: PoolAdmin;
  front: Front;
}

/** What was typed, all required words included. */
export interface Input {
  args: any[];
  options: Record<string, any>;
  /** The error for words that make no sense. */
  misused: () => UsageError;
}

export interface Word {
  name: string;
  isRequired: boolean;
  isList: boolean;
  choices: string[];
}

export interface Candidate {
  label: string;
  description?: string;
}

/** The pools, or the accounts of the pool in `before`. */
export type ValuesOf = (word: string, before: string[]) => string[];

export interface Look {
  pool?: string;
  sync?: boolean;
  json?: boolean;
}

export interface Target {
  pool: string;
  account: string;
}
