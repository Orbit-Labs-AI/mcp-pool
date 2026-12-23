import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expandHome } from "../base/paths.mjs";
import { errorMessage } from "../base/redact.mjs";

export function findProgram(name, folders = []) {
  return [...(process.env.PATH ?? "").split(delimiter), ...folders]
    .filter(Boolean)
    .map((folder) => join(expandHome(folder), name))
    .find((path) => existsSync(path));
}

export function runProgram(program, args) {
  const { error, status, stdout, stderr } = spawnSync(program, args, { encoding: "utf8", timeout: 120_000 });
  if (error) return { ok: false, output: errorMessage(error) };
  return { ok: status === 0, output: `${stdout ?? ""}${stderr ?? ""}`.trim() };
}
