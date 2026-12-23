// Edits a config file that belongs to another program and its user: single keys of a `[a.b]` table, or a whole table.
// Everything else in the file stays as it is, to the byte: their keys, comments and blank lines.

/** @import { Table } from "./types.d.mts" */

const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const KEY_PART = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*/y;

const toKey = (part) => (BARE_KEY.test(part) ? part : JSON.stringify(part));

/** Strings, numbers and lists of them read the same in JSON and in TOML. */
const toValue = (value) => (Array.isArray(value) ? `[${value.map(toValue).join(", ")}]` : JSON.stringify(value));

function unescape(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

function readKey(text, start) {
  const path = [];
  KEY_PART.lastIndex = start;
  for (;;) {
    const part = KEY_PART.exec(text);
    if (!part) return undefined;
    path.push(part[1] === undefined ? (part[2] ?? part[3] ?? "") : unescape(part[1]));
    if (text[KEY_PART.lastIndex] !== ".") return { path, end: KEY_PART.lastIndex };
    KEY_PART.lastIndex += 1;
  }
}

function readHeader(line) {
  const name = /^\s*\[{1,2}(.*?)\]{1,2}\s*(?:#.*)?$/.exec(line)?.[1];
  const key = name === undefined ? undefined : readKey(name, 0);
  return key?.end === name?.length ? key?.path : undefined;
}

function lineEnd(text, at) {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

function stringEnd(text, start) {
  const quote = text[start];
  const mark = text.startsWith(quote.repeat(3), start) ? quote.repeat(3) : quote;
  let at = start + mark.length;
  while (at < text.length && !text.startsWith(mark, at)) at += quote === '"' && text[at] === "\\" ? 2 : 1;
  at += mark.length;
  // A string on several lines may itself end with quotes, right before the three that close it.
  while (mark.length === 3 && text[at] === quote) at += 1;
  return Math.min(at, text.length);
}

/** Lists go on over lines and comments to their last bracket. */
function valueEnd(text, start) {
  let end = start;
  let depth = 0;
  for (let at = start; at < text.length;) {
    const char = text[at] ?? "";
    if (char === '"' || char === "'") {
      at = stringEnd(text, at);
      end = at;
    } else if (char === "\n" || char === "#") {
      if (depth === 0) break;
      at = lineEnd(text, at) + 1;
    } else {
      depth += "[{".includes(char) ? 1 : "]}".includes(char) ? -1 : 0;
      at += 1;
      if (!/\s/.test(char)) end = at;
    }
  }
  return end;
}

function readValue(raw) {
  if (/^\d[\d_]*$/.test(raw)) return Number(raw.replaceAll("_", ""));
  if (raw[0] === "'") return raw.slice(1, -1);
  if (raw[0] === '"') return unescape(raw.slice(1, -1));
  if (raw[0] !== "[") return undefined;
  const items = [];
  for (let at = 1; at < raw.length;) {
    if (raw[at] === "'" || raw[at] === '"') {
      const end = stringEnd(raw, at);
      items.push(readValue(raw.slice(at, end)));
      at = end;
    } else {
      at = raw[at] === "#" ? lineEnd(raw, at) : at + 1;
    }
  }
  return items;
}

// The first holds what stands before any header. A table ends with the line of its last pair: comments and blank lines after
// that may belong to the next one.
function parseTables(text) {
  let table = /** @type {Table} */ ({ path: [], start: 0, end: 0, pairs: [] });
  const tables = [table];
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at])) {
      at += 1;
      continue;
    }
    let end = lineEnd(text, at);
    if (text[at] === "[") {
      table = { path: readHeader(text.slice(at, end)), start: text.lastIndexOf("\n", at) + 1, end, pairs: [] };
      tables.push(table);
    } else if (text[at] !== "#") {
      const key = readKey(text, at);
      if (key && text[key.end] === "=") {
        const start = key.end + 1 + (/^[ \t]*/.exec(text.slice(key.end + 1, end))?.[0].length ?? 0);
        const pair = { path: key.path, start, end: valueEnd(text, start) };
        table.pairs.push(pair);
        end = lineEnd(text, pair.end);
        table.end = end;
      }
    }
    at = end;
  }
  return tables;
}

const isBelow = (path, prefix) => prefix.every((part, index) => path?.[index] === part);
const isAt = (path, other) => path?.length === other.length && isBelow(path, other);
const valueOf = (text, { start, end }) => readValue(text.slice(start, end));

export const tomlTablesWithCommand = (text, parent, command) =>
  parseTables(text)
    .filter(({ path }) => path?.length === 2 && path[0] === parent)
    .filter(({ pairs }) => pairs.some((pair) => isAt(pair.path, ["command"]) && valueOf(text, pair) === command))
    .map(({ path }) => path?.[1] ?? "");

export const hasTomlTable = (text, path) =>
  parseTables(text).some(
    (table) =>
      table.path &&
      (isBelow(table.path, path) || table.pairs.some((pair) => isBelow([...(table.path ?? []), ...pair.path], path))),
  );

export function removeTomlTable(text, path) {
  const doomed = parseTables(text).filter((table) => table.path && isBelow(table.path, path));
  return doomed.reduceRight((rest, { start, end }) => {
    const before = rest.slice(0, start);
    const after = rest.slice(end).replace(/^(?:[ \t]*\r?\n)+/, "");
    return after || !before.trim() ? before + after : `${before.trimEnd()}\n`;
  }, text);
}

export function setTomlKeys(text, path, entries) {
  const lines = Object.entries(entries).map(([key, value]) => ({
    key,
    value,
    line: `${toKey(key)} = ${toValue(value)}`,
  }));
  const table = parseTables(text).find((candidate) => isAt(candidate.path, path));
  if (!table) {
    const block = [`[${path.map(toKey).join(".")}]`, ...lines.map(({ line }) => line), ""].join("\n");
    return text.trim() ? `${text.trimEnd()}\n\n${block}` : block;
  }
  const edits = [];
  // A key that is missing goes below the one before it.
  let below = lineEnd(text, table.start);
  for (const { key, value, line } of lines) {
    const pair = table.pairs.find((candidate) => isAt(candidate.path, [key]));
    if (!pair) {
      edits.push({ start: below, end: below, by: `\n${line}` });
      continue;
    }
    if (toValue(valueOf(text, pair) ?? null) !== toValue(value))
      edits.push({ start: pair.start, end: pair.end, by: toValue(value) });
    below = lineEnd(text, pair.end);
  }
  // From the end, so that the places found stay right; of two at one place the later one first.
  return edits
    .toReversed()
    .toSorted((a, b) => b.start - a.start)
    .reduce((rest, { start, end, by }) => rest.slice(0, start) + by + rest.slice(end), text);
}
