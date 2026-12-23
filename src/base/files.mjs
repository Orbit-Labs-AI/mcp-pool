import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

/** @param {unknown} value @returns {value is Record<string, any>} */
export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const toJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

export function ensureDir(path, mode = 0o700) {
  if (!existsSync(path)) mkdirSync(path, { recursive: true, mode });
}

export function readLink(path) {
  try {
    const target = lstatSync(path).isSymbolicLink() ? resolve(dirname(path), readlinkSync(path)) : undefined;
    return { exists: true, target };
  } catch {
    return { exists: false, target: undefined };
  }
}

/** A linked config (dotfiles kept in a repository) is written through its link, also to a target that is not there yet. */
export function writeTargetOf(path) {
  const { target } = readLink(path);
  if (!target) return path;
  try {
    return realpathSync(path);
  } catch {
    return target;
  }
}

export function writeFileAtomic(path, content, mode = 0o600) {
  const target = writeTargetOf(path);
  ensureDir(dirname(target));
  const staged = `${target}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  try {
    writeFileSync(staged, content, { mode });
    renameSync(staged, target);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

export const writeJson = (path, value, mode) => writeFileAtomic(path, toJson(value), mode);

/** Null without a file. Throws for one that holds no object. @returns {Record<string, any> | null} */
export function readJson(path) {
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  if (!text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // JSON.parse can quote credentials from the file in its error message.
    throw new Error(`Invalid JSON in ${path}`);
  }
  if (!isRecord(parsed)) throw new Error(`Invalid JSON in ${path}: it holds no object`);
  return parsed;
}

/** For files that are only looked at: one that cannot be read counts as empty. */
export function peekJson(path) {
  try {
    return readJson(path) ?? {};
  } catch {
    return {};
  }
}

/** Two replacements within one millisecond have the same mtimeMs, but not the same revision. */
export function revisionOf(path) {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs].join(":");
  } catch {
    return "";
  }
}
