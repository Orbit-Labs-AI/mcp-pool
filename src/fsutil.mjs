import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** { exists, target }: whether `path` exists at all, and the absolute target when it is a symlink. */
export function readSymlink(path) {
  try {
    if (!lstatSync(path).isSymbolicLink()) {
      return { exists: true, target: undefined };
    }
    return { exists: true, target: resolve(dirname(path), readlinkSync(path)) };
  } catch {
    return { exists: false, target: undefined };
  }
}

export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function ensureDir(dirPath, mode = 0o700) {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true, mode });
  }
}

/** Writes through a temporary file and a rename, so readers never see a partial file. */
export function writeFileAtomic(filePath, content, mode = 0o600) {
  ensureDir(dirname(filePath));
  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const tmpPath = `${filePath}.tmp.${suffix}`;
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", mode });
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export function writeJsonAtomic(filePath, value, mode = 0o600) {
  writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, mode);
}

/** Parses JSON text that must hold an object. Empty text is an empty object; invalid JSON throws. */
function parseJsonObject(text, label = "JSON") {
  if (!text?.trim()) {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Invalid JSON in ${label}: ${errorMessage(error)}`, { cause: error });
  }
  return isPlainObject(parsed) ? parsed : {};
}

/** Reads a JSON object file. A missing file yields `fallback`; invalid JSON throws. */
export function readJsonFile(filePath, fallback = {}) {
  if (!existsSync(filePath)) {
    return fallback;
  }
  return parseJsonObject(readFileSync(filePath, "utf8"), filePath);
}

/** Like readJsonFile, but unreadable or corrupt files also yield `fallback`. */
export function readJsonFileLenient(filePath, fallback = {}) {
  try {
    return readJsonFile(filePath, fallback);
  } catch {
    return fallback;
  }
}

export function getFileMtimeMs(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

/** Normalizes a URL, or throws an error that names the offending value. */
export function normalizeUrl(value, label = "URL") {
  try {
    return new URL(value).href;
  } catch (error) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(value)}`, { cause: error });
  }
}
