import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import "./guard.mjs";

const undone = new WeakMap();

/** Release resources in reverse order: end a process before removing its working directory. */
export function cleanUp(t, undo) {
  const known = undone.get(t);
  if (known) {
    known.push(undo);
    return;
  }
  const steps = [undo];
  undone.set(t, steps);
  t.after(async () => {
    const errors = [];
    while (steps.length) {
      try {
        await steps.pop()();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw errors.length === 1 ? errors[0] : new AggregateError(errors, "Cleaning up after a test failed");
  });
}

/** A folder that goes with the test; macOS links its temporary folder, so the path is the real one. */
export function tempDir(t, prefix = "mcp-pool-test-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanUp(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

/** Writes files below `root`: strings and buffers as they are, everything else as JSON. */
export function writeFiles(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    const raw = typeof content === "string" || ArrayBuffer.isView(content);
    writeFileSync(path, raw ? content : `${JSON.stringify(content, null, 2)}\n`);
  }
  return root;
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Sets environment variables for one test; undefined removes one. */
export function setEnv(t, variables) {
  const before = Object.fromEntries(Object.keys(variables).map((name) => [name, process.env[name]]));
  const apply = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  apply(variables);
  cleanUp(t, () => apply(before));
}
