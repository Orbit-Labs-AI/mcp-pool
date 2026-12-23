import {
  JSON_RPC_ERROR_CODES,
  McpAuthRequiredError,
  McpConnectionClosedError,
  McpError,
  McpHttpError,
  McpOAuthAuthorizationRequiredError,
  McpTimeoutError,
} from "../../vendor/pi-mcp.mjs";
import { TokenRefreshError } from "../accounts/token-source.mjs";
import { isRecord } from "../base/files.mjs";
import { errorMessage, redactSecrets } from "../base/redact.mjs";

/** @import { FailureKind, Limits } from "./types.d.mts" */

const TRANSIENT_MS = 15_000;
const COOLDOWN_MS = /** @type {Record<FailureKind, (limits: Limits) => number>} */ ({
  rate_limit: ({ cooldownSeconds }) => cooldownSeconds * 1000,
  quota: ({ quotaCooldownSeconds }) => quotaCooldownSeconds * 1000,
  transient: () => TRANSIENT_MS,
  auth: () => 0,
  client_error: () => 0,
});

export class Failure {
  #limits;

  constructor(/** @type {FailureKind} */ kind, message, /** @type {Limits} */ limits, { maybeTarget = false } = {}) {
    this.kind = kind;
    this.message = message;
    /** Nothing says whether the account is over its limit, or the site the call was for. */
    this.maybeTarget = maybeTarget;
    this.#limits = limits;
  }

  get cooldownMs() {
    return COOLDOWN_MS[this.kind](this.#limits);
  }

  /** A mistake of the caller is no better on another account. */
  get asksNext() {
    return this.kind !== "client_error";
  }

  passing() {
    return new Failure("transient", this.message, this.#limits);
  }
}

const QUOTA = [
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
const RESULT_RATE_LIMIT = [/rate\s*limit/i, /too\s+many\s+requests/i, /excessive\s+requests/i, /concurrency\s+limit/i];
const RATE_LIMIT = [...RESULT_RATE_LIMIT, /\b429\b/, /throttl/i, /requests?\s+per\s+(minute|second)/i];
const AUTH = [
  /unauthorized/i,
  /invalid\s+(api\s*key|token|credentials?)/i,
  /expired\s+token/i,
  /authentication\s+(required|failed)/i,
  /requires\s+sign-?in/i,
  /\b401\b/,
];
const NETWORK = /ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|socket/i;

// The text of a result often quotes a fetched page or the caller's input ("Failed to fetch https://x/billing: 401"). With the
// patterns above, one such page took every account out. So it never means "signed out", and means a limit only in words
// about the account itself.
const RESULT_QUOTA = [
  /insufficient\s+credits?/i,
  /out\s+of\s+credits?/i,
  /credits?\s+(exhausted|depleted|exceeded|remaining:\s*0)/i,
  /(monthly|usage|plan|credit)\s+limit\s+(reached|exceeded|hit)/i,
  /exceeded\s+your\s+(?:\w+\s+)?(quota|limit|plan|usage|credits)/i,
  /your\s+(plan|account)\s+(has|is)\s+(run\s+out|exhausted|over)/i,
  // Tavily's documented texts for its statuses 432 and 433.
  /\bexceeds\s+(?:your\s+plan's|this\s+api\s+key's|the\s+(?:pay-as-you-go|credit))\b[^.]{0,80}?\blimit\b/i,
  /\b(?:usage\s+limit|quota)\s+exceeded\b/i,
  /\bworkspace\s+has\s+been\s+disabled\b/i,
];
/** Tavily's documented text for its status 429, which can only mean the account's own requests. */
const OWN_RATE_LIMIT = /\byour\s+request\s+has\s+been\s+blocked\s+due\s+to\s+excessive\s+requests\b/i;

/** How exa-mcp-server, tavily-mcp and Python servers (httpx, with the URL) word the status their own API answered with. */
const API_STATUS = [
  /^\w+ error \((\d{3})\): /,
  /^Tavily API error: Request failed with status code (\d{3})\b/,
  /\berror '(\d{3})\b[^']*' for url '([^']+)'/,
];

/** 432 and 433 are Tavily's own: over the plan, and over pay-as-you-go. @type {Record<number, FailureKind>} */
const STATUS = { 401: "auth", 402: "quota", 408: "transient", 429: "rate_limit", 432: "quota", 433: "quota" };

const URLS = /\bhttps?:\/\/[^\s"'<>)\]]+/gi;
/** Links to these come with a real limit message, also when the pool's URL is that of a gateway. */
const PROVIDER_SITES = ["exa.ai", "tavily.com"];

const matches = (patterns, text) => patterns.some((pattern) => pattern.test(text));

const siteOf = (url) => URL.parse(url)?.hostname.toLowerCase().split(".").slice(-2).join(".");

/** Such a text is about a page somebody fetched, not about the account. */
function namesOtherSite(text, poolUrl) {
  const own = [siteOf(poolUrl), ...PROVIDER_SITES];
  return [...text.matchAll(URLS)].some(([url]) => {
    const host = URL.parse(url)?.hostname.toLowerCase();
    return !host || !own.some((site) => host === site || host.endsWith(`.${site}`));
  });
}

function statusIn(text, poolUrl) {
  for (const pattern of API_STATUS) {
    const [, status, url = ""] = pattern.exec(text) ?? [];
    if (status && !namesOtherSite(url, poolUrl)) return Number(status);
  }
  return undefined;
}

function textOf({ content, structuredContent: structured }) {
  const texts = (Array.isArray(content) ? content : []).map((block) => block?.text);
  if (isRecord(structured)) texts.push(structured.error?.message ?? structured.error, structured.message);
  return texts.filter((text) => typeof text === "string").join("\n");
}

export function failureIn(result, /** @type {Limits} */ limits) {
  if (!result?.isError) return undefined;
  const text = textOf(result);
  // It goes to state.json, and into the error that the model sees when no account answers.
  const failure = (/** @type {FailureKind} */ kind, options = {}) =>
    new Failure(kind, redactSecrets(text).slice(0, 300), limits, options);
  const kind = STATUS[statusIn(text, limits.url) ?? 0];
  if (kind === "quota" || kind === "rate_limit") return failure(kind);
  if (namesOtherSite(text, limits.url)) return failure("client_error");
  if (matches(RESULT_QUOTA, text)) return failure("quota");
  if (matches(RESULT_RATE_LIMIT, text)) return failure("rate_limit", { maybeTarget: !OWN_RATE_LIMIT.test(text) });
  return failure("client_error");
}

/** @returns {FailureKind} */
function kindOfStatus(status, message) {
  // An exhausted plan on some servers, rejected credentials on others.
  if (status === 403) return matches(QUOTA, message) ? "quota" : "auth";
  return STATUS[status] ?? (status >= 500 && status !== 501 ? "transient" : "client_error");
}

/** @returns {FailureKind} */
function kindOf(error, message) {
  if (error instanceof McpOAuthAuthorizationRequiredError || error instanceof McpAuthRequiredError) return "auth";
  if (error instanceof McpHttpError) return kindOfStatus(error.status, message);
  const interrupted = [McpTimeoutError, McpConnectionClosedError, TokenRefreshError];
  if (interrupted.some((type) => error instanceof type)) return "transient";
  if (matches(QUOTA, message)) return "quota";
  if (matches(RATE_LIMIT, message)) return "rate_limit";
  if (matches(AUTH, message)) return "auth";
  return error instanceof TypeError || NETWORK.test(message) ? "transient" : "client_error";
}

export function failureOf(error, /** @type {Limits} */ limits) {
  const message = errorMessage(error);
  if (error instanceof McpError) {
    const target = !statusIn(message, limits.url) && namesOtherSite(message, limits.url);
    if (error.code === JSON_RPC_ERROR_CODES.invalidParams || target)
      return new Failure("client_error", message, limits);
  }
  return new Failure(kindOf(error, message), message, limits);
}

const NOT_SENT = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "CERT_HAS_EXPIRED"];
const REFUSALS = [401, 402, 403, 429, 432, 433, 503];

// After a timeout, a lost connection, or any HTTP error that is no plain refusal: a 502 or 524 can follow a server that
// took the call. It may then still run, and cost.
export function mayHaveRun(error) {
  if (error instanceof McpTimeoutError || error instanceof McpConnectionClosedError) return true;
  if (error instanceof McpHttpError) return !REFUSALS.includes(error.status);
  const fromFetch = error instanceof TypeError;
  if (!fromFetch && !error?.cause) return false;
  const code = error.cause?.code ?? error.code;
  return typeof code === "string" ? !NOT_SENT.includes(code) : fromFetch;
}
