import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

export const TOOLS = [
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
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  },
  {
    name: "tavily_extract",
    description: "Mock Tavily extract with include_usage",
    inputSchema: { type: "object", properties: { urls: { type: "array" }, include_usage: { type: "boolean" } } },
  },
];

export const says = (text, more = {}) => ({ content: [{ type: "text", text }], ...more });
export const fails = (text, more = {}) => ({ ...says(text), isError: true, ...more });

/**
 * An MCP server on this machine that knows its callers by their bearer token, so that each account can fail in its own
 * way. `answer({ token, name, args })` says what a tool call gets: a result, `{ status, text }` for an HTTP error, or
 * nothing for "ok:<token>".
 */
export class Upstream {
  /** Every tool call that arrived. */
  calls = [];
  connections = 0;
  tools = TOOLS;
  answer = () => undefined;
  /** Runs before a request is answered, such as to delay one. */
  before = async (_message) => undefined;
  origin = "";
  #server;

  static async start(t, options = {}) {
    const upstream = Object.assign(new this(), options);
    await upstream.listen();
    t.after(() => upstream.stop());
    return upstream;
  }

  async listen() {
    this.#server = createServer((request, response) => void this.#receive(request, response));
    await new Promise((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    this.origin = `http://127.0.0.1:${this.#server.address().port}`;
  }

  async stop() {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  get url() {
    return `${this.origin}/mcp`;
  }

  /** The tokens that asked for a tool, in order. */
  get tokens() {
    return this.calls.map(({ token }) => token);
  }

  /** What stands between the network and the MCP server. True when it answered. */
  async intercept(_request, _response, _body) {
    return false;
  }

  json(response, status, body, headers = {}) {
    response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  }

  async #receive(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    if (await this.intercept(request, response, body)) return;
    if (request.method !== "POST") return response.writeHead(405).end();
    const message = JSON.parse(body);
    if ((await this.before(message)) === "silence") return;
    const token = String(request.headers.authorization ?? request.headers["x-api-key"] ?? "").replace(
      /^Bearer\s+/i,
      "",
    );
    const { status = 200, text, ...result } = (await this.#answer(message, token)) ?? { status: 202 };
    if (status === 202) response.writeHead(202).end();
    else if (status !== 200) this.json(response, status, { error: text ?? "mock error" });
    else this.json(response, 200, { jsonrpc: "2.0", id: message.id, result });
  }

  async #answer({ method, params = {} }, token) {
    switch (method) {
      case "initialize":
        this.connections += 1;
        return {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "mock-upstream", version: "1.0.0" },
          instructions: "Mock upstream instructions.",
        };
      case "tools/list":
        return { tools: this.tools };
      case "resources/list":
        // Two pages, each with the token that listed it.
        return params.cursor === "page-2"
          ? { resources: [{ uri: "mock://doc2", name: `doc2-by-${token}` }] }
          : { resources: [{ uri: "mock://doc", name: `doc-by-${token}` }], nextCursor: "page-2" };
      case "resources/read":
        return { contents: [{ uri: params.uri, text: `read-by:${token}` }] };
      case "tools/call": {
        const call = { token, name: params.name, args: params.arguments ?? {} };
        this.calls.push(call);
        return (await this.answer(call)) ?? says(`ok:${token}`);
      }
      default:
        return undefined;
    }
  }
}

/**
 * An MCP server behind OAuth whose refresh tokens are single use, as Exa's and Tavily's are: a spent one is refused with
 * invalid_grant. A code from a browser sign-in (see approve) brings the refresh token `new-<n>`.
 */
export class OAuthUpstream extends Upstream {
  accessToken = "access-0";
  refreshToken = "refresh-0";
  refreshes = 0;
  signIns = 0;
  /** Who asked for new tokens. */
  clientIds = [];
  tokenDelayMs = 0;
  /** What the next requests for tokens meet: "down" (HTTP 503), "drop" (no answer), or an OAuth error code. */
  tokenTrouble = [];

  async intercept(request, response, body) {
    const { origin } = this;
    if (request.url.startsWith("/.well-known/oauth-protected-resource"))
      this.json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
    else if (request.url.startsWith("/.well-known/"))
      this.json(response, 200, {
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        client_id_metadata_document_supported: true,
      });
    else if (request.url === "/token") await this.#giveTokens(response, new URLSearchParams(body));
    else if (request.method === "POST" && request.headers.authorization !== `Bearer ${this.accessToken}`)
      this.#refuse(response);
    else if (request.method === "POST" && this.accessToken === "access-0") this.#refuse(response);
    else return false;
    return true;
  }

  #refuse(response) {
    const challenge = `Bearer resource_metadata="${this.origin}/.well-known/oauth-protected-resource"`;
    response.writeHead(401, { "www-authenticate": challenge }).end();
  }

  async #giveTokens(response, request) {
    const trouble = this.tokenTrouble.shift();
    if (trouble === "down") return response.writeHead(503).end();
    if (trouble === "drop") return response.socket.destroy();
    if (trouble)
      return this.json(response, 401, {
        error: trouble,
        error_description: "could not fetch the client metadata document",
      });
    if (request.get("code") === "approved") {
      this.signIns += 1;
      this.refreshToken = `new-${this.signIns}`;
      this.accessToken = `access-new-${this.signIns}`;
    } else if (request.get("refresh_token") === this.refreshToken) {
      this.clientIds.push(request.get("client_id"));
      this.refreshes += 1;
      this.refreshToken = `refresh-${this.refreshes}`;
      this.accessToken = `access-${this.refreshes}`;
      await delay(this.tokenDelayMs);
    } else return this.json(response, 400, { error: "invalid_grant" });
    const { accessToken: access_token, refreshToken: refresh_token } = this;
    this.json(response, 200, { access_token, refresh_token, token_type: "Bearer", expires_in: 3600 });
  }
}

/** An answer that limits whichever account asks first, and no other. */
export function limitFirst() {
  let first;
  return ({ token }) => (token === (first ??= token) ? { status: 429, text: "rate limit" } : undefined);
}

/** What a browser does once the person approved the sign-in at this address. */
export async function approve(url) {
  const { searchParams } = new URL(url);
  const callback = new URL(searchParams.get("redirect_uri"));
  callback.searchParams.set("code", "approved");
  callback.searchParams.set("state", searchParams.get("state"));
  return (await fetch(callback)).text();
}
