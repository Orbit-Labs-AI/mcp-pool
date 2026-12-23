import type { Account, Balance, Cost } from "../store/types.d.mts";

export type { Cost };

/** Where a balance can be read. */
export interface BalanceSource {
  name: string;
  url: string;
  /** None when the key for it cannot be read. */
  headers: () => Record<string, string> | undefined;
  read: (data: any) => object;
}

export interface Team {
  name: string | null;
  [key: string]: unknown;
}

export interface TelemetryRequest {
  account: Account;
  bearer?: string;
  /** The balance that is known. It is not asked for again soon, unless `force` says so. */
  previous?: Balance | null;
  force?: boolean;
  refreshSeconds: number;
}
