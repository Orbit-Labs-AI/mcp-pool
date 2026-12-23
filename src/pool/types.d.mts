import type { SignInStore } from "../store/sign-ins.mjs";
import type { PoolStatistics } from "../store/statistics.mjs";
import type { Account, CredentialMark, PoolSpec } from "../store/types.d.mts";
import type { Balances } from "./balances.mjs";
import type { ToolCatalog } from "./catalog.mjs";
import type { Connection, Connections } from "./connection.mjs";
import type { Failure } from "./failure.mjs";
import type { Load } from "./load.mjs";
import type { Picker } from "./picker.mjs";
import type { Requests } from "./requests.mjs";
import type { Roster } from "./roster.mjs";
import type { Round } from "./round.mjs";
import type { statusOf } from "./status.mjs";

export type { Account, AccountStats, CredentialMark, PoolSpec } from "../store/types.d.mts";
export type { Failure, Round };

export type FailureKind = "auth" | "quota" | "rate_limit" | "transient" | "client_error";
export type Limits = Pick<PoolSpec, "url" | "cooldownSeconds" | "quotaCooldownSeconds">;

export interface PoolOptions {
  name: string;
  home?: string;
  log?: (message: string) => unknown;
}

export interface CallOptions {
  signal?: AbortSignal;
  onProgress?: (progress: any) => void;
}

/** What an account's connection found at the server. */
export interface Listing {
  tools: any[];
  instructions?: string;
  hasResources: boolean;
}

export interface ConnectionOptions {
  pool: string;
  timeoutMs: number;
  transport: () => any;
  onListed: (listing: Listing) => void;
}

/** What the components of a pool share. Each names those it needs. */
export interface Parts {
  /** The settings as they are now. */
  spec: () => PoolSpec;
  statistics: PoolStatistics;
  roster: Roster;
  load: Load;
  picker: Picker;
  connections: Connections;
  requests: Requests;
  catalog: ToolCatalog;
  balances: Balances;
  signIns: SignInStore;
  /** Takes up what other processes changed. */
  refresh: () => void;
  log: (message: string) => void;
}

export type RosterParts = Pick<Parts, "spec" | "signIns" | "statistics">;
export type PickerParts = Pick<Parts, "spec" | "roster" | "statistics" | "load">;
export type BalancesParts = Pick<Parts, "spec" | "roster" | "statistics">;
export type RequestsParts = Omit<Parts, "requests" | "catalog" | "balances" | "signIns">;
export type ToolCallsParts = Pick<Parts, "spec" | "requests" | "roster" | "catalog" | "statistics">;
export type ResourcesParts = Pick<Parts, "requests" | "roster" | "statistics">;
export type StatusParts = Omit<Parts, "requests" | "catalog" | "signIns" | "refresh" | "log">;

/** An account that was picked, and the function that ends its reservation. */
export interface Turn {
  account: Account;
  release: () => void;
}

export type Blame = (account: Account, failure: Failure, mark?: CredentialMark) => void;
export type Run = (client: any, connection: Connection) => Promise<any>;

export interface Request {
  round: Round;
  label: string;
  /** False for one that nobody asked for. */
  counts?: boolean;
}

/** What came of asking an account: a result, which may itself report a failure, or an error. */
export interface Answer {
  account: Account;
  startedAt: number;
  result?: any;
  error?: any;
  failure?: Failure;
}

export interface InTurn {
  cost?: number;
  evenResting?: boolean;
  signal?: AbortSignal;
}

/** A tool call on its way through the accounts. */
export interface Call {
  tool: string;
  args: Record<string, any>;
  /** What it will probably cost. */
  cost: number;
  round: Round;
  options: CallOptions & { timeoutMs: number };
}

export interface Candidate {
  name: string;
  weight: number;
}

/** What an account spent, what its running calls will probably add, and what is left of its balance or budget. */
export interface Money {
  spent: number;
  reserved: number;
  remaining: number | null;
  limit: number | null;
}

export interface Measures<T> {
  strategy: string;
  /** How many calls an account runs. */
  calls: (name: string) => number;
  money: (candidate: T) => Money;
}

export type PoolStatus = ReturnType<typeof statusOf>;
export type AccountStatus = PoolStatus["accounts"][number];
