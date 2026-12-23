import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseSync, Visitor } from "oxc-parser";
import { readJson } from "./files.mjs";
import { ROOT } from "./home.mjs";

function imports(file) {
  const { program, errors } = parseSync(file, readFileSync(join(ROOT, file), "utf8"));
  assert.deepEqual(errors, [], file);
  const edges = new Set();
  const add = ({ source }) => {
    if (source?.value?.startsWith(".")) edges.add(join(dirname(file), source.value));
  };
  new Visitor({
    ImportDeclaration: add,
    ImportExpression: add,
    ExportAllDeclaration: add,
    ExportNamedDeclaration: add,
  }).visit(program);
  return edges;
}

export function checkImports() {
  const { layers, uses } = readJson(join(ROOT, "architecture.json"));
  const modules = layers.flatMap(({ modules }, level) => modules.map((path) => ({ path, level })));
  for (const { path } of modules) assert.ok(existsSync(join(ROOT, path)), path);
  const moduleOf = (file) => modules.find(({ path }) => file === path || file.startsWith(path + "/"));
  const graph = new Map();
  for (const folder of ["src", "pi"]) {
    for (const name of readdirSync(join(ROOT, folder), { recursive: true })) {
      if (!name.endsWith(".mjs")) continue;
      const file = join(folder, name);
      const from = moduleOf(file);
      assert.ok(from, `Missing module for ${file}`);
      const edges = imports(file);
      graph.set(file, edges);
      for (const target of edges) {
        assert.ok(existsSync(join(ROOT, target)), `${file} imports missing ${target}`);
        if (target.startsWith("vendor/")) continue;
        const to = moduleOf(target);
        assert.ok(
          to &&
            (to === from || to.level > from.level || (to.level === from.level && uses[from.path]?.includes(to.path))),
          `${file} may not import ${target}`,
        );
      }
    }
  }
  const done = new Set();
  function visit(file, path) {
    if (done.has(file)) return;
    assert.ok(!path.includes(file), `Import cycle: ${[...path, file].join(" → ")}`);
    for (const next of graph.get(file) ?? []) visit(next, [...path, file]);
    done.add(file);
  }
  for (const file of graph.keys()) visit(file, []);
}
