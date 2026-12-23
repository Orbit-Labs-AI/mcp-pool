// A process of its own for the tests with several of them: node worker.mjs <job> <home> <count>. All begin together, when
// the file "go" appears.
import { existsSync, mkdirSync, rmdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { lock, lockPathFor } from "../../src/base/lock.mjs";
import { PoolConfig } from "../../src/store/config.mjs";
import { SignInStore } from "../../src/store/sign-ins.mjs";
import { Statistics } from "../../src/store/statistics.mjs";

const [job, home, rawCount] = process.argv.slice(2);
const count = Number(rawCount);
const shared = join(home, "shared");
const patient = { waitMs: 60_000, retryMs: 1, keepFresh: false };

const JOBS = {
  /** Counts calls and what they cost. */
  async spend() {
    const statistics = new Statistics(home);
    const pool = statistics.pool("exa");
    for (let i = 0; i < count; i++) {
      pool.started("primary");
      pool.charge("primary", { tool: "web_search_exa", cost: { reportedCost: 0.001 } });
      if (i % 10 === 0) await delay(0);
    }
    if (!(await statistics.file.flush({ waitMs: 60_000 }))) process.exitCode = 3;
  },

  /** Keeps the lock on state.json busy. */
  async hold() {
    for (let i = 0; i < count; i++) {
      const handle = await lock(join(home, "state.json"), { staleMs: 10_000, ...patient });
      await delay(15);
      handle.release();
      await delay(5);
    }
  },

  /** Enters a room that only one process may be in. */
  async enter() {
    const room = join(home, "room");
    for (let i = 0; i < count; i++) {
      const handle = await lock(shared, { staleMs: 2000, ...patient });
      try {
        mkdirSync(room);
        await delay(2);
        rmdirSync(room);
      } catch {
        process.exitCode = 2;
        return;
      } finally {
        handle.release();
      }
    }
  },

  /** Dies with the lock in its hands, again and again, as far as others can tell. */
  async abandon() {
    for (let i = 0; i < count; i++) {
      await lock(shared, { staleMs: 2000, ...patient });
      const past = new Date(Date.now() - 60_000);
      utimesSync(lockPathFor(shared), past, past);
      await delay(3);
    }
  },

  async addAccounts() {
    const config = new PoolConfig(home);
    for (let i = 0; i < count; i++) await config.addAccount("exa", `w${process.pid}-${i}`);
  },

  async signIn() {
    const store = SignInStore.in(home);
    for (let i = 0; i < count; i++) {
      const record = store.record(`exa-${process.pid}-${i}`, "https://mcp.example.com/mcp");
      await record.save({ tokens: { access_token: "a", refresh_token: "r" } });
    }
  },
};

while (!existsSync(join(home, "go"))) await delay(2);
await JOBS[job]();
