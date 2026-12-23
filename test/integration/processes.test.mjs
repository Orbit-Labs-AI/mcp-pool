import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { readJson, tempDir } from "../support/files.mjs";

const WORKER = resolve(import.meta.dirname, "../support/worker.mjs");

/** Runs jobs, each `[name, count]` in a process of its own, all at the same time. */
async function together(home, jobs) {
  const running = jobs.map(([name, count]) => {
    const child = spawn(process.execPath, [WORKER, name, home, String(count)], { stdio: ["ignore", "ignore", "pipe"] });
    let errors = "";
    child.stderr.on("data", (chunk) => (errors += chunk));
    return new Promise((done) => child.on("exit", (code) => done({ name, code, errors })));
  });
  writeFileSync(join(home, "go"), "");
  for (const { name, code, errors } of await Promise.all(running)) assert.equal(code, 0, `${name}: ${errors}`);
}
const many = (count, job) => Array.from({ length: count }, () => job);

test("six processes that count into a busy state.json lose nothing", async (t) => {
  const home = tempDir(t);
  await together(home, [...many(6, ["spend", 150]), ["hold", 40]]);
  const { requests, spend, costByTool } = readJson(join(home, "state.json")).pools.exa.accounts.primary;
  assert.deepEqual([requests, spend, costByTool.web_search_exa.calls], [900, 0.9, 900]);
});

test("processes that race to take over a dead holder's lock never hold it together", async (t) => {
  await together(tempDir(t), [...many(8, ["enter", 80]), ...many(2, ["abandon", 40])]);
});

test("a corrupt state.json is rebuilt while several processes write to it", async (t) => {
  const home = tempDir(t);
  writeFileSync(join(home, "state.json"), '{"pools": {"exa": ');
  await together(home, many(3, ["spend", 50]));
  assert.equal(readJson(join(home, "state.json")).pools.exa.accounts.primary.requests, 150);
});

test("accounts and sign-ins that six processes add at the same time are all kept", async (t) => {
  const home = tempDir(t);
  await together(home, many(3, ["addAccounts", 40]).concat(many(3, ["signIn", 40])));
  const names = readJson(join(home, "config.json")).pools.exa.accounts.map(({ name }) => name);
  assert.equal(new Set(names).size, 120);
  assert.equal(Object.keys(readJson(join(home, "auth.json"))).length, 120);
});
