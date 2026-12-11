// Cost model: pre-call reservations and post-call spend, in USD for Exa and credits for Tavily.
export const SUPPORTED_STRATEGIES = ["least-in-flight-rr", "least-spend"];
export const DEFAULT_BALANCE_REFRESH_SECONDS = 300;

const STRATEGY_ALIASES = new Map([
  ["least-spend", "least-spend"],
  ["spend-balanced", "least-spend"],
  ["cost-balanced", "least-spend"],
  ["cost", "least-spend"],
  ["least-in-flight-rr", "least-in-flight-rr"],
  ["rr", "least-in-flight-rr"],
  ["round-robin", "least-in-flight-rr"],
]);

export function normalizeStrategy(strategy) {
  if (!strategy) {
    return "least-in-flight-rr";
  }
  const normalized = STRATEGY_ALIASES.get(String(strategy).trim().toLowerCase());
  if (!normalized) {
    throw new Error(`Unsupported strategy "${strategy}". Supported strategies: ${SUPPORTED_STRATEGIES.join(", ")}.`);
  }
  return normalized;
}

const COST_META = {
  exa: { unit: "usd", symbol: "$", prefix: true, decimals: 4 },
  tavily: { unit: "credits", symbol: "cr", prefix: false, decimals: 2 },
};
const DEFAULT_COST_META = { unit: "units", symbol: "u", prefix: false, decimals: 3 };

function lower(value) {
  return String(value ?? "").toLowerCase();
}

export function getPoolCostMeta(provider) {
  return COST_META[lower(provider)] ?? DEFAULT_COST_META;
}

export function formatCost(amount, provider) {
  const n = Number(amount || 0);
  const meta = getPoolCostMeta(provider);
  const rounded = (Number.isFinite(n) ? n : 0).toFixed(meta.decimals);
  return meta.prefix ? `${meta.symbol}${rounded}` : `${rounded}${meta.symbol}`;
}

export function roundSpend(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    return 0;
  }
  return Math.round(n * 1_000_000) / 1_000_000;
}

export function parseFiniteNonNegative(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function extractExaCostNumber(value) {
  return parseFiniteNonNegative(value) ?? parseFiniteNonNegative(value?.total);
}

function tryParseJsonText(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The first text content block that holds a JSON object, parsed. */
function tryParseFirstJsonContent(result) {
  if (!Array.isArray(result?.content)) {
    return undefined;
  }
  for (const block of result.content) {
    const parsed = typeof block?.text === "string" ? tryParseJsonText(block.text) : undefined;
    if (parsed) {
      return parsed;
    }
  }
  return undefined;
}

const EXA_AGENT_EFFORT_ESTIMATE_USD = {
  minimal: 0.015,
  low: 0.05,
  medium: 0.12,
  high: 0.3,
  xhigh: 0.6,
  ultra: 1,
  auto: 0.15,
};
const TAVILY_RESEARCH_MODEL_ESTIMATE_CREDITS = { mini: 10, auto: 20, pro: 30 };
const FAST_EXA_SEARCH_TYPES = new Set(["lite", "instant", "fast"]);

function urlCount(args) {
  return Array.isArray(args.urls) && args.urls.length > 0 ? args.urls.length : 1;
}

function resultCount(args) {
  return Math.max(1, Number(args.numResults ?? 10) || 10);
}

function extraResultsCost(args) {
  return Math.max(0, resultCount(args) - 10) * 0.001;
}

function depthRate(depth) {
  return lower(depth || "basic") === "advanced" ? 2 : 1;
}

function instructionsRate(args) {
  return typeof args.instructions === "string" && args.instructions.trim() ? 2 : 1;
}

function clampedLimit(args, max) {
  return Math.max(1, Math.min(Number(args.limit ?? 50) || 50, max));
}

function estimateExaAdvancedSearch(args) {
  const base = FAST_EXA_SEARCH_TYPES.has(lower(args.type || "auto")) ? 0.004 : 0.007;
  const summaryCost = args.enableSummary ? resultCount(args) * 0.001 : 0;
  return base + extraResultsCost(args) + summaryCost;
}

function estimateExaAgentRun(args) {
  // Polling an existing run stays on its creator account and costs little more.
  if (typeof args.runId === "string" && args.runId.trim()) {
    return 0.01;
  }
  const base = EXA_AGENT_EFFORT_ESTIMATE_USD[lower(args.effort || "low")] ?? 0.1;
  const cap = parseFiniteNonNegative(args.budget?.maxCostDollars);
  return cap === undefined ? base : Math.min(base, cap);
}

function estimateExaCost(tool, args) {
  switch (tool) {
    case "web_fetch_exa":
    case "crawling_exa":
      return urlCount(args) * 0.001;
    case "web_search_advanced_exa":
      return estimateExaAdvancedSearch(args);
    case "agent_run":
      return estimateExaAgentRun(args);
    default:
      return tool.includes("search") ? 0.007 + extraResultsCost(args) : 0.007;
  }
}

function estimateTavilyCrawl(args) {
  const limit = clampedLimit(args, 10);
  return (limit * instructionsRate(args)) / 10 + (limit * depthRate(args.extract_depth)) / 5;
}

function estimateTavilyCost(tool, args) {
  switch (tool) {
    case "tavily_search":
      return depthRate(args.search_depth);
    case "tavily_extract":
      return (urlCount(args) * depthRate(args.extract_depth)) / 5;
    case "tavily_map":
      return (clampedLimit(args, 20) * instructionsRate(args)) / 10;
    case "tavily_crawl":
      return estimateTavilyCrawl(args);
    case "tavily_research":
      return TAVILY_RESEARCH_MODEL_ESTIMATE_CREDITS[lower(args.model || "auto")] ?? 20;
    default:
      return 1;
  }
}

/**
 * Expected cost of a call, reserved while it runs so that parallel calls do not pile expensive
 * work onto one account.
 */
export function estimatePreCallCost(provider, toolName, args = {}) {
  const tool = lower(toolName);
  switch (lower(provider)) {
    case "exa":
      return roundSpend(estimateExaCost(tool, args));
    case "tavily":
      return roundSpend(estimateTavilyCost(tool, args));
    default:
      return 1;
  }
}

function costResult({ reportedCost, estimatedCost, meter = null, source, isIntermediatePoll = false }) {
  return { reportedCost, estimatedCost, meter, source, isIntermediatePoll };
}

function reportedCredits(credits) {
  return costResult({ reportedCost: roundSpend(credits), source: "reported" });
}

function readExaReportedCost(result) {
  return (
    extractExaCostNumber(result?._meta?.["ai.exa/usage"]?.costDollars) ??
    extractExaCostNumber(result?.structuredContent?.costDollars) ??
    extractExaCostNumber(tryParseFirstJsonContent(result)?.costDollars)
  );
}

function exaPostCallCost(tool, args, result) {
  const isIntermediatePoll = tool === "agent_run" && result?.structuredContent?.status === "running";
  const reported = readExaReportedCost(result);
  if (reported !== undefined) {
    return costResult({ reportedCost: roundSpend(reported), source: "reported", isIntermediatePoll });
  }
  // A running agent_run poll carries no cost yet; do not charge a speculative estimate.
  if (isIntermediatePoll) {
    return costResult({ estimatedCost: 0, source: "none", isIntermediatePoll });
  }
  return costResult({ estimatedCost: estimatePreCallCost("exa", tool, args), source: "estimated" });
}

function resultItemCount(result, parsed) {
  if (Array.isArray(result?.structuredContent?.results)) {
    return result.structuredContent.results.length;
  }
  return Array.isArray(parsed?.results) ? parsed.results.length : 0;
}

/** Tavily extract and map bill whole credits per batch: report the credits and accrue the fraction. */
function meteredCost({ result, parsed, credits }, meter, formula) {
  return costResult({
    reportedCost: credits === undefined ? undefined : roundSpend(credits),
    estimatedCost: roundSpend(formula(resultItemCount(result, parsed))),
    meter,
    source: credits !== undefined && credits > 0 ? "reported" : "formula",
  });
}

function tavilySearchCost({ args, result, parsed, credits }) {
  if (credits !== undefined) {
    return reportedCredits(credits);
  }
  const depth =
    result?.structuredContent?.auto_parameters?.search_depth ||
    parsed?.auto_parameters?.search_depth ||
    args.search_depth;
  return costResult({ estimatedCost: depthRate(depth), source: "formula" });
}

function tavilyCrawlCost({ args, result, parsed, credits }) {
  if (credits !== undefined && credits > 0) {
    return reportedCredits(credits);
  }
  const pages = resultItemCount(result, parsed);
  const formula = pages > 0 ? (pages * instructionsRate(args)) / 10 + (pages * depthRate(args.extract_depth)) / 5 : 0;
  return costResult({
    reportedCost: credits === undefined ? undefined : roundSpend(credits),
    estimatedCost: roundSpend(formula),
    source: "formula",
  });
}

function tavilyResearchCost({ args, credits }) {
  if (credits !== undefined) {
    return reportedCredits(credits);
  }
  return costResult({ estimatedCost: estimatePreCallCost("tavily", "tavily_research", args), source: "estimated" });
}

const TAVILY_POST_CALL = {
  tavily_search: tavilySearchCost,
  tavily_extract: (ctx) => meteredCost(ctx, "extract", (count) => (count * depthRate(ctx.args.extract_depth)) / 5),
  tavily_map: (ctx) => meteredCost(ctx, "map", (count) => (count * instructionsRate(ctx.args)) / 10),
  tavily_crawl: tavilyCrawlCost,
  tavily_research: tavilyResearchCost,
};

function tavilyPostCallCost(tool, args, result) {
  const parsed = tryParseFirstJsonContent(result);
  const credits =
    parseFiniteNonNegative(result?.structuredContent?.usage?.credits) ?? parseFiniteNonNegative(parsed?.usage?.credits);
  const handler = TAVILY_POST_CALL[tool];
  if (handler) {
    return handler({ args, result, parsed, credits });
  }
  if (credits !== undefined) {
    return reportedCredits(credits);
  }
  return costResult({ estimatedCost: 1, source: "estimated" });
}

/**
 * Actual or formula cost of a finished call: { reportedCost, estimatedCost, meter, source, isIntermediatePoll }.
 * `reportedCost` comes from the upstream server; `estimatedCost` from a billing formula or estimate.
 */
export function extractPostCallCost(provider, toolName, args = {}, result = {}) {
  const tool = lower(toolName);
  switch (lower(provider)) {
    case "exa":
      return exaPostCallCost(tool, args, result);
    case "tavily":
      return tavilyPostCallCost(tool, args, result);
    default:
      return costResult({ estimatedCost: 1, source: "estimated" });
  }
}
