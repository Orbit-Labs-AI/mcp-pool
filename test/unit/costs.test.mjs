import assert from "node:assert/strict";
import test from "node:test";
import { runOf } from "../../src/providers/exa-runs.mjs";
import { providerOf } from "../../src/providers/index.mjs";
import { says } from "../support/upstream.mjs";

const [exa, tavily] = [providerOf("exa"), providerOf("tavily")];
const usage = (costDollars) => ({ _meta: { "ai.exa/usage": { costDollars } } });
const json = (value) => says(JSON.stringify(value));

for (const { what, provider = exa, tool, args = {}, result, cost } of [
  {
    what: "the usage Exa reports",
    tool: "web_search_exa",
    result: usage(0.007),
    cost: { reportedCost: 0.007, source: "reported" },
  },
  {
    what: "the total of a finished run",
    tool: "agent_run",
    result: { structuredContent: { status: "completed", costDollars: { total: 0.125 } } },
    cost: { reportedCost: 0.125, source: "reported" },
  },
  {
    what: "a cost that stands in the text only",
    tool: "web_search_exa",
    result: json({ costDollars: { total: "0.02" } }),
    cost: { reportedCost: 0.02, source: "reported" },
  },
  {
    what: "a run that goes on, which says later what it cost",
    tool: "agent_run",
    result: { structuredContent: { id: "agent_run_1", status: "running" } },
    cost: { estimatedCost: 0, source: "none" },
  },
  {
    what: "a search of Tavily at the usual depth",
    provider: tavily,
    tool: "tavily_search",
    args: { search_depth: "fast" },
    result: json({}),
    cost: { estimatedCost: 1, source: "formula" },
  },
  {
    what: "a search that Tavily deepened by itself",
    provider: tavily,
    tool: "tavily_search",
    result: json({ auto_parameters: { search_depth: "advanced" } }),
    cost: { estimatedCost: 2, source: "formula" },
  },
  {
    what: "research whose credits Tavily reports",
    provider: tavily,
    tool: "tavily_research",
    args: { model: "pro" },
    result: json({ usage: { credits: 42 } }),
    cost: { reportedCost: 42, source: "reported" },
  },
  {
    what: "crawled pages, which are not free where 0 credits are reported",
    provider: tavily,
    tool: "tavily_crawl",
    result: { structuredContent: { results: [{ url: "a" }, { url: "b" }], usage: { credits: 0 } } },
    cost: { estimatedCost: 0.6, source: "formula" },
  },
  {
    what: "a batch of URLs, with the credits reported and what the formula says",
    provider: tavily,
    tool: "tavily_extract",
    args: { extract_depth: "advanced" },
    result: { structuredContent: { results: [{ url: "a" }], usage: { credits: 1 } } },
    cost: { reportedCost: 1, estimatedCost: 0.4, source: "reported", meter: "extract" },
  },
  {
    what: "a call to a service nobody described",
    provider: providerOf("brave"),
    tool: "search",
    result: says("ok"),
    cost: { estimatedCost: 1, source: "estimated" },
  },
]) {
  test(`the cost of ${what}`, () => assert.deepEqual(provider.cost(tool, args, result), cost));
}

test("a call reserves what it will probably cost, never more than its own budget", () => {
  const estimates = [
    [exa, "web_search_exa", {}, 0.007],
    [exa, "web_search_advanced_exa", { type: "fast", numResults: 20, enableSummary: true }, 0.034],
    [exa, "web_fetch_exa", { urls: ["a", "b", "c"] }, 0.003],
    [exa, "agent_run", { effort: "high" }, 0.3],
    [exa, "agent_run", { effort: "high", budget: { maxCostDollars: 0.1 } }, 0.1],
    [exa, "agent_run_status", { runId: "agent_run_1" }, 0.01],
    [tavily, "tavily_extract", { urls: ["a", "b", "c", "d", "e"] }, 1],
    [tavily, "tavily_crawl", { limit: 100, instructions: "only docs" }, 4],
    [tavily, "tavily_research", {}, 20],
  ];
  for (const [provider, tool, args, cost] of estimates) assert.equal(provider.estimate(tool, args), cost, tool);
});

test("an Exa run is known by its ID, not by a tool's name or an ID that a search result quotes", () => {
  const runs = [
    ["agent_run", { query: "q" }, { structuredContent: { id: "agent_run_xyz123" }, content: [] }, "agent_run_xyz123"],
    ["agent_run_status", { runId: "agent_run_abc" }, says("still running"), "agent_run_abc"],
    ["agent_run", {}, says("Check it with agent_run_status and agent_run_01k999."), "agent_run_01k999"],
    ["agent_run", {}, says("no run"), undefined],
    ["web_search_exa", {}, says("The docs show agent_run_01k999"), undefined],
  ];
  for (const [tool, args, result, run] of runs) assert.equal(runOf(tool, args, result), run);
});
