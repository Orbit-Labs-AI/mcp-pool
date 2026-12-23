import assert from "node:assert/strict";
import test from "node:test";
import { ACCOUNT_COMMANDS } from "../../src/commands/account-commands.mjs";
import { Command, CommandTable } from "../../src/commands/command.mjs";

const USAGE = "<pool> [account...] [--all] [--mode header|query] (--env <VAR> | --keychain <service>)";
const parse = (usage, ...given) => {
  const { args, options } = new Command("do", usage, "", () => {}).parse("mcp-pool", given);
  return { args, options };
};

test("the usage line of a command says how it is read", () => {
  assert.deepEqual(parse(USAGE, "exa", "--mode", "query", "work", "--all", "--env=KEY=1", "--", "--odd"), {
    args: ["exa", "work", "--odd"],
    options: { mode: "query", all: true, env: "KEY=1" },
  });
  assert.deepEqual(parse("<pool> <amount>|clear", "exa", "-5").args, ["exa", "-5"], "a number is no option");
});

test("a switch takes true and false, and nothing else", () => {
  assert.deepEqual(
    ["", "=true", "=no", "=0"].map((value) => parse("[--force]", `--force${value}`).options.force),
    [true, true, false, false],
  );
  assert.throws(() => parse("[--force]", "--force=maybe"), /--force is a switch/);
});

for (const { given, refused } of [
  { given: ["exa", "--dry-run"], refused: /"mcp-pool do" has no option --dry-run, so nothing was done/ },
  { given: ["exa", "-n"], refused: /has no option -n/ },
  { given: ["exa", "--mode"], refused: /--mode needs a value/ },
  { given: ["exa", "--env", "--all"], refused: /--env needs a value/ },
  { given: [], refused: /^Usage: mcp-pool do <pool> \[account\.\.\.\]/ },
])
  test(`"${given.join(" ")}" is refused before anything happens`, () =>
    assert.throws(() => parse(USAGE, ...given), { message: refused }));

test("a word too many is refused as well: it may be a typo in the name before it", () => {
  assert.throws(() => parse("<pool> <account>", "exa", "wo", "rk"), /Usage/);
});

test("completion offers commands, then pools, their accounts and the values of a choice", () => {
  const table = new CommandTable("/mcp-pool", ACCOUNT_COMMANDS);
  const valuesOf = (word, before) =>
    word === "pool" ? ["exa", "tavily"] : word === "account" ? [`${before[0]}-a`, `${before[0]}-b`] : [];
  const offered = (line) => table.complete(line, valuesOf).map(({ value }) => value);
  assert.deepEqual(offered("s"), ["status", "sync", "strategy", "set-spend", "set-budget"]);
  for (const finished of ["status", "status exa", "strategy exa least-spend"])
    assert.deepEqual(offered(finished), [], finished);
  assert.deepEqual(offered("login t"), ["login tavily"]);
  assert.deepEqual(offered("remove exa "), ["remove exa exa-a", "remove exa exa-b"]);
  assert.deepEqual(offered("strategy exa least-s"), ["strategy exa least-spend"]);
  assert.deepEqual(offered("weight exa a "), []);
  assert.deepEqual(offered("nonsense "), []);
});
