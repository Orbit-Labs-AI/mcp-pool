import assert from "node:assert/strict";
import test from "node:test";
import { hasTomlTable, removeTomlTable, setTomlKeys, tomlTablesWithCommand } from "../../src/setup/toml.mjs";

/** A config file as people write them. Every line of it but mcp-pool's own keys has to stay as it is. */
const CONFIG = `model = "gpt" # the default
developer_instructions = """
First paragraph.



[mcp_servers.exa]
command = "in a string"
"""
notify = [
  ["a", "]"], # [mcp_servers.exa]
  ["b"]
]

# Exa, through mcp-pool
[mcp_servers.exa]
command = '/old/mcp-pool'   # started by mcp-pool
enabled_tools = ["web_search_exa"] # set by the user
args = [
  "serve", # the pool:
  "exa",
]
tool_timeout_sec = 120 # seconds
env = { MCP_POOL_NODE = "/opt/node" }

[mcp_servers.exa.tools.web_search_exa]
approval_mode = "approve"

# Fast profile: do not remove, used by the nightly job
[profiles.fast]
model = "gpt-mini"
`;
const EXA = ["mcp_servers", "exa"];

test("setting keys of a table changes their values and nothing else", () => {
  const entries = { command: "/new/mcp-pool", args: ["serve", "exa"], startup_timeout_sec: 30, tool_timeout_sec: 900 };
  const updated = setTomlKeys(CONFIG, EXA, entries);
  assert.equal(
    updated,
    CONFIG.replace("'/old/mcp-pool'", '"/new/mcp-pool"')
      .replace('  "exa",\n]\n', '  "exa",\n]\nstartup_timeout_sec = 30\n')
      .replace("tool_timeout_sec = 120", "tool_timeout_sec = 900"),
  );
  assert.equal(setTomlKeys(updated, EXA, entries), updated, "a second time changes nothing");
});

test("a table that is missing is added at the end, with its keys in order", () => {
  const added = setTomlKeys('model = "gpt"\n\n\n', ["mcp_servers", "node repl"], { args: ["a"], command: "x" });
  assert.equal(added, 'model = "gpt"\n\n[mcp_servers."node repl"]\nargs = ["a"]\ncommand = "x"\n');
  assert.equal(setTomlKeys("", ["a"], { b: 1 }), "[a]\nb = 1\n");
  assert.equal(setTomlKeys("[a]\n", ["a"], { b: 1, c: 2 }), "[a]\nb = 1\nc = 2\n");
});

test("removing a table takes those below it along and leaves the comment above the next one", () => {
  const start = CONFIG.indexOf("[mcp_servers.exa]\ncommand = '");
  assert.equal(removeTomlTable(CONFIG, EXA), CONFIG.slice(0, start) + CONFIG.slice(CONFIG.indexOf("# Fast profile")));
  assert.equal(removeTomlTable("[a]\nx = 1\n\n[a.b]\ny = 2\n", ["a"]), "");
});

test("tables are found by their headers and keys, not by text that looks like one", () => {
  assert.deepEqual(tomlTablesWithCommand(CONFIG, "mcp_servers", "/old/mcp-pool"), ["exa"]);
  assert.deepEqual(tomlTablesWithCommand('[mcp_servers."node_repl"]\ncommand = "x"\n', "mcp_servers", "x"), [
    "node_repl",
  ]);
  assert.equal(hasTomlTable(CONFIG, EXA), true);
  assert.equal(hasTomlTable('text = """\n[mcp_servers.exa]\n"""\n', EXA), false);
  assert.equal(hasTomlTable('[mcp_servers]\nexa = { command = "npx" }\n', EXA), true);
});
