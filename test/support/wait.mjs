import { setTimeout as delay } from "node:timers/promises";

/** The first truthy answer of `check`; fails with `what` when there is none in time. */
export async function until(check, what, { timeoutMs = 5_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await delay(10);
  }
}
