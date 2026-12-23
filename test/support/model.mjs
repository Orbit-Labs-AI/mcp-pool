import { createServer } from "node:http";
import { cleanUp } from "./files.mjs";

export const textOf = ({ content }) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("\n");

/** OpenAI-compatible streaming responses for Pi, served entirely on loopback. */
export async function localModel(t, respond = () => "Done.") {
  let calls = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const answer = await respond(JSON.parse(body));
    const delta =
      typeof answer === "string"
        ? { content: answer }
        : {
            tool_calls: [
              {
                index: 0,
                id: `call-${++calls}`,
                type: "function",
                function: { name: answer.tool, arguments: JSON.stringify(answer.args) },
              },
            ],
          };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const send = (record) =>
      response.write(
        `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: "fixture", ...record })}\n\n`,
      );
    send({ choices: [{ index: 0, delta, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] });
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });
    response.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanUp(t, async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    api: "openai-completions",
    apiKey: "local-fixture",
    models: [
      {
        id: "fixture",
        name: "Offline fixture",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 1024,
      },
    ],
  };
}
