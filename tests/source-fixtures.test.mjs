import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { readSource, sourceSection } from "./helpers/source.mjs";

for (const [ending, newline] of [["LF", "\n"], ["CRLF", "\r\n"]]) {
  test(`source fixtures normalize ${ending} without changing escaped literal contents`, (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agy-source-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, "source with spaces.mjs");
    const lines = ['async function updateHostKey() {', '  return "literal \\r\\n preserved";', '}', 'async function refresh() {}', ''];
    fs.writeFileSync(file, lines.join(newline));
    const source = readSource(pathToFileURL(file));
    assert.equal(source, lines.join("\n"));
    assert.doesNotThrow(() => new vm.Script(sourceSection(source, "async function updateHostKey()", "async function refresh()")));
    assert.equal(fs.readFileSync(file, "utf8"), lines.join(newline), "reading source must not rewrite a file");
  });
}
test("missing source start identifies the actual missing boundary", () => {
  assert.throws(() => sourceSection("start\nend", "absent", "end"), /Missing source start: absent/);
});
test("missing source end is not reported as a missing function definition", () => {
  assert.throws(() => sourceSection("function present() {}", "function present()", "missing end"), /Missing source end after function present\(\): missing end/);
});
