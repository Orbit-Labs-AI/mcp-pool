export type AuthType = "oauth" | "api-key";

/** An account of config.json with its defaults filled in. */
export interface Account {
  name: string;
  authServer: string;
  authType: AuthType;
  enabled: boolean;
  weight: number;
  budget: number | null;
  /** The account whose sign-in record this one would use as well; it stays out of the rotation. */
  sharedSignInWith?: string;
  apiKeyEnv?: string;
  keychainService?: string;
  apiKeyMode?: string;
  apiKeyHeader?: string;
  apiKeyQueryParam?: string;
  usageApiKeyEnv?: string;
  usageKeychainService?: string;
  balanceApiKeyEnv?: string;
  balanceKeychainService?: string;
}

export interface PoolSpec {
  name: string;
  provider: string;
  url: string;
  description: string;
  strategy: string;
  cooldownSeconds: number;
  quotaCooldownSeconds: number;
  timeoutSeconds: number;
  balanceRefreshSeconds: number;
  oauth: Record<string, unknown>;
  exposure?: string;
  accounts: Account[];
}

export interface ConfigFile {
  version: number;
  pools: Record<string, any>;
}

export interface Tokens {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
}

/** One sign-in in auth.json; what else the MCP client keeps there is its own. */
export interface SignInState {
  serverUrl?: string;
  tokens?: Tokens;
  tokensExpireAt?: number;
  [key: string]: unknown;
}

export interface Balance {
  remaining: number | null;
  limit: number | null;
  fetchedAt: number;
  [key: string]: unknown;
}

/** What state.json keeps of an account. */
export interface AccountStats {
  requests: number;
  successes: number;
  errors: number;
  rateLimits: number;
  quotaErrors: number;
  lastUsedAt: number;
  lastFailureAt: number;
  lastError: string | null;
  cooldownUntil: number;
  cooldownReason: string | null;
  needsAuth: boolean;
  signedOutNoticed: boolean;
  authDigestAtFailure: string | null;
  authTokenDigestAtFailure: string | null;
  spend: number;
  reportedSpend: number;
  estimatedSpend: number;
  spendOffset: number;
  postBalanceSpend: number;
  unbilledAccrual: Record<string, number>;
  costByTool: Record<string, { calls: number; spend: number }>;
  remoteBalance: Balance | null;
  teamInfo: { name?: string | null; [key: string]: unknown } | null;
}

export interface RunSpend {
  account: string;
  cost: number;
  reported: number;
  estimated: number;
  estimatedBy?: string;
  updatedAt: number;
}

export interface PoolState {
  rrCursor: number;
  accounts: Record<string, AccountStats>;
  runAffinity: Record<string, { account: string; updatedAt: number }>;
  runSpend: Record<string, RunSpend>;
}

export interface StateFile {
  version: number;
  pools: Record<string, PoolState>;
}

/** What a finished call cost: said by the service, or worked out from its price list. */
export interface Cost {
  reportedCost?: number;
  estimatedCost?: number;
  /** A tool that is billed in whole credits per batch. */
  meter?: "extract" | "map";
  source: "reported" | "formula" | "estimated" | "none";
}

export type Amounts = Pick<Cost, "reportedCost" | "estimatedCost">;

/** What a call adds to an account's spend, and how much of it the service reported or was estimated. */
export interface Charge {
  spend: number;
  reported: number;
  estimated: number;
}

export interface BookedCall extends Amounts, Pick<Cost, "meter"> {
  tool: string;
  /** The Agent run the call was about. */
  runId?: string;
}

/** An account's part of the state, in which a call is booked. */
export interface Entry {
  pool: PoolState;
  account: string;
  stats: AccountStats;
}

export interface AnsweredCall {
  startedAt: number;
  tool?: string;
  runId?: string;
  cost?: Cost;
}

export interface ChargedCall {
  tool: string;
  runId?: string;
  /** A run that shows itself to be the account's. */
  ownRun?: string;
  cost: Partial<Cost>;
}

export interface FailureRecord {
  kind: string;
  cooldownMs?: number;
  message?: string;
}

/** The credentials that the provider refused. While the account has no others, it stays out. */
export interface CredentialMark {
  authDigest?: string | null;
  authTokenDigest?: string | null;
}

export interface Telemetry {
  remoteBalance?: any;
  teamInfo?: any;
  /** The spend when the balance was asked for. */
  spendAtRequest?: number;
}

export type SignInFile = Record<string, SignInState>;

export interface SignInFiles {
  authPath: string;
  lockDir: string;
}
