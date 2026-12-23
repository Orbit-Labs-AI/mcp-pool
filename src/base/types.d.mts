export interface LockOptions {
  /** After this time without a sign of life the holder counts as dead. */
  staleMs?: number;
  waitMs?: number;
  retryMs?: number;
  /** Gives signs of life while the lock is held. */
  keepFresh?: boolean;
  signal?: AbortSignal;
}

export interface SharedJsonOptions<T> {
  lock: LockOptions;
  /** Gets null when there is no file. */
  parse?: (file: any) => T;
  /** Written through to the disk: it outlasts a crash right after. */
  durable?: boolean;
}

export interface QueueHealth {
  droppedUpdates: number;
  recoveredCorruptState: number;
  lastError: string | null;
}
