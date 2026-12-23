import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { readJson } from "../../base/files.mjs";
import { displayPath, expandHome, piAgentDir } from "../../base/paths.mjs";
import { IDENTITY } from "../../identity.mjs";
import { FormerInstall } from "../former-install.mjs";
import { findProgram, runProgram } from "../programs.mjs";
import { step } from "../step.mjs";
import { AgentHost } from "./host.mjs";

const NPM_SOURCE = `npm:${IDENTITY.packageName}`;

const piProgram = () => findProgram("pi", [join(piAgentDir(), "bin")]);

function registrationsOf(plugin) {
  const { packages } = readJson(join(piAgentDir(), "settings.json")) ?? {};
  const sources = (Array.isArray(packages) ? packages : [])
    .map((entry) => (typeof entry === "string" ? entry : entry?.source))
    .filter((source) => typeof source === "string");
  // Relative to Pi's settings. `pi remove` reads a path relative to the current folder, so it gets the whole one.
  const pathOf = (source) => resolve(piAgentDir(), expandHome(source));
  const local = sources.find((source) => !/^(npm|git|https?|ssh):/.test(source) && pathOf(source) === plugin.path);
  // This package with or without a version, not npm:@orbit-labs-ai/mcp-pool-extra.
  const npm = sources.find((source) => source === NPM_SOURCE || source.startsWith(`${NPM_SOURCE}@`));
  return { local, npm };
}

export class PiHost extends AgentHost {
  name = "pi";

  get isPresent() {
    return existsSync(piAgentDir()) || piProgram() !== undefined;
  }

  status(plugin) {
    const { local, npm } = registrationsOf(plugin);
    if (local) return step("ok", `package ${local} (extension: /mcp-pool command and one MCP server per pool)`);
    if (npm) return step("warning", `registered as ${npm}; run mcp-pool install to load ${plugin.shown} instead`);
    return step("missing", "not registered");
  }

  install(plugin, { dryRun = false }) {
    const { local, npm } = registrationsOf(plugin);
    if (!local && !npm) {
      if (dryRun) return step("planned", `pi install ${plugin.path}`);
      const pi = piProgram();
      if (!pi) return step("error", "pi command not found");
      const { ok, output } = runProgram(pi, ["install", plugin.path]);
      if (!ok) return step("error", output);
    }
    // Keep working legacy servers until the extension is registered.
    const removed = dryRun ? [] : new FormerInstall().removeServers();
    const note = removed.length > 0 ? `; removed legacy mcp.json servers ${removed.join(", ")}` : "";
    if (npm) return step("warning", `also registered as ${npm}: remove it with "pi remove ${npm}"${note}`);
    if (local) return step("ok", `already registered${note}`);
    return step("changed", `pi install ${displayPath(plugin.path)}${note}`);
  }

  /** Both registrations: one that is left keeps loading the pools in every session. */
  uninstall(plugin, { dryRun = false }) {
    const { local, npm } = registrationsOf(plugin);
    const sources = [local && plugin.path, npm].filter((source) => source !== undefined);
    if (sources.length === 0) return step("skipped", "not registered");
    if (dryRun) return step("planned", sources.map((source) => `pi remove ${source}`).join("; "));
    const pi = piProgram();
    if (!pi) return step("error", "pi command not found");
    const runs = sources.map((source) => ({ source, ...runProgram(pi, ["remove", source]) }));
    const said = runs.map(({ source, ok, output }) => `pi remove ${source}${ok ? "" : `: ${output}`}`).join("; ");
    return step(runs.every(({ ok }) => ok) ? "changed" : "error", said);
  }
}
