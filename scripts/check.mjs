#!/usr/bin/env node
// Static checks: JavaScript syntax, the launcher's shell syntax, JSON manifests and one shared version.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFESTS = ["package.json", ".claude-plugin/plugin.json", "plugin.json"];
const JSON_FILES = [...MANIFESTS, "mcp_config.json", ".pi-lens.json"];
const problems = [];

function scriptsIn(dir) {
  return readdirSync(join(ROOT, dir))
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => join(dir, name));
}

function check(label, fn) {
  try {
    fn();
  } catch (error) {
    problems.push(`${label}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
}

for (const file of ["src", "pi", "scripts", "test"].flatMap(scriptsIn)) {
  check(file, () => execFileSync(process.execPath, ["--check", join(ROOT, file)], { stdio: "pipe" }));
}
check("bin/mcp-pool", () => execFileSync("sh", ["-n", join(ROOT, "bin", "mcp-pool")], { stdio: "pipe" }));
function readJson(file) {
  try {
    return JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  } catch (error) {
    problems.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

const parsed = Object.fromEntries(JSON_FILES.map((file) => [file, readJson(file)]));
const version = parsed["package.json"]?.version;
for (const file of MANIFESTS) {
  if (parsed[file] && parsed[file].version !== version) {
    problems.push(`${file}: version ${parsed[file].version} differs from ${version}`);
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`check passed (version ${version})\n`);
