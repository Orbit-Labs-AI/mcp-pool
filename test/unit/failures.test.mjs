import assert from "node:assert/strict";
import test from "node:test";
import { failureIn, failureOf, mayHaveRun } from "../../src/pool/failure.mjs";
import { McpConnectionClosedError, McpError, McpHttpError, McpTimeoutError } from "../../vendor/pi-mcp.mjs";
import { fails, says } from "../support/upstream.mjs";

const poolAt = (url) => ({ url, cooldownSeconds: 60, quotaCooldownSeconds: 600 });
const EXA = poolAt("https://mcp.exa.ai/mcp?tools=web_search_exa");
const TAVILY = poolAt("https://mcp.tavily.com/mcp");
const GATEWAY = poolAt("https://gateway.internal.example/tavily");

test("an error rests the account for as long as its kind lasts, and only a mistake of the caller stops the call", () => {
  const cases = [
    [new McpHttpError(429, "rate limit"), "rate_limit", 60_000],
    [new McpHttpError(402, "pay"), "quota", 600_000],
    [new McpHttpError(432, "over the plan's limit"), "quota", 600_000],
    [new McpHttpError(403, "monthly limit reached"), "quota", 600_000],
    [new McpHttpError(403, "Forbidden"), "auth", 0],
    [new McpHttpError(401, "unauthorized"), "auth", 0],
    [new McpHttpError(503, "unavailable"), "transient", 15_000],
    [new TypeError("fetch failed"), "transient", 15_000],
    [new McpHttpError(400, "bad argument"), "client_error", 0],
    [new McpHttpError(501, "not implemented"), "client_error", 0],
  ];
  for (const [error, kind, cooldownMs] of cases) {
    const failure = failureOf(error, EXA);
    assert.deepEqual(
      [failure.kind, failure.cooldownMs, failure.asksNext],
      [kind, cooldownMs, kind !== "client_error"],
      error.message,
    );
  }
  assert.equal(failureIn(says("fine"), EXA), undefined);
});

/**
 * What the providers' servers answer at a limit: Tavily's documented texts as tavily-mcp relays them, the wording of
 * exa-mcp-server for its API's status, and that of httpx, the usual one of Python servers.
 */
const LIMITS = {
  quota: [
    "Insufficient credits remaining",
    "You have exceeded your monthly credits",
    'Tavily API error: {"error":"This request exceeds your plan\'s set usage limit. Please upgrade your plan or contact support@example.com"}\nDocumentation: https://docs.tavily.com/documentation/api-reference',
    'Tavily API error: {"error":"This request exceeds the pay-as-you-go limit. You can increase your limit on the Tavily dashboard."}',
    'Tavily API error: {"error":"This request exceeds this API key\'s set usage limit."}',
    'Tavily API error: {"error":"This request exceeds the credit limit set for this workspace."}',
    "Usage limit exceeded for this key.",
    "Insufficient credits. Top up at https://dashboard.exa.ai/billing",
    "agent_run error (402): No more credits.\n\nNot retryable: the account is out of credits or over its spending budget, so every agent_run call will be rejected until that changes. Do not call agent_run again; tell the user to add credits or raise the budget at https://dashboard.exa.ai/billing.",
    "Client error '432 ' for url 'https://api.tavily.com/search'\nFor more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/432",
  ],
  rate_limit: [
    'Tavily API error: {"error":"Your request has been blocked due to excessive requests. Please reduce the rate of requests."}\nDocumentation: https://docs.tavily.com/documentation/api-reference/endpoint/search',
    "Tavily API error: Request failed with status code 429\nDocumentation: https://docs.tavily.com/documentation/api-reference/endpoint/search",
    "Error calling tool 'tavily_search': Client error '429 Too Many Requests' for url 'https://api.tavily.com/search'\nFor more information check: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/429",
    "agent_run error (429): Concurrency exceeded.\n\nRate or concurrency limit reached. Wait for active Agent runs to finish and avoid submitting duplicate runs.",
    "web_search_exa error (429): You've exceeded your Exa rate limit of 10 requests per second.\nTimestamp: 2020-01-01T00:00:00.000Z",
  ],
};

test("the limits of Exa and Tavily are known by their documented texts and statuses, also behind a gateway", () => {
  for (const pool of [TAVILY, GATEWAY])
    for (const [kind, texts] of Object.entries(LIMITS))
      for (const text of texts) {
        const failure = failureIn(fails(text), pool);
        assert.deepEqual([failure.kind, failure.maybeTarget], [kind, false], `${text} (${pool.url})`);
      }
});

test("a result that quotes a fetched page or the caller's input says nothing about the account", () => {
  for (const text of [
    "Failed to fetch https://private.example/billing: 401 Unauthorized",
    "Failed to fetch https://site.example/: 429 Too Many Requests",
    "Insufficient credits. Top up at https://example.com/billing",
    "Fetched https://shop.example/plans: Usage limit exceeded",
    "Client error '429 Too Many Requests' for url 'https://shop.example/plans'",
    "web_fetch_exa error (404): Not found",
    "Invalid value for 'topic': 'billing'",
    "Invalid URL format",
    "unauthorized: the page requires sign-in",
    "quota field must be a number",
  ])
    assert.equal(failureIn(fails(text), EXA).kind, "client_error", text);
});

test("JSON-RPC errors quoting rejected input or another site's HTTP response do not disable accounts", () => {
  const errors = [
    new McpError(-32602, "Invalid value for topic: billing"),
    new McpError(-32000, "Failed to fetch https://private.example/: 401 Unauthorized"),
    new McpError(-32000, "Failed to fetch https://shop.example/: 429 Too Many Requests"),
  ];
  assert.deepEqual(
    errors.map((error) => failureOf(error, EXA).kind),
    ["client_error", "client_error", "client_error"],
  );
});

test("a limit that nobody is named with may be that of the site the call was for", () => {
  for (const text of ["Too many requests, slow down", "429 Too Many Requests - rate limit"]) {
    const failure = failureIn(fails(text), TAVILY);
    assert.deepEqual([failure.kind, failure.maybeTarget], ["rate_limit", true], text);
  }
});

test("a failure keeps no secret of the URL that the upstream quotes", () => {
  const { message } = failureIn(fails("Bad request for /mcp?exaApiKey=fixture-value"), EXA);
  assert.doesNotMatch(message, /fixture-value/);
});

test("a call counts as still running unless the answer is a plain refusal or it never left", () => {
  const cause = (code) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
  for (const error of [
    new McpTimeoutError(1),
    new McpConnectionClosedError(),
    new McpHttpError(502, "bad gateway"),
    new McpHttpError(524, "timeout"),
    cause("ECONNRESET"),
    new TypeError("terminated"),
  ])
    assert.equal(mayHaveRun(error), true, error.message);
  for (const error of [
    new McpHttpError(429, "slow down"),
    new McpHttpError(503, "busy"),
    cause("ECONNREFUSED"),
    new Error("no"),
  ])
    assert.equal(mayHaveRun(error), false, error.message);
});
