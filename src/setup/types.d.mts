export type { PluginHome } from "./plugin-home.mjs";

export type State = "ok" | "changed" | "planned" | "skipped" | "missing" | "warning" | "error";

/** What became of one part of a setup. */
export interface Step {
  state: State;
  detail: string;
}

export interface PoolServer {
  name: string;
  timeoutSeconds: number;
}

/** What a host is told about the pools of config.json. */
export interface Setup {
  poolNames: string[];
  /** Throws for a pool whose settings do not read: no host is to start that. */
  pools: () => PoolServer[];
  dryRun?: boolean;
}

export interface Choices {
  hosts?: string;
  pluginHome?: string;
  dryRun?: boolean;
  force?: boolean;
  removeFiles?: boolean;
}

export interface Outcome {
  ok: boolean;
  report: string[];
}

/** A key, and where its value stands. */
export interface Pair {
  path: string[];
  start: number;
  end: number;
}

export interface Table {
  path: string[] | undefined;
  start: number;
  end: number;
  pairs: Pair[];
}
