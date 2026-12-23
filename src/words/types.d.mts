import type { PoolAdmin } from "../admin/pool-admin.mjs";
import type { Approval } from "../admin/types.d.mts";

export type { AccountStatus, PoolStatus } from "../pool/types.d.mts";

export type Money = (amount: number) => string;

/** What an operation returns. */
type Result<Name extends keyof PoolAdmin> = Awaited<ReturnType<Extract<PoolAdmin[Name], (...args: any[]) => any>>>;

/** What each operation did, in the same words wherever it was asked for. */
export interface Words {
  strategy(done: Result<"setStrategy">): string;
  weight(done: Result<"setWeight">): string;
  budget(done: Result<"setBudget">): string;
  spend(done: Result<"setSpend">): string;
  enabled(done: Result<"setEnabled">): string;
  key(done: Result<"addKey">): string;
  signedOut(done: Result<"signOut">): string;
  removed(done: Result<"remove">): string;
  reset(done: Result<"resetStatistics">): string;
  synced(done: Result<"status">["synced"][number]): string;
  tested(done: Result<"test">["tested"][number]): string;
  /** Pools that could not be looked at. */
  problems(problems: string[]): string;
  signedIn(done: Result<"signIn">): string;
  lost(accounts: Result<"lostSignIns">): string;
  /** What to do with the address of a sign-in. */
  approve(label: string, approval: Approval): string;
}
