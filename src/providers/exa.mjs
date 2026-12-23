import { roundSpend } from "../base/amounts.mjs";
import { secondKey } from "../store/api-keys.mjs";
import { isRunId } from "./exa-runs.mjs";
import { fetchJson, jsonContent, Provider, toAmount } from "./provider.mjs";

const CREDITS_URL = "https://admin-api.exa.ai/team-management/credits";
const TEAM_URL = "https://api.exa.ai/websets/v0/teams/me";
const RUN_USD = { minimal: 0.015, low: 0.05, medium: 0.12, high: 0.3, xhigh: 0.6, ultra: 1, auto: 0.15 };
const QUICK_SEARCHES = ["lite", "instant", "fast"];

const resultsOf = (args) => Math.max(1, Number(args.numResults ?? 10) || 10);
const furtherResults = (args) => Math.max(0, resultsOf(args) - 10) * 0.001;
const pages = (args) => (Array.isArray(args.urls) && args.urls.length > 0 ? args.urls.length : 1) * 0.001;

function advancedSearch(args) {
  const base = QUICK_SEARCHES.includes(String(args.type).toLowerCase()) ? 0.004 : 0.007;
  return base + furtherResults(args) + (args.enableSummary ? resultsOf(args) * 0.001 : 0);
}

function agentRun(args) {
  const usual = RUN_USD[String(args.effort || "low").toLowerCase()] ?? 0.1;
  return Math.min(usual, toAmount(args.budget?.maxCostDollars) ?? usual);
}

const PRICES = {
  __proto__: null,
  web_fetch_exa: pages,
  crawling_exa: pages,
  web_search_advanced_exa: advancedSearch,
  agent_run: agentRun,
};

const dollars = (cost) => toAmount(cost) ?? toAmount(cost?.total);

export class Exa extends Provider {
  unit = "usd";
  apiKey = { mode: "header", header: "x-api-key", queryParam: "exaApiKey" };

  format(amount) {
    return `$${Number(amount || 0).toFixed(4)}`;
  }

  estimate(tool, args) {
    // A look at a run that is under way costs little more.
    if (isRunId(args.runId)) return 0.01;
    const name = tool.toLowerCase();
    return roundSpend(PRICES[name]?.(args) ?? 0.007 + (name.includes("search") ? furtherResults(args) : 0));
  }

  /** @returns {import("./types.d.mts").Cost} */
  cost(tool, args, result) {
    const said =
      dollars(result?._meta?.["ai.exa/usage"]?.costDollars) ??
      dollars(result?.structuredContent?.costDollars) ??
      dollars(jsonContent(result)?.costDollars);
    if (said !== undefined) return { reportedCost: roundSpend(said), source: "reported" };
    const { id, status } = result?.structuredContent ?? {};
    // A run that goes on says later what it cost.
    if (isRunId(id) && status === "running") return { estimatedCost: 0, source: "none" };
    return super.cost(tool, args, result);
  }

  balanceSource(account) {
    if (!account.balanceApiKeyEnv && !account.balanceKeychainService) return undefined;
    return {
      name: "Exa /team-management/credits",
      url: CREDITS_URL,
      headers() {
        const key = secondKey(account, "balanceApiKeyEnv", "balanceKeychainService");
        return key ? { "x-api-key": key } : undefined;
      },
      read(data) {
        const remaining = toAmount(data.credits_usd);
        return {
          provider: "exa",
          unit: "usd",
          remaining: remaining === undefined ? null : roundSpend(remaining),
          limit: null,
          used: null,
          expiringCredits: Array.isArray(data.expiring_credits) ? data.expiring_credits : [],
          generatedAt: data.metadata?.generated_at || null,
        };
      },
    };
  }

  async teamOf(bearer) {
    const { id, name, concurrency, limits } = await fetchJson(TEAM_URL, { Authorization: `Bearer ${bearer}` }, 8_000);
    return { id: id || null, name: name || null, concurrency: concurrency || null, limits: limits || null };
  }
}
