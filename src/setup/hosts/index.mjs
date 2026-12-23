import { AntigravityHost } from "./agy.mjs";
import { ClaudeHost } from "./claude.mjs";
import { CodexHost } from "./codex.mjs";
import { PiHost } from "./pi.mjs";

export const HOSTS = [new PiHost(), new CodexHost(), new ClaudeHost(), new AntigravityHost()];

export function selectHosts(/** @type {string | undefined} */ names) {
  if (!names) return HOSTS.filter((host) => host.isPresent);
  const wanted = names
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const unknown = wanted.filter((name) => !HOSTS.some((host) => host.name === name));
  if (unknown.length > 0)
    throw new Error(
      `Unknown host(s): ${unknown.join(", ")}. Known hosts: ${HOSTS.map(({ name }) => name).join(", ")}.`,
    );
  return HOSTS.filter(({ name }) => wanted.includes(name));
}
