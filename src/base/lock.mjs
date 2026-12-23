// A lock is the directory "<target>.lock", made in one step by mkdir, with an owner file that names its holder. A holder
// that has not refreshed it for its stale time counts as dead. Every release since 0.0.2 locks this way, and processes of
// several releases run side by side: the protocol must stay as it is.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileAtomic, writeTargetOf } from "./files.mjs";

/** @import { LockOptions } from "./types.d.mts" */

const OWNER_FILE = "owner";
const TAKEOVER_STALE_MS = 2000;
let tombstones = 0;

export class LockBusyError extends Error {
  name = "LockBusyError";
  code = "ELOCKED";

  constructor(target) {
    super(`Lock is busy: ${target}`);
  }
}

export const lockPathFor = (target) => `${target}.lock`;

export function readLockOwner(lockPath) {
  try {
    return readFileSync(join(lockPath, OWNER_FILE), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

function instanceAt(path) {
  try {
    const { ino, mtimeMs } = statSync(path);
    return { ino, mtimeMs };
  } catch {
    return undefined;
  }
}

function isStale(path, staleMs) {
  const seen = instanceAt(path);
  return seen !== undefined && Date.now() - seen.mtimeMs > staleMs;
}

function makeDir(path) {
  try {
    mkdirSync(path);
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

const removeDir = (path) => rmSync(path, { recursive: true, force: true });

function removeOldTombstones(lockPath, staleMs) {
  const folder = dirname(lockPath);
  const prefix = `${basename(lockPath)}.`;
  let names = [];
  try {
    names = readdirSync(folder);
  } catch {
    // Then there is nothing to tidy up.
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !/^(stale|released)-/.test(name.slice(prefix.length))) continue;
    if (isStale(join(folder, name), staleMs)) removeDir(join(folder, name));
  }
}

/** Moves a lock aside, and back again when it turns out to be a newer one than `isMeant` expects. */
function moveAside(lockPath, isMeant, kind, token) {
  const tombstone = `${lockPath}.${kind}-${token}-${++tombstones}`;
  try {
    renameSync(lockPath, tombstone);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (isMeant(tombstone)) return removeDir(tombstone);
  if (instanceAt(lockPath)) return;
  try {
    renameSync(tombstone, lockPath);
  } catch {
    // A newer lock took the path. The holder of the moved one notices before it saves.
  }
}

// A laptop can sleep longer than the heartbeat interval while the provider is rotating a single-use token.
function ownerIsAlive(lockPath) {
  const pid = /^([1-9]\d*)-[a-f0-9]{16}$/.exec(readLockOwner(lockPath) ?? "")?.[1];
  if (!pid) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** One process at a time takes over: two that both saw the same dead lock would remove each other's new one. */
function takeOverIfStale(lockPath, staleMs, token, keepFresh) {
  if (!isStale(lockPath, staleMs)) return;
  const guard = `${lockPath}.takeover`;
  if (!makeDir(guard)) {
    if (!isStale(guard, TAKEOVER_STALE_MS)) return;
    removeDir(guard);
    if (!makeDir(guard)) return;
  }
  try {
    const seen = instanceAt(lockPath);
    if (seen && Date.now() - seen.mtimeMs > staleMs) {
      if (keepFresh && ownerIsAlive(lockPath)) return;
      const isSeen = (tombstone) => {
        const moved = instanceAt(tombstone);
        return moved?.ino === seen.ino && moved.mtimeMs === seen.mtimeMs;
      };
      moveAside(lockPath, isSeen, "stale", token);
    }
    removeOldTombstones(lockPath, staleMs);
  } finally {
    removeDir(guard);
  }
}

function flushDirectory(path) {
  try {
    const directory = openSync(path, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  } catch {
    // The file is in place; only a crash within the next seconds could still undo the rename.
  }
}

class LockHandle {
  #released = false;
  #timer;

  constructor(lockPath, token, staleMs, keepFresh) {
    this.lockPath = lockPath;
    this.token = token;
    if (keepFresh) this.#timer = setInterval(() => this.#refresh(), Math.max(1000, Math.floor(staleMs / 2))).unref();
  }

  get held() {
    return !this.#released && readLockOwner(this.lockPath) === this.token;
  }

  #refresh() {
    if (!this.held) return;
    const now = new Date();
    try {
      utimesSync(this.lockPath, now, now);
    } catch {
      // The lock is gone, and `held` says so.
    }
  }

  // The new file waits inside the lock's directory. A takeover after the check moves that directory with the file in it, so
  // a holder that lost its lock never overwrites its successor's file.
  commitFile(target, content, { durable = false } = {}) {
    const staged = join(this.lockPath, `commit.${this.token}`);
    if (!this.held) return false;
    try {
      writeFileSync(staged, content, { mode: 0o600, flag: "wx", flush: durable });
      if (!this.held) {
        rmSync(staged, { force: true });
        return false;
      }
      const file = writeTargetOf(target);
      renameSync(staged, file);
      if (durable) flushDirectory(dirname(file));
      return true;
    } catch (error) {
      rmSync(staged, { force: true });
      if (error?.code === "ENOENT") return false;
      if (error?.code !== "EXDEV" || !this.held) throw error;
      // The target is a link to another file system, which no rename reaches.
      writeFileAtomic(target, content);
      return true;
    }
  }

  /** A lock that another process took over stays. */
  release() {
    if (this.#released) return;
    clearInterval(this.#timer);
    const owned = this.held;
    this.#released = true;
    if (owned) moveAside(this.lockPath, (moved) => readLockOwner(moved) === this.token, "released", this.token);
  }
}

export function tryLock(target, /** @type {LockOptions} */ { staleMs = 10_000, keepFresh = false } = {}) {
  const lockPath = lockPathFor(target);
  const token = `${process.pid}-${randomBytes(8).toString("hex")}`;
  if (!makeDir(lockPath)) {
    takeOverIfStale(lockPath, staleMs, token, keepFresh);
    if (!makeDir(lockPath)) return undefined;
  }
  try {
    writeFileSync(join(lockPath, OWNER_FILE), `${token}\n`, { mode: 0o600 });
  } catch (error) {
    removeDir(lockPath);
    throw error;
  }
  return new LockHandle(lockPath, token, staleMs, keepFresh);
}

/** @param {string} target @param {LockOptions} [options] */
export async function lock(target, { staleMs = 20_000, waitMs = 25_000, retryMs = 25, keepFresh = true, signal } = {}) {
  for (const deadline = Date.now() + waitMs; ;) {
    signal?.throwIfAborted();
    const handle = tryLock(target, { staleMs, keepFresh });
    if (handle) return handle;
    if (Date.now() >= deadline) throw new LockBusyError(target);
    await sleep(retryMs + Math.floor(Math.random() * retryMs));
  }
}
