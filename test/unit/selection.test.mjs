import assert from "node:assert/strict";
import test from "node:test";
import { Load } from "../../src/pool/load.mjs";
import { bestOf, totalWeight, turnOf } from "../../src/pool/selection.mjs";

const money = (spent, reserved = 0, remaining = null, limit = null) => ({ spent, reserved, remaining, limit });

/** The names of the accounts that may take the next call. */
function best(accounts, { strategy = "least-spend", running = {} } = {}) {
  const candidates = Object.entries(accounts).map(([name, [weight, state]]) => ({ name, weight, state }));
  const calls = (name) => running[name] ?? 0;
  return bestOf(candidates, { strategy, calls, money: ({ state }) => state }).map(({ name }) => name);
}

test("the fewest running calls for its weight win, and equals take turns by weight", () => {
  const accounts = { a: [2, money(0)], b: [1, money(9)], c: [1, money(0)] };
  const strategy = "least-in-flight-rr";
  assert.deepEqual(best(accounts, { strategy }), ["a", "b", "c"], "what they spent does not count");
  assert.deepEqual(best(accounts, { strategy, running: { a: 1 } }), ["b", "c"]);
  assert.deepEqual(best(accounts, { strategy, running: { a: 2, b: 1, c: 1 } }), ["a", "b", "c"]);
  const equals = [
    { name: "a", weight: 2 },
    { name: "b", weight: 1 },
    { name: "c", weight: 1 },
  ];
  const turns = Array.from({ length: 5 }, (_, slot) => turnOf(equals, slot % totalWeight(equals)).name);
  assert.deepEqual(turns, ["a", "a", "b", "c", "a"]);
});

for (const { by, accounts, winner } of [
  {
    by: "what they spent for their weight",
    winner: "c",
    accounts: { a: [1, money(0.5)], b: [1, money(0.1)], c: [2, money(0.16)] },
  },
  {
    by: "what their running calls will add",
    winner: "b",
    accounts: { a: [1, money(0.5)], b: [1, money(0.1)], c: [2, money(0.16, 0.2)] },
  },
  {
    by: "the part of their limit they used, when all have one",
    winner: "b",
    accounts: {
      a: [1, money(500, 0, 500, 1000)],
      b: [1, money(200, 0, 800, 1000)],
      c: [2, money(3000, 0, 1000, 4000)],
    },
  },
  {
    by: "what is left for their weight, when only that is known of all",
    winner: "b",
    accounts: { a: [1, money(0, 0, 3)], b: [1, money(0, 0, 8.5)], c: [2, money(0, 0, 10)] },
  },
])
  test(`least-spend compares accounts by ${by}`, () => assert.deepEqual(best(accounts), [winner]));

test("an account that is behind catches up, but a burst does not all go to it", () => {
  const accounts = Object.fromEntries(
    ["behind", "b", "c", "d", "e"].map((name) => [name, [1, money(name === "behind" ? 1 : 2)]]),
  );
  assert.deepEqual(best(accounts), ["behind"]);
  const running = {};
  for (let i = 0; i < 20; i++) {
    const [name] = best(accounts, { running });
    running[name] = (running[name] ?? 0) + 1;
  }
  assert.ok(running.behind <= 8, `at once it got ${running.behind} of 20`);
  for (const name of ["b", "c", "d", "e"]) assert.ok(running[name] >= 3, name);
});

test("a call counts for its account until it ends, once", () => {
  const load = new Load();
  const [first, second] = [load.reserve("a", 0.1), load.reserve("a", 0.2)];
  load.reserve("b", 5);
  assert.deepEqual([load.calls("a"), load.cost("a")], [2, 0.3]);
  first();
  first();
  assert.deepEqual([load.calls("a"), load.cost("a")], [1, 0.2]);
  second();
  assert.deepEqual([load.calls("a"), load.cost("a"), load.calls("b")], [0, 0, 1]);
});
