import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { after } from "node:test";
import { tempDir } from "./files.mjs";
import { ROOT } from "./home.mjs";

export function npmPack(destination) {
  const args = [
    "pack",
    "--json",
    "--ignore-scripts",
    ...(destination ? ["--pack-destination", destination] : ["--dry-run"]),
  ];
  const output = execFileSync("npm", args, { cwd: ROOT, encoding: "utf8" });
  // npm 11 prints an array; npm 12 keys the result by package name.
  const [entry] = Object.values(JSON.parse(output));
  return entry;
}

/** Install the tarball, without dependencies from the checkout. */
export function packedPackage() {
  const base = tempDir({ after }, "mcp-pool-package-");
  const { filename, name } = npmPack(base);
  execFileSync(
    "npm",
    [
      "install",
      "--offline",
      "--prefix",
      base,
      "--no-save",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      join(base, filename),
    ],
    { cwd: base },
  );
  return join(base, "node_modules", name);
}
