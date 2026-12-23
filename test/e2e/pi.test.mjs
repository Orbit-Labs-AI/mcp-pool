import assert from "node:assert/strict";
import test from "node:test";
import { Statistics } from "../../src/store/statistics.mjs";
import { configure, poolSettings, signIn, tokensOf } from "../support/home.mjs";
import { textOf } from "../support/model.mjs";
import { packedPackage } from "../support/packed.mjs";
import { piSandbox, piProgram } from "../support/sandbox.mjs";
import { Terminal } from "../support/terminal.mjs";
import { limitFirst, OAuthUpstream, Upstream } from "../support/upstream.mjs";

const pkg = packedPackage();

/** The real Pi with the package as npm installs it, over the pool exa. Its model can call the pool's tools directly. */
async function start(t, upstream, accounts, options = {}) {
  const pi = await piSandbox(t, options);
  await pi.cli(["install", pkg]);
  const home = pi.env.MCP_POOL_HOME;
  configure(home, { exa: poolSettings(upstream.url, accounts, { exposure: "direct" }) });
  const args = [
    "--offline",
    "--no-skills",
    "--no-context-files",
    "--no-prompt-templates",
    "--provider",
    "loopback",
    "--model",
    "fixture",
    "--no-session",
  ];
  return {
    home,
    print: (prompt) => pi.cli([...args, "-p", prompt]),
    terminal: () =>
      Terminal.start(t, {
        command: [process.execPath, piProgram, ...args, "--tui-mode", "fullscreen"],
        env: pi.env,
        cwd: pi.cwd,
        columns: 120,
      }),
  };
}

test("a model in Pi searches through the pool, and a limited account does not stop it", async (t) => {
  const upstream = await Upstream.start(t);
  upstream.answer = limitFirst();
  const respond = ({ messages, tools }) => {
    const last = messages.at(-1);
    if (last.role === "tool") return `The search says ${textOf(last)}`;
    const tool = tools.map((entry) => entry.function.name).find((name) => name.includes("web_search_exa"));
    return { tool, args: { query: "news" } };
  };
  const { home, print } = await start(t, upstream, [{ name: "primary" }, { name: "work" }], { respond });
  await signIn(home, "primary", upstream.url, "tok_p");
  await signIn(home, "work", upstream.url, "tok_w");
  const { stdout } = await print("Search for news");
  const [limited, taken] = upstream.tokens;
  assert.match(stdout, new RegExp(`The search says ok:${taken}`));
  const statsOf = (token) => new Statistics(home).pool("exa").of(token === "tok_p" ? "primary" : "work");
  assert.deepEqual([statsOf(limited).rateLimits, statsOf(taken).successes], [1, 1], "saved before Pi ended");
});

test("a person sees in Pi that an account was lost, and signs it in from /mcp-pool", async (t) => {
  const upstream = await OAuthUpstream.start(t);
  // This person's browser approves at once.
  const browser = `#!/bin/sh
exec "${process.execPath}" -e '
  const { searchParams } = new URL(process.argv[1]);
  fetch(searchParams.get("redirect_uri") + "?code=approved&state=" + searchParams.get("state"));
' "$1"\n`;
  const programs = { open: browser, "xdg-open": browser };
  const { home, terminal } = await start(t, upstream, [{ name: "primary" }], { programs });
  new Statistics(home).pool("exa").started("primary");

  const screen = terminal();
  await screen.see("an account has no valid sign-in and gets no calls");
  screen.send("/mcp-pool");
  await screen.see("MCP Multi-Account Pool (exa: 0/1 ready)");
  const choose = async (entry) => {
    await screen.see(entry);
    for (let attempts = 0; !screen.screen.includes(`→ ${entry}`); attempts++) {
      assert.ok(attempts < 20, `Could not select ${entry}\n${screen.screen}`);
      const previous = screen.screen;
      screen.key("Down");
      await screen.see((view) => view !== previous && view.includes("→"), "selection to move");
    }
    screen.key("Enter");
  };
  await choose("Sign in: exa account...");
  await choose("primary (not signed in)");
  await choose("Open the default browser automatically");
  await screen.see("[exa/primary] ✓ Signed in");
  assert.equal(tokensOf(home, "primary", upstream.url).refresh_token, "new-1");
  await screen.see("exa: 1/1 ready");
  screen.key("Escape");
  await screen.see((view) => !view.includes("MCP Multi-Account Pool"), "the closed menu");
  screen.send("/mcp-pool status");
  await screen.see(/- primary: ready \| spend=\$0\.0000/);
  await screen.exit();
});
