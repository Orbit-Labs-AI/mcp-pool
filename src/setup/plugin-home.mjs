import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { peekJson, readJson, readLink } from "../base/files.mjs";
import { displayPath, expandHome } from "../base/paths.mjs";
import { IDENTITY, PACKAGE_ROOT } from "../identity.mjs";
import { step } from "./step.mjs";

function isSamePath(a, b) {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/** The installed copy, which every agent host loads. */
export class PluginHome {
  /** @param {string} [path] */
  constructor(path) {
    const chosen = path?.trim() || process.env.MCP_POOL_PLUGIN_HOME?.trim();
    this.path = chosen ? resolve(expandHome(chosen)) : join(homedir(), ".agents", "plugins", "mcp-pool");
    this.shown = displayPath(this.path);
    this.launcher = join(this.path, "bin", "mcp-pool");
    this.skills = join(this.path, "skills");
  }

  get #manifest() {
    return peekJson(join(this.path, "package.json"));
  }

  get version() {
    return this.#manifest.version;
  }

  // A parent repository doesn't make a deployed copy a checkout: only the sources include tests.
  get isCheckout() {
    if (existsSync(join(this.path, ".git"))) return true;
    if (!existsSync(join(this.path, "test"))) return false;
    for (let folder = dirname(this.path); folder !== homedir(); folder = dirname(folder)) {
      if (existsSync(join(folder, ".git"))) return true;
      if (dirname(folder) === folder) return false;
    }
    return false;
  }

  deploy({ dryRun = false, force = false } = {}) {
    if (isSamePath(PACKAGE_ROOT, this.path)) return step("ok", `${this.shown} (running in place)`);
    if (!force) this.#assertReplaceable();
    const was = this.version ? ` (was ${this.version})` : "";
    if (dryRun) return step("planned", `copy ${IDENTITY.version} to ${this.shown}${was}`);
    const staging = `${this.path}.staging-${process.pid}`;
    const previous = `${this.path}.previous-${process.pid}`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const { files = [] } = readJson(join(PACKAGE_ROOT, "package.json")) ?? {};
    for (const entry of ["package.json", ...files].filter((name) => existsSync(join(PACKAGE_ROOT, name))))
      cpSync(join(PACKAGE_ROOT, entry), join(staging, entry), { recursive: true });
    if (existsSync(this.path)) renameSync(this.path, previous);
    renameSync(staging, this.path);
    rmSync(previous, { recursive: true, force: true });
    return step("changed", `copied ${IDENTITY.version} to ${this.shown}${was}`);
  }

  /** What stands here is deleted: only an empty folder or an earlier copy may be. */
  #assertReplaceable() {
    const refuse = (what) => {
      throw new Error(`${this.shown} is ${what}; refusing to replace it. Move it aside first, then run install again.`);
    };
    if (this.isCheckout) refuse("a git checkout");
    if (!existsSync(this.path)) return;
    if (lstatSync(this.path).isSymbolicLink()) refuse("a symbolic link");
    if (this.#manifest.name !== IDENTITY.packageName && readdirSync(this.path).length > 0)
      refuse("not an mcp-pool copy");
  }

  /** Also when the command runs from the copy: what is loaded keeps working. */
  remove({ dryRun = false } = {}) {
    if (!existsSync(this.path)) return step("skipped", `${this.shown} does not exist`);
    if (this.isCheckout) return step("skipped", `kept ${this.shown} (source checkout)`);
    if (this.#manifest.name !== IDENTITY.packageName)
      return step("skipped", `kept ${this.shown} (not an ${IDENTITY.packageName} copy)`);
    if (dryRun) return step("planned", `remove ${this.shown}`);
    rmSync(this.path, { recursive: true, force: true });
    return step("changed", `removed ${this.shown}`);
  }
}

const commandLink = () => join(homedir(), ".local", "bin", "mcp-pool");

/** A command of another kind stays. A dead link and that of the former launcher do not. */
export function linkCommand({ launcher }, { dryRun = false, formerLauncher }) {
  const link = commandLink();
  const { exists, target } = readLink(link);
  const detail = `${displayPath(link)} → ${displayPath(launcher)}`;
  if (target === launcher) return step("ok", detail);
  if (exists && !(target && (!existsSync(target) || target === formerLauncher))) {
    const what = target ? ` → ${displayPath(target)}` : " (not a symlink)";
    return step("skipped", `kept ${displayPath(link)}${what}`);
  }
  if (dryRun) return step("planned", `link ${detail}`);
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { force: true });
  symlinkSync(launcher, link);
  return step("changed", detail);
}

export function unlinkCommand({ launcher }, { dryRun = false } = {}) {
  const link = commandLink();
  if (readLink(link).target !== launcher) return step("skipped", "no command link");
  if (dryRun) return step("planned", `remove ${displayPath(link)}`);
  rmSync(link, { force: true });
  return step("changed", `removed ${displayPath(link)}`);
}
