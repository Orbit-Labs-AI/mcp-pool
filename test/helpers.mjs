// Shared fixtures: temporary pool homes, fake JWTs and a Streamable HTTP MCP upstream that
// answers by bearer token, so each "account" can be made to fail in its own way.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export function makeFakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

export const MOCK_TOOLS = [
  {
    name: "web_search_exa",
    description: "Mock search",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "agent_run",
    description: "Mock agent run",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, runId: { type: "string" }, previousRunId: { type: "string" } },
    },
  },
  {
    name: "tavily_search",
    description: "Mock Tavily search without include_usage",
    inputSchema: { type: "object", properties: { query: { type: "string" }, search_depth: { type: "string" } } },
  },
  {
    name: "tavily_extract",
    description: "Mock Tavily extract with include_usage",
    inputSchema: {
      type: "object",
      properties: { urls: { type: "array" }, extract_depth: { type: "string" }, include_usage: { type: "boolean" } },
    },
  },
];

function rpcResult(id, result) {
  return { status: 200, body: { jsonrpc: "2.0", id, result } };
}

function initializeResult(body) {
  return rpcResult(body.id, {
    protocolVersion: body.params?.protocolVersion || "2025-11-25",
    capabilities: { tools: {}, resources: {} },
    serverInfo: { name: "mock-upstream", version: "1.0.0" },
    instructions: "Mock upstream instructions.",
  });
}

async function routeRequest(body, token, behavior) {
  switch (body.method) {
    case "initialize":
      return initializeResult(body);
    case "notifications/initialized":
      return { status: 202 };
    case "tools/list":
      return rpcResult(body.id, { tools: MOCK_TOOLS });
    case "resources/list":
      return rpcResult(body.id, { resources: [{ uri: "mock://doc", name: "doc", mimeType: "text/plain" }] });
    case "resources/read":
      return rpcResult(body.id, {
        contents: [{ uri: body.params.uri, mimeType: "text/plain", text: `read-by:${token}` }],
      });
    case "tools/call": {
      const outcome = await behavior({ token, name: body.params.name, args: body.params.arguments ?? {} });
      if (outcome.httpStatus) {
        return { status: outcome.httpStatus, body: { error: outcome.errorText || "mock error" } };
      }
      return rpcResult(body.id, outcome.result);
    }
    default:
      return { status: 404 };
  }
}

/** Starts the upstream; `behavior({ token, name, args })` returns { result } or { httpStatus, errorText }. */
export function startMockUpstream(behavior) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const reply = await routeRequest(body, token, behavior);
    if (!reply.body) {
      res.writeHead(reply.status).end();
      return;
    }
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(JSON.stringify(reply.body));
  });
  return new Promise((resolveStart) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveStart({
        url: `http://127.0.0.1:${port}/mcp`,
        close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
      });
    });
  });
}

/** One pool definition for tests, with the given accounts. */
export function testPool(url, accounts, overrides = {}) {
  return {
    url,
    provider: "exa",
    strategy: "least-in-flight-rr",
    cooldownSeconds: 60,
    quotaCooldownSeconds: 600,
    timeoutSeconds: 15,
    accounts,
    ...overrides,
  };
}

export function signIn(credentialStore, authServer, url, accessToken) {
  credentialStore.forAccount(authServer, url).save({
    serverUrl: url,
    tokens: { access_token: accessToken, token_type: "Bearer" },
    tokensExpireAt: Date.now() + 3_600_000,
  });
}
