import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
const historyCode = section("let historyCache =", "function connectionCredential(");
const shutdownCode = section("let shuttingDown = false;", 'process.on("SIGTERM"');
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agy-history-write-")); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "history.json"); fs.writeFileSync(file, "[]");
  const timers = new Map(), errors = [], closed = [], exits = []; let id = 0;
  const state = { fail: false, writes: 0 };
  const ctx = vm.createContext({ ...fs, randomUUID, HISTORY_FILE: file,
    renameSync(from, to) { state.writes++; if (state.fail) throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); fs.renameSync(from, to); },
    setTimeout(fn) { const value = id++; timers.set(value, fn); return value; }, clearTimeout(value) { timers.delete(value); },
    console: { error: (...args) => errors.push(args.join(" ")), log() {} },
    sessionManager: { close: (name) => closed.push(name) }, server: { close: () => closed.push("http") }, process: { exit: (code) => exits.push(code) } });
  vm.runInContext(section("function readJson(", "let serversCache =") + historyCode + shutdownCode +
    "this.push=pushHistory;this.read=readHistory;this.stop=shutdown;", ctx);
  return { ctx, file, directory, timers, errors, closed, exits, state,
    disk: () => JSON.parse(fs.readFileSync(file, "utf8")),
    tick() { assert.equal(timers.size, 1); const [key, fn] = timers.entries().next().value; timers.delete(key); fn(); } };
}
test("delayed write failure is contained and reports the storage error", (t) => {
  const h = fixture(t); h.state.fail = true; h.ctx.push({ command: "one" });
  assert.doesNotThrow(() => h.tick()); assert.equal(h.errors.length, 1); assert.match(h.errors[0], /disk full/);
  assert.deepEqual(h.disk(), []); assert.equal(h.ctx.read()[0].command, "one");
  assert.ok(!fs.readdirSync(h.directory).some((name) => name.endsWith(".tmp")));
});
test("a subsequent command retries the retained history after storage recovers", (t) => {
  const h = fixture(t); h.state.fail = true; h.ctx.push({ command: "one" }); assert.doesNotThrow(() => h.tick());
  h.state.fail = false; h.ctx.push({ command: "two" }); h.tick();
  assert.deepEqual(h.disk().map((entry) => entry.command), ["two", "one"]); assert.equal(h.timers.size, 0);
});
test("failed timer flush is retried on shutdown even with no pending write timer", (t) => {
  const h = fixture(t); h.state.fail = true; h.ctx.push({ command: "kept" }); assert.doesNotThrow(() => h.tick());
  h.state.fail = false; h.ctx.stop("SIGTERM"); assert.deepEqual(h.disk().map((entry) => entry.command), ["kept"]);
  assert.deepEqual(h.closed, ["all", "http"]); assert.deepEqual(h.exits, [0]);
});
test("persistent failure during shutdown does not skip SSH and HTTP cleanup", (t) => {
  const h = fixture(t); h.state.fail = true; h.ctx.push({ command: "one" });
  assert.doesNotThrow(() => h.ctx.stop("SIGTERM")); assert.equal(h.timers.size, 0);
  assert.deepEqual(h.closed, ["all", "http"]); assert.deepEqual(h.exits, [0]); assert.equal(h.errors.length, 1);
});
test("shutdown failure after a failed timer is reported again without retry timers", (t) => {
  const h = fixture(t); h.state.fail = true; h.ctx.push({ command: "one" }); assert.doesNotThrow(() => h.tick());
  assert.equal(h.timers.size, 0); assert.equal(h.state.writes, 1);
  assert.doesNotThrow(() => h.ctx.stop("SIGINT")); assert.equal(h.errors.length, 2); assert.equal(h.timers.size, 0); assert.equal(h.state.writes, 2);
});
test("100 burst entries coalesce behind timer ID zero into one write", (t) => {
  const h = fixture(t); for (let i = 0; i < 100; i++) h.ctx.push({ command: `command-${i}` });
  assert.equal(h.timers.size, 1); h.tick(); assert.equal(h.state.writes, 1); assert.equal(h.disk().length, 100);
  assert.equal(h.disk()[0].command, "command-99"); assert.equal(h.disk().at(-1).command, "command-0");
});
test("successful timer flush does not trigger a redundant shutdown write", (t) => {
  const h = fixture(t); h.ctx.push({ command: "one" }); h.tick(); h.ctx.stop("SIGTERM"); assert.equal(h.state.writes, 1);
});
test("shutdown before debounce flushes once and clears its scheduled callback", (t) => {
  const h = fixture(t); h.ctx.push({ command: "one" }); h.ctx.stop("SIGTERM");
  assert.equal(h.timers.size, 0); assert.equal(h.state.writes, 1); assert.equal(h.disk()[0].command, "one");
});
test("shutdown without history activity does not create or overwrite history", (t) => {
  const h = fixture(t); fs.writeFileSync(h.file, "corrupt existing history"); h.ctx.stop("SIGTERM");
  assert.equal(h.state.writes, 0); assert.equal(fs.readFileSync(h.file, "utf8"), "corrupt existing history"); assert.deepEqual(h.closed, ["all", "http"]);
});
test("corrupt history read schedules no flush and shutdown leaves it untouched", (t) => {
  const h = fixture(t); fs.writeFileSync(h.file, "not json"); h.ctx.push({ command: "skip" });
  assert.equal(h.timers.size, 0); assert.equal(h.errors.length, 1); h.ctx.stop("SIGTERM"); assert.equal(fs.readFileSync(h.file, "utf8"), "not json"); assert.equal(h.state.writes, 0);
});
test("retained history stays bounded through repeated failures and recovery", (t) => {
  const h = fixture(t); h.state.fail = true;
  for (let i = 0; i < 4; i++) { for (let j = 0; j < 40; j++) h.ctx.push({ command: `${i}-${j}` }); assert.doesNotThrow(() => h.tick()); }
  assert.equal(h.ctx.read().length, 100); h.state.fail = false; h.ctx.stop("SIGTERM"); assert.equal(h.disk().length, 100); assert.equal(h.disk()[0].command, "3-39");
});
test("real event-loop delayed storage failure does not terminate the daemon process", () => {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    let attempts=0;
    function readJson(){return [];}
    function isRecordList(){return true;}
    function writeJson(){attempts++;throw new Error("injected ENOSPC");}
    const HISTORY_FILE="fixture";
    ${historyCode}
    pushHistory({command:"already executed"});
    setTimeout(()=>{console.log("still-alive attempts="+attempts);},650);
  `], { encoding: "utf8", timeout: 5000 });
  assert.equal(child.status, 0, child.stderr); assert.match(child.stdout, /still-alive attempts=1/); assert.match(child.stderr, /injected ENOSPC/);
});
