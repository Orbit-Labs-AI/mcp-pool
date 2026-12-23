import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Root of the installed package, which is also the plugin directory every agent host loads. */
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readManifest() {
  const path = join(PACKAGE_ROOT, "package.json");
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`mcp-pool cannot read ${path}; reinstall the package.`, { cause: error });
  }
}

const manifest = readManifest();

export const IDENTITY = Object.freeze({
  packageName: manifest.name,
  version: manifest.version,
  launcher: join(PACKAGE_ROOT, "bin", "mcp-pool"),
});
