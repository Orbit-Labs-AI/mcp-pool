import assert from "node:assert/strict";
import test from "node:test";
import { errorMessage, redactData, redactKnownSecrets, redactSecrets, rememberSecret } from "../../src/base/redact.mjs";
import { statusForModel } from "../../src/server/status-tool.mjs";

test("an error keeps no key or token of the request that the upstream quotes", () => {
  const error = new Error(
    "HTTP 500 for https://mcp.exa.ai/mcp?exaApiKey=fixture-value&x=1 (Authorization: Bearer fixture.bearer)",
  );
  assert.equal(
    errorMessage(error),
    "HTTP 500 for https://mcp.exa.ai/mcp?exaApiKey=[REDACTED]&x=1 (Authorization: Bearer [REDACTED])",
  );
  assert.equal(redactSecrets("GET /mcp?auth_secret=abc&q=ok"), "GET /mcp?auth_secret=[REDACTED]&q=ok");
  assert.equal(redactSecrets("tavilyApiKey=fixture"), "tavilyApiKey=fixture", "no parameter of a URL");
});

test("a secret in use is hidden where nothing marks it, URL-encoded and in the names of fields too", () => {
  const secret = "fixture/value+123";
  rememberSecret(secret);
  rememberSecret("short");
  const echoed = { text: `x-api-key: ${secret}`, list: [`?k=${encodeURIComponent(secret)}`], [secret]: 1, count: 2 };
  assert.deepEqual(redactData(echoed, redactKnownSecrets), {
    text: "x-api-key: [REDACTED]",
    list: ["?k=[REDACTED]"],
    "[REDACTED]": 1,
    count: 2,
  });
  assert.equal(redactSecrets("a short word"), "a short word");
});

test("the secrets that are still in use stay hidden, however many tokens came after them", () => {
  const key = "key-that-is-in-use";
  rememberSecret(key);
  for (let i = 0; i < 400; i++) {
    rememberSecret(`token-number-${i}`);
    if (i === 200) rememberSecret(key);
  }
  assert.equal(redactSecrets(key), "[REDACTED]");
  assert.equal(redactSecrets("token-number-1"), "token-number-1", "an old one is forgotten");
});

test("the status that a model sees has no email, full ID, raw error or query of the URL", () => {
  const account = {
    name: "primary",
    email: "person@example.com",
    sub: "user_0123456789abcdef",
    teamId: "team_0123456789abcdef",
    teamInfo: { name: "Research" },
    lastError: "HTTP 500 from https://mcp.exa.ai/mcp?exaApiKey=secret-key",
    duplicateOf: null,
    spend: 1.5,
  };
  const shown = statusForModel({
    pool: "exa",
    url: "https://me:pw@mcp.exa.ai/mcp?exaApiKey=secret-key",
    accounts: [account],
  });
  assert.doesNotMatch(JSON.stringify(shown), /person@example\.com|0123456789abcdef|secret-key|me:pw/);
  assert.equal(shown.url, "https://mcp.exa.ai/mcp");
  const { team, sub, spend, duplicateOf } = shown.accounts[0];
  assert.deepEqual([team, sub, spend, duplicateOf], ["Research", "user_01234…", 1.5, null]);
});
