import assert from "node:assert/strict";
import test from "node:test";
import { homeWith, poolSettings, signIn } from "../support/home.mjs";
import { ServerProcess } from "../support/server.mjs";
import { Upstream } from "../support/upstream.mjs";
import { until } from "../support/wait.mjs";

test("a pool without an account answers, and tells its host when the first one brings the tools", async (t) => {
  const upstream = await Upstream.start(t);
  const home = homeWith(t, { exa: poolSettings(upstream.url, [{ name: "primary" }]) });
  const server = ServerProcess.start(t, home);
  await server.initialize();
  const names = async () => (await server.request("tools/list", {})).result.tools.map(({ name }) => name);
  assert.deepEqual(await names(), ["exa_pool_status"]);
  await signIn(home, "primary", upstream.url, "tok_a");
  const isNews = ({ method }) => method === "notifications/tools/list_changed";
  await until(() => server.notifications.some(isNews), "the news", { timeoutMs: 8_000 });
  assert.equal((await names()).length, 5);
});

test("a server connects the next call's account by itself once its host has stayed a while", async (t) => {
  const upstream = await Upstream.start(t);
  const home = homeWith(t, { exa: poolSettings(upstream.url) });
  await signIn(home, "primary", upstream.url, "tok_a");
  const first = ServerProcess.start(t, home);
  await first.initialize();
  await first.leave();
  const server = ServerProcess.start(t, home);
  await server.initialize();
  assert.equal(upstream.connections, 1);
  await until(() => upstream.connections === 2, "the connection", { timeoutMs: 8_000 });
});
