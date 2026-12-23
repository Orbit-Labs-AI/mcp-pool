import { dirname } from "node:path";
import { McpRefreshLockBusyError } from "../../vendor/pi-mcp.mjs";
import { ensureDir } from "../base/files.mjs";
import { lock, LockBusyError } from "../base/lock.mjs";

const LOCK = { staleMs: 20_000, waitMs: 25_000, retryMs: 100, keepFresh: true };

/** The token refreshes this process makes itself. Servers leave theirs to a process of its own. */
const running = new Set();
let leaving = false;

export async function withRefreshLock(file, refresh) {
  ensureDir(dirname(file));
  const handle = await lock(file, LOCK).catch((error) => {
    throw error instanceof LockBusyError ? new McpRefreshLockBusyError() : error;
  });
  const work = (async () => {
    if (leaving) throw new McpRefreshLockBusyError();
    return refresh();
  })();
  running.add(work);
  try {
    return await work;
  } finally {
    running.delete(work);
    handle.release();
  }
}

// A refresh token is spent when the provider answers: a process that exits before it saved the answer signs the account
// out for good. Once this one is the `last` to leave, no other refresh starts.
export async function refreshesSettled({ waitMs = 10_000, last = false } = {}) {
  leaving ||= last;
  if (running.size === 0) return;
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  await Promise.race([Promise.allSettled(running), deadline]);
  clearTimeout(timer);
}
