import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { lock, LockBusyError, lockPathFor, readLockOwner, tryLock } from "../../src/base/lock.mjs";
import { SharedJson } from "../../src/base/shared-json.mjs";
import { tempDir } from "../support/files.mjs";
import { ROOT } from "../support/home.mjs";

function target(t) {
  const folder = tempDir(t);
  const file = join(folder, "state.json");
  return { file, path: lockPathFor(file), left: () => readdirSync(folder).filter((name) => name.includes(".lock")) };
}

/** Makes a lock look as if its holder died `ms` ago. */
function age(path, ms) {
  const past = new Date(Date.now() - ms);
  utimesSync(path, past, past);
}

test("a lock admits one holder until it is released", (t) => {
  const { file, left } = target(t);
  const first = tryLock(file);
  assert.ok(first.held);
  assert.equal(tryLock(file), undefined);
  first.release();
  assert.equal(first.held, false);
  tryLock(file).release();
  assert.deepEqual(left(), []);
});

test("the lock of a dead holder is taken over, a fresh one is not", (t) => {
  const { file, path } = target(t);
  mkdirSync(path);
  assert.equal(tryLock(file, { staleMs: 1000 }), undefined);
  age(path, 5000);
  assert.ok(tryLock(file, { staleMs: 1000 }).held);
});

test("a holder that lost its lock leaves the next one's alone, and saves nothing", (t) => {
  const { file, path, left } = target(t);
  writeFileSync(file, "successor\n");
  const sleeper = tryLock(file);
  age(path, 60_000);
  const successor = tryLock(file, { staleMs: 1000 });
  assert.equal(sleeper.held, false);
  assert.equal(sleeper.commitFile(file, "stale\n"), false);
  const { ctimeNs } = statSync(path, { bigint: true });
  sleeper.release();
  assert.equal(statSync(path, { bigint: true }).ctimeNs, ctimeNs, "it was not moved, not even for a moment");
  assert.equal(readLockOwner(path), successor.token);
  assert.equal(readFileSync(file, "utf8"), "successor\n");
  assert.equal(successor.commitFile(file, "newer\n"), true);
  assert.equal(readFileSync(file, "utf8"), "newer\n");
  assert.deepEqual(readdirSync(path), ["owner"], "nothing is left staged");
  successor.release();
  assert.deepEqual(left(), []);
});

test("a lock that is moved away between the check and the save takes the file with it", (t) => {
  const { file, path } = target(t);
  const holder = tryLock(file);
  Object.defineProperty(holder, "held", {
    get() {
      const isHeld = readLockOwner(path) === this.token;
      if (existsSync(join(path, `commit.${this.token}`))) renameSync(path, `${path}.moved`);
      return isHeld;
    },
  });
  assert.equal(holder.commitFile(file, "late"), false);
  assert.equal(existsSync(file), false);
});

test("a lock that was taken anew between two looks at it is not taken over", (t) => {
  const { file, path } = target(t);
  const holder = tryLock(file);
  const { now } = Date;
  // It looks dead at the first look. By the second another process holds it.
  const looks = [60_000];
  t.mock.method(Date, "now", () => now() + (looks.shift() ?? 0));
  assert.equal(tryLock(file, { staleMs: 1000 }), undefined);
  assert.equal(readLockOwner(path), holder.token);
});

test("a change is refused when its lock was lost before it could be saved", async (t) => {
  const { file, path } = target(t);
  const shared = new SharedJson(file, { lock: { waitMs: 100 } });
  const losing = shared.change((content) => {
    content.changed = true;
    renameSync(path, `${path}.taken`);
  });
  await assert.rejects(losing, /Another process took over the lock on .*state\.json; nothing was saved/);
  assert.equal(existsSync(file), false);
});

test("a released lock saves nothing", (t) => {
  const { file } = target(t);
  const holder = tryLock(file);
  holder.release();
  assert.equal(holder.commitFile(file, "late"), false);
  assert.equal(existsSync(file), false);
});

test("what crashed holders left is tidied up by the next takeover", (t) => {
  const { file, path, left } = target(t);
  const remains = `${path}.stale-dead-1`;
  mkdirSync(remains);
  writeFileSync(join(remains, "owner"), "dead");
  mkdirSync(path);
  for (const old of [remains, path]) age(old, 60_000);
  tryLock(file, { staleMs: 1000 }).release();
  assert.deepEqual(left(), []);
});

test("waiting for a busy lock keeps the process answering, and ends", async (t) => {
  const { file } = target(t);
  tryLock(file);
  let ticks = 0;
  const ticker = setInterval(() => ticks++, 5);
  t.after(() => clearInterval(ticker));
  await assert.rejects(lock(file, { waitMs: 120, retryMs: 10 }), LockBusyError);
  assert.ok(ticks >= 5, `${ticks} ticks while it waited`);
});

test("nothing waits in a way that stops the whole process", () => {
  for (const folder of ["src", "pi"])
    for (const name of readdirSync(join(ROOT, folder), { recursive: true }).filter((file) => file.endsWith(".mjs")))
      assert.doesNotMatch(readFileSync(join(ROOT, folder, name), "utf8"), /Atomics\.wait/, name);
});
