// Exa's Agent runs. Only the account that started a run can look it up or continue it. Which calls are about a run shows in
// its ID, not in the tool's name: Exa added agent_run_status to agent_run, and may add more.
const RUN_ID = /^agent_run_[A-Za-z0-9_-]+$/;
/** In plain text a tool's name looks like an ID (agent_run_status), but an ID has digits. */
const RUN_ID_IN_TEXT = /\bagent_run_(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]+/;

export const isRunId = (value) => typeof value === "string" && RUN_ID.test(value);

export const requestedRun = (args) => [args.runId, args.previousRunId].find(isRunId);

/** An ID in mere text counts only for the run tools: a search result can quote one. */
export function runOf(tool, args, result) {
  const id = [args.runId, result?.structuredContent?.id].find(isRunId);
  if (id || !tool.startsWith("agent_run")) return id;
  const texts = Array.isArray(result?.content) ? result.content.map((block) => block?.text) : [];
  return RUN_ID_IN_TEXT.exec(texts.join("\n"))?.[0];
}
