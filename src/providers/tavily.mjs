import { roundSpend } from "../base/amounts.mjs";
import { accountKey, secondKey } from "../store/api-keys.mjs";
import { jsonContent, Provider, toAmount } from "./provider.mjs";

/** @import { Cost } from "./types.d.mts" */

const USAGE_URL = "https://api.tavily.com/usage";
const RESEARCH_CREDITS = { mini: 10, auto: 20, pro: 30 };

const rateOf = (depth) => (String(depth).toLowerCase() === "advanced" ? 2 : 1);
const instructed = (args) => (typeof args.instructions === "string" && args.instructions.trim() ? 2 : 1);
const limitOf = (args, most) => Math.max(1, Math.min(Number(args.limit ?? 50) || 50, most));

const PRICES = {
  extract: (urls, args) => (urls * rateOf(args.extract_depth)) / 5,
  map: (pages, args) => (pages * instructed(args)) / 10,
  crawl: (pages, args) => PRICES.map(pages, args) + PRICES.extract(pages, args),
};

const ESTIMATES = {
  __proto__: null,
  tavily_search: (args) => rateOf(args.search_depth),
  tavily_extract: (args) =>
    PRICES.extract(Array.isArray(args.urls) && args.urls.length > 0 ? args.urls.length : 1, args),
  tavily_map: (args) => PRICES.map(limitOf(args, 20), args),
  tavily_crawl: (args) => PRICES.crawl(limitOf(args, 10), args),
  tavily_research: (args) => RESEARCH_CREDITS[String(args.model || "auto").toLowerCase()] ?? 20,
};

const costOf = (/** @type {Cost} */ cost) => cost;
const reported = (credits) => costOf({ reportedCost: roundSpend(credits), source: "reported" });
const byFormula = (credits) => costOf({ estimatedCost: roundSpend(credits), source: "formula" });

/** Extract and map bill whole credits per batch. */
const batch = (meter, { args, items, credits }) => ({
  ...byFormula(PRICES[meter](items, args)),
  ...(credits === undefined ? {} : { reportedCost: roundSpend(credits) }),
  ...(credits > 0 ? { source: "reported" } : {}),
  meter,
});

const COSTS = {
  __proto__: null,
  tavily_search: ({ args, answer, credits }) =>
    credits === undefined
      ? byFormula(rateOf(answer("auto_parameters")?.search_depth || args.search_depth))
      : reported(credits),
  tavily_extract: (call) => batch("extract", call),
  tavily_map: (call) => batch("map", call),
  // Pages that came back were not free, even where the answer reports 0 credits.
  tavily_crawl: ({ args, items, credits }) => (credits > 0 ? reported(credits) : byFormula(PRICES.crawl(items, args))),
};

const numberOrNull = (value) => (typeof value === "number" ? value : null);

export class Tavily extends Provider {
  unit = "credits";
  /** Tavily allows ten looks in ten minutes. */
  balanceLastsMs = 300_000;

  format(amount) {
    return `${Number(amount || 0).toFixed(2)}cr`;
  }

  estimate(tool, args) {
    return roundSpend(ESTIMATES[tool.toLowerCase()]?.(args) ?? 1);
  }

  cost(tool, args, result) {
    let text;
    const answer = (field) => result?.structuredContent?.[field] ?? (text ??= jsonContent(result) ?? {})[field];
    const credits = toAmount(answer("usage")?.credits);
    const results = answer("results");
    const cost = COSTS[tool.toLowerCase()];
    if (cost) return cost({ args, answer, credits, items: Array.isArray(results) ? results.length : 0 });
    return credits === undefined ? super.cost(tool, args, result) : reported(credits);
  }

  balanceSource(account) {
    const own = account.authType === "api-key";
    if (!own && !account.usageApiKeyEnv && !account.usageKeychainService) return undefined;
    return {
      name: "Tavily /usage",
      url: USAGE_URL,
      headers() {
        const key = own ? accountKey(account) : secondKey(account, "usageApiKeyEnv", "usageKeychainService");
        return key ? { Authorization: `Bearer ${key}` } : undefined;
      },
      read(/** @type {Record<string, any>} */ data) {
        const { account: plan = {}, key = {} } = data;
        const planUsed = Number(plan.plan_usage) || 0;
        const paygoUsed = Number(plan.paygo_usage) || 0;
        const planLimit = numberOrNull(plan.plan_limit);
        const paygoLimit = numberOrNull(plan.paygo_limit);
        const extra = Math.max(0, paygoLimit ?? 0);
        const left = (limit, used) => Math.max(0, limit - used);
        return {
          provider: "tavily",
          unit: "credits",
          plan: plan.current_plan || null,
          used: roundSpend(planUsed + paygoUsed),
          limit: planLimit === null ? null : roundSpend(planLimit + extra),
          remaining: planLimit === null ? null : roundSpend(left(planLimit, planUsed) + left(extra, paygoUsed)),
          planUsed,
          planLimit,
          paygoUsed,
          paygoLimit,
          keyUsed: numberOrNull(key.usage),
          keyLimit: numberOrNull(key.limit),
        };
      },
    };
  }
}
