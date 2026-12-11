// Cross-process file locks: a lock is the directory "<target>.lock", created atomically with mkdir.
// A lock older than its stale time is presumed abandoned by a crashed process and is taken over.
import { mkdirSync, rmSync, statSync, utimesSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

export class LockBusyError extends Error {
  constructor(target) {
    super(`Lock is busy: ${target}`);
    this.name = "LockBusyError";
    this.code = "ELOCKED";
  }
}

function lockPathFor(target) {
  return `${target}.lock`;
}

function isStale(path, staleMs) {
  try {
    return Date.now() - statSync(path).mtimeMs > staleMs;
  } catch {
    return false;
  }
}

function tryMkdir(path) {
  try {
    mkdirSync(path);
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") {
      return false;
    }
    throw error;
  }
}

function tryAcquire(target, staleMs) {
  const path = lockPathFor(target);
  if (tryMkdir(path)) {
    return true;
  }
  if (!isStale(path, staleMs)) {
    return false;
  }
  rmSync(path, { recursive: true, force: true });
  return tryMkdir(path);
}

/** Returns an idempotent release function. Long-held locks refresh their mtime so they never look stale. */
function makeRelease(target, staleMs, keepFresh) {
  const path = lockPathFor(target);
  let timer;
  if (keepFresh) {
    timer = setInterval(
      () => {
        const now = new Date();
        try {
          utimesSync(path, now, now);
        } catch {
          // The lock directory is gone; release() will notice nothing to remove.
        }
      },
      Math.max(1000, Math.floor(staleMs / 2))
    );
    timer.unref();
  }
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    if (timer) {
      clearInterval(timer);
    }
    rmSync(path, { recursive: true, force: true });
  };
}

/** Blocks the thread without spinning the CPU; synchronous JSON stores cannot await. */
function sleepSync(ms) {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

export function lockSync(target, { staleMs = 10_000, attempts = 50, delayMs = 20 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (tryAcquire(target, staleMs)) {
      return makeRelease(target, staleMs, false);
    }
    sleepSync(delayMs);
  }
  throw new LockBusyError(target);
}

export async function lock(target, { staleMs = 20_000, waitMs = 25_000, retryMs = 100 } = {}) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (tryAcquire(target, staleMs)) {
      return makeRelease(target, staleMs, true);
    }
    if (Date.now() >= deadline) {
      throw new LockBusyError(target);
    }
    await sleep(retryMs);
  }
}

export function withLockSync(target, options, fn) {
  const release = lockSync(target, options);
  try {
    return fn();
  } finally {
    release();
  }
}
