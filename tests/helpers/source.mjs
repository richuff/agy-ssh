import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// VM source fixtures must not depend on core.autocrlf or checkout line endings.
// Only normalize source text, never user data, expected output or file contents.
export function readSource(file) {
  return readFileSync(file, "utf8").replace(/\r\n/g, "\n");
}

// Some legacy tests still slice source. Keep separate start/end diagnostics so a
// missing boundary is not incorrectly reported as a missing function definition.
export function sourceSection(source, from, to) {
  const start = source.indexOf(from);
  assert.ok(start >= 0, `Missing source start: ${from}`);
  const end = source.indexOf(to, start + from.length);
  assert.ok(end > start, `Missing source end after ${from}: ${to}`);
  return source.slice(start, end);
}
