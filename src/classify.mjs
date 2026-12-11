// Failure classification: decides whether a failed call fails over to another account and how long
// the failing account cools down.
import { errorMessage, isPlainObject } from "./fsutil.mjs";
import {
  McpAuthRequiredError,
  McpConnectionClosedError,
  McpHttpError,
  McpOAuthAuthorizationRequiredError,
  McpTimeoutError,
} from "../vendor/pi-mcp.mjs";

const TRANSIENT_COOLDOWN_MS = 15_000;

const QUOTA_PATTERNS = [
  /quota/i,
  /insufficient\s+credit/i,
  /out\s+of\s+credit/i,
  /credit\s+limit/i,
  /credits?\s+(exhausted|depleted|exceeded|remaining:\s*0)/i,
  /monthly\s+limit/i,
  /usage\s+limit/i,
  /plan\s+limit/i,
  /exceeded\s+your\s+(current\s+)?(quota|limit|plan|usage|credits)/i,
  /payment\s+required/i,
  /billing/i,
];

const RATE_LIMIT_PATTERNS = [
  /rate\s*limit/i,
  /too\s+many\s+requests/i,
  /\b429\b/,
  /throttl/i,
  /requests?\s+per\s+(minute|second)/i,
];

const AUTH_PATTERNS = [
  /unauthorized/i,
  /invalid\s+(api\s*key|token|credentials?)/i,
  /expired\s+token/i,
  /authentication\s+(required|failed)/i,
  /requires\s+sign-?in/i,
  /\b401\b/,
];

const NETWORK_PATTERN = /ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|socket/i;
const HTTP_STATUS_KINDS = new Map([
  [401, "auth"],
  [402, "quota"],
  [408, "transient"],
  [429, "rate_limit"],
]);

function matchesAny(patterns, text) {
  return patterns.some((pattern) => pattern.test(text));
}

function contentTexts(content) {
  if (!Array.isArray(content)) {
    return [];
  }
  return content.filter((block) => typeof block?.text === "string").map((block) => block.text);
}

function structuredErrorTexts(structured) {
  if (!isPlainObject(structured)) {
    return [];
  }
  const texts = [];
  if (typeof structured.error === "string") {
    texts.push(structured.error);
  } else if (typeof structured.error?.message === "string") {
    texts.push(structured.error.message);
  }
  if (typeof structured.message === "string") {
    texts.push(structured.message);
  }
  return texts;
}

function extractResultText(result) {
  if (!isPlainObject(result)) {
    return "";
  }
  return [...contentTexts(result.content), ...structuredErrorTexts(result.structuredContent)].join("\n");
}

/** The Exa agent_run id in a result, from structured content or text. */
export function extractRunIdFromResult(result) {
  if (!isPlainObject(result)) {
    return undefined;
  }
  const structuredId = result.structuredContent?.id;
  if (typeof structuredId === "string" && /^agent_run_[A-Za-z0-9_-]+$/.test(structuredId)) {
    return structuredId;
  }
  return /\b(agent_run_[A-Za-z0-9_-]+)\b/.exec(extractResultText(result))?.[1];
}

function failureForKind(kind, message, { rateLimitMs, quotaMs }) {
  switch (kind) {
    case "auth":
      return { kind, retryable: true, cooldownMs: 0, message };
    case "quota":
      return { kind, retryable: true, cooldownMs: quotaMs, message };
    case "rate_limit":
      return { kind, retryable: true, cooldownMs: rateLimitMs, message };
    case "transient":
      return { kind, retryable: true, cooldownMs: TRANSIENT_COOLDOWN_MS, message };
    default:
      return { kind: "client_error", retryable: false, cooldownMs: 0, message };
  }
}

/** Kind suggested by message text (quota, then rate limit, then auth), or undefined. */
function kindFromText(text) {
  if (matchesAny(QUOTA_PATTERNS, text)) {
    return "quota";
  }
  if (matchesAny(RATE_LIMIT_PATTERNS, text)) {
    return "rate_limit";
  }
  if (matchesAny(AUTH_PATTERNS, text)) {
    return "auth";
  }
  return undefined;
}

function kindFromHttpError(error) {
  // 403 means an exhausted plan on some servers and a rejected credential on others.
  if (error.status === 403) {
    return matchesAny(QUOTA_PATTERNS, error.message || "") ? "quota" : "auth";
  }
  const known = HTTP_STATUS_KINDS.get(error.status);
  if (known) {
    return known;
  }
  return error.status >= 500 && error.status !== 501 ? "transient" : "client_error";
}

function kindFromError(error, message) {
  if (error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError) {
    return "auth";
  }
  if (error instanceof McpHttpError) {
    return kindFromHttpError(error);
  }
  if (error instanceof McpTimeoutError || error instanceof McpConnectionClosedError) {
    return "transient";
  }
  const fromText = kindFromText(message);
  if (fromText) {
    return fromText;
  }
  return error instanceof TypeError || NETWORK_PATTERN.test(message) ? "transient" : "client_error";
}

/**
 * Classifies a thrown error or an `isError` result as auth, quota, rate_limit, transient (all retryable
 * on another account) or client_error (returned to the caller). Returns undefined for a success.
 */
export function classifyFailure({ error, result, cooldownSeconds = 120, quotaCooldownSeconds = 1800 }) {
  const cooldowns = { rateLimitMs: cooldownSeconds * 1000, quotaMs: quotaCooldownSeconds * 1000 };
  if (error) {
    const message = errorMessage(error);
    return failureForKind(kindFromError(error, message), message, cooldowns);
  }
  if (!result?.isError) {
    return undefined;
  }
  const text = extractResultText(result);
  return failureForKind(kindFromText(text) ?? "client_error", text.slice(0, 300), cooldowns);
}
