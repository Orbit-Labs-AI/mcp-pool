// Minimal line-based TOML editing: enough to own whole `[a.b]` tables (and their sub-tables) in a
// config file written by another tool, without rewriting anything else in it.
const BARE_KEY = /^[A-Za-z0-9_-]+$/;
const KEY_TOKEN = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*/y;

function tomlKey(segment) {
  return BARE_KEY.test(segment) ? segment : JSON.stringify(segment);
}

function tomlTableHeader(path) {
  return `[${path.map(tomlKey).join(".")}]`;
}

/** TOML value for strings, numbers, booleans and arrays of those. */
function tomlValue(value) {
  if (Array.isArray(value)) {
    return `[${value.map(tomlValue).join(", ")}]`;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(String(value));
}

function unescapeBasicString(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

/** Key path of a table header line ("[a.b]" or "[[a.b]]"), or undefined for any other line. */
export function parseTableHeader(line) {
  const match = /^\s*\[{1,2}(.*?)\]{1,2}\s*(?:#.*)?$/.exec(line);
  if (!match) {
    return undefined;
  }
  const text = match[1];
  const path = [];
  KEY_TOKEN.lastIndex = 0;
  while (KEY_TOKEN.lastIndex < text.length) {
    const token = KEY_TOKEN.exec(text);
    if (!token) {
      return undefined;
    }
    path.push(token[1] === undefined ? (token[2] ?? token[3]) : unescapeBasicString(token[1]));
    if (KEY_TOKEN.lastIndex < text.length && text[KEY_TOKEN.lastIndex] !== ".") {
      return undefined;
    }
    KEY_TOKEN.lastIndex += 1;
  }
  return path;
}

function startsWithPath(path, prefix) {
  return prefix.every((segment, index) => path[index] === segment);
}

function countMarkers(line, marker) {
  return line.split(marker).length - 1;
}

/** Splits the text into a preamble and table sections, skipping header-like lines inside multi-line strings. */
function splitSections(text) {
  const sections = [{ path: undefined, lines: [] }];
  let openString;
  for (const line of text.split("\n")) {
    const header = openString ? undefined : parseTableHeader(line);
    if (header) {
      sections.push({ path: header, lines: [] });
    }
    sections.at(-1).lines.push(line);
    for (const marker of ['"""', "'''"]) {
      if (countMarkers(line, marker) % 2 === 0) {
        continue;
      }
      if (openString === undefined) {
        openString = marker;
      } else if (openString === marker) {
        openString = undefined;
      }
    }
  }
  return sections;
}

export function hasTomlTable(text, path) {
  return splitSections(text).some((section) => section.path && startsWithPath(section.path, path));
}

/** Removes the table at `path` and all of its sub-tables. */
export function removeTomlTable(text, path) {
  const kept = splitSections(text).filter((section) => !(section.path && startsWithPath(section.path, path)));
  return kept
    .map((section) => section.lines.join("\n"))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

/** Replaces the table at `path` (and its sub-tables) with one holding `entries`, appended at the end. */
export function upsertTomlTable(text, path, entries) {
  const base = removeTomlTable(text, path).replace(/\s+$/, "");
  const body = Object.entries(entries).map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}`);
  const block = [tomlTableHeader(path), ...body].join("\n");
  return base ? `${base}\n\n${block}\n` : `${block}\n`;
}
