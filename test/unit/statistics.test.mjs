import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tryLock } from "../../src/base/lock.mjs";
import { Statistics } from "../../src/store/statistics.mjs";
import { unsavedNote } from "../../src/words/status.mjs";
import { readJson, tempDir } from "../support/files.mjs";

const SEARCH = { tool: "web_search_exa" };

function start(t, options) {
  const home = tempDir(t);
  const open = () => new Statistics(home, options);
  const statistics = open();
  const file = join(home, "state.json");
  const pool = statistics.pool("exa");
  const spend = (reportedCost, account = "primary") => pool.charge(account, { ...SEARCH, cost: { reportedCost } });
  return {
    statistics,
    open,
    pool,
    file,
    spend,
    saved: (account = "primary") => readJson(file).pools.exa.accounts[account],
  };
}
const moneyOf = ({ spend, reportedSpend, estimatedSpend }) => [spend, reportedSpend, estimatedSpend];

test("a run is charged once, however often it is looked up, and its first estimate gives way to what it reports", (t) => {
  const { pool } = start(t);
  const look = (cost) => pool.charge("primary", { tool: "agent_run", runId: "agent_run_x", cost });
  assert.equal(look({ estimatedCost: 0.05 }), 0.05);
  assert.deepEqual(moneyOf(pool.of("primary")), [0.05, 0, 0.05]);
  assert.equal(look({ reportedCost: 0.03 }), -0.02);
  assert.deepEqual(moneyOf(pool.of("primary")), [0.03, 0.03, 0]);
  for (const reportedCost of [0, 0.05, 0.12, 0.12]) look({ reportedCost });
  assert.deepEqual(moneyOf(pool.of("primary")), [0.12, 0.12, 0]);
  look({ estimatedCost: 0.5 });
  assert.equal(pool.of("primary").spend, 0.12, "an estimate adds nothing to a run that is known");
});

test("credits that Tavily bills per batch add up to what it reports in the end", (t) => {
  const { pool } = start(t);
  const extract = (reportedCost, estimatedCost) =>
    pool.charge("primary", { tool: "tavily_extract", cost: { reportedCost, estimatedCost, meter: "extract" } });
  for (let i = 0; i < 4; i++) extract(0, 0.2);
  assert.deepEqual(moneyOf(pool.of("primary")), [0.8, 0, 0.8]);
  extract(1, 0.2);
  assert.deepEqual(moneyOf(pool.of("primary")), [1, 1, 0]);
  extract(1, 1.4);
  extract(1, 0.6);
  const stats = pool.of("primary");
  assert.deepEqual([...moneyOf(stats), stats.costByTool.tavily_extract.calls], [3, 3, 0, 7]);
});

test("a success ends the failures from before its request, not one that a later call met", (t) => {
  const { pool } = start(t);
  const startedAt = Date.now() - 1_000;
  pool.failed("primary", { kind: "quota", cooldownMs: 600_000, message: "quota" });
  pool.answered("primary", { startedAt });
  assert.ok(pool.of("primary").cooldownUntil > Date.now());
  pool.answered("primary", { startedAt: Date.now() + 1 });
  const { cooldownUntil, cooldownReason, lastError, quotaErrors, successes } = pool.of("primary");
  assert.deepEqual([cooldownUntil, cooldownReason, lastError, quotaErrors, successes], [0, null, null, 1, 2]);
});

test("a short pause does not cut a long rest short", (t) => {
  const { pool } = start(t);
  pool.failed("primary", { kind: "quota", cooldownMs: 600_000 });
  const { cooldownUntil } = pool.of("primary");
  pool.failed("primary", { kind: "transient", cooldownMs: 15_000 });
  assert.deepEqual([pool.of("primary").cooldownUntil, pool.of("primary").cooldownReason], [cooldownUntil, "quota"]);
});

test("a balance keeps what was spent since it was asked for, and an older answer does not replace it", (t) => {
  const { pool, spend } = start(t);
  const balance = () => [pool.of("primary").remoteBalance.remaining, pool.of("primary").postBalanceSpend];
  pool.told("primary", { remoteBalance: { remaining: 20, fetchedAt: 2_000 }, spendAtRequest: 0 });
  spend(1);
  pool.told("primary", { remoteBalance: { remaining: 25, fetchedAt: 1_000 }, spendAtRequest: 0 });
  assert.deepEqual(balance(), [20, 1]);
  spend(2);
  pool.told("primary", { remoteBalance: { remaining: 19, fetchedAt: 3_000 }, spendAtRequest: 1 });
  assert.deepEqual(balance(), [19, 2]);
});

test("the spend can be corrected, and counts on from there", (t) => {
  const { pool, spend } = start(t);
  spend(1.5);
  assert.deepEqual(pool.calibrate("primary", 1), { spend: 1.5, spendOffset: -0.5, effectiveSpend: 1 });
  spend(0.25);
  const stats = pool.of("primary");
  assert.equal(stats.spend + stats.spendOffset, 1.25);
});

test("a reset forgets the counts, but neither the owners of runs nor the names of teams", (t) => {
  const { statistics, pool, spend } = start(t);
  spend(1);
  spend(1, "work");
  pool.ownsRun("primary", "agent_run_1");
  pool.told("primary", { teamInfo: { name: "Research" } });
  statistics.pool("tavily").started("primary");
  statistics.reset("exa");
  assert.deepEqual([pool.of("primary").spend, pool.of("primary").teamInfo.name], [0, "Research"]);
  assert.deepEqual([pool.of("work"), pool.ownerOf("agent_run_1")], [{}, "primary"]);
  assert.equal(statistics.pool("tavily").of("primary").requests, 1);
  statistics.reset();
  assert.deepEqual(statistics.pool("tavily").of("primary"), {});
});

test("a removed account is forgotten with its runs", (t) => {
  const { pool, spend } = start(t);
  pool.answered("gone", { startedAt: 0, tool: "agent_run", runId: "agent_run_1", cost: { reportedCost: 0.1 } });
  spend(0.2, "kept");
  pool.forget("gone");
  const { accounts, runAffinity, runSpend } = pool.current;
  assert.deepEqual([Object.keys(accounts), runAffinity, runSpend], [["kept"], {}, {}]);
});

test("runs are remembered for a week, and the newest 500 of them", (t) => {
  const { pool, file } = start(t);
  const day = 24 * 60 * 60 * 1000;
  const run = (age) => ({ account: "primary", updatedAt: Date.now() - age });
  const many = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`agent_run_${i}`, run(i * 1000)]));
  const runAffinity = { ...many, agent_run_old: run(8 * day) };
  writeFileSync(file, JSON.stringify({ pools: { exa: { accounts: {}, runAffinity } } }));
  assert.deepEqual([pool.ownerOf("agent_run_599"), pool.ownerOf("agent_run_old")], ["primary", undefined]);
  pool.ownsRun("primary", "agent_run_new");
  const kept = Object.keys(readJson(file).pools.exa.runAffinity);
  assert.deepEqual([kept.length, kept.includes("agent_run_498"), kept.includes("agent_run_499")], [500, true, false]);
});

test("an update that finds the file locked is answered at once and saved when the lock is free", async (t) => {
  const { statistics, pool, file, spend, saved } = start(t);
  pool.started("primary");
  const other = tryLock(file);
  assert.equal(spend(0.007), 0.007);
  assert.deepEqual([pool.health.pendingUpdates, saved().spend, pool.of("primary").spend], [1, 0, 0.007]);
  other.release();
  await statistics.saved();
  assert.deepEqual([pool.health.pendingUpdates, saved().spend], [0, 0.007]);
});

test("what waited is added to what others saved meanwhile", async (t) => {
  const { statistics, open, file, spend, saved } = start(t);
  const other = tryLock(file);
  spend(0.1);
  other.release();
  open()
    .pool("exa")
    .charge("primary", { ...SEARCH, cost: { reportedCost: 0.2 } });
  await statistics.saved();
  assert.deepEqual([saved().spend, saved().costByTool.web_search_exa.calls], [0.3, 2]);
});

test("more updates than the queue holds are counted as lost", async (t) => {
  const { statistics, pool, file, saved } = start(t, { maxPending: 3 });
  const other = tryLock(file);
  for (let i = 0; i < 5; i++) pool.started("primary");
  assert.deepEqual([pool.health.pendingUpdates, pool.health.droppedUpdates], [3, 2]);
  other.release();
  await statistics.saved();
  assert.equal(saved().requests, 3);
});

test("a corrupt state.json is rebuilt, and one that cannot be read right now keeps its history", async (t) => {
  const { statistics, pool, file, spend, saved } = start(t);
  writeFileSync(file, "{ not json");
  spend(0.5);
  assert.deepEqual([saved().spend, pool.health.recoveredCorruptState], [0.5, 1]);
  const history = readFileSync(file, "utf8");
  chmodSync(file, 0o000);
  spend(0.25);
  chmodSync(file, 0o600);
  assert.equal(readFileSync(file, "utf8"), history);
  assert.equal(pool.health.pendingUpdates, 1);
  await statistics.saved();
  assert.equal(saved().spend, 0.75);
});

test("two processes that wait for the file take different turns", async (t) => {
  const { open, pool, file } = start(t);
  pool.started("primary");
  const holder = tryLock(file);
  const slots = Promise.all([pool.nextSlot(2), open().pool("exa").nextSlot(2)]);
  setTimeout(() => holder.release(), 30);
  assert.deepEqual((await slots).sort(), [0, 1]);
});

test("the status says when statistics wait or were lost, and nothing otherwise", () => {
  const fine = { pendingUpdates: 0, droppedUpdates: 0, recoveredCorruptState: 0, lastError: null };
  assert.equal(unsavedNote(fine), undefined);
  assert.equal(
    unsavedNote({ ...fine, pendingUpdates: 2, droppedUpdates: 1, lastError: "Lock is busy" }),
    "Statistics of this process: 2 update(s) waiting for the state lock, 1 update(s) lost (last error: Lock is busy)",
  );
});
