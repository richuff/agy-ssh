import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { spawnSync } from "node:child_process";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
const helper = section("function execSSHWithSsh2(", "function execSSHSpawn(");
function fixture() {
  const timers = new Map(), clients = []; let timerId = 0;
  class Client extends EventEmitter {
    constructor() { super(); this.ends = 0; this.execs = 0; clients.push(this); }
    connect() {}
    exec(command, callback) { this.execs++; this.callback = callback; if (this.throwExec) throw new Error("sync exec failed"); }
    end() { this.ends++; }
  }
  const ctx = vm.createContext({ Buffer, StringDecoder, ssh2: { Client }, createHostVerifier: () => () => true,
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout: (id) => timers.delete(id) });
  vm.runInContext(section("const MAX_STREAM_BUF_CHARS =", "function audit(") + helper + "this.exec=execSSHWithSsh2;", ctx);
  const task = ctx.exec({ host: "host" }, "command", 1000), client = clients[0];
  function stream() { const stream = new EventEmitter(); stream.stderr = new EventEmitter(); stream.closes = 0; stream.close = () => { stream.closes++; }; return stream; }
  return { task, client, timers, stream,
    ready() { client.emit("ready"); const s = stream(); client.callback(null, s); return s; } };
}
for (const channel of ["stdout", "stderr"]) {
  test(`one-shot ${channel} error settles failure without an unhandled stream exception`, async () => {
    const h = fixture(), stream = h.ready(); stream.emit("data", Buffer.from("partial-out")); stream.stderr.emit("data", Buffer.from("partial-err"));
    assert.doesNotThrow(() => (channel === "stdout" ? stream : stream.stderr).emit("error", new Error("channel failed")));
    const result = await h.task; assert.equal(result.ok, false); assert.equal(result.code, -1); assert.equal(result.out, "partial-out");
    assert.match(result.err, /partial-err/); assert.match(result.err, /channel failed/); assert.equal(h.timers.size, 0); assert.equal(h.client.ends, 1);
  });
}
test("synchronous exec setup exceptions are converted to a failed result", async () => {
  const h = fixture(); h.client.throwExec = true; assert.doesNotThrow(() => h.client.emit("ready"));
  const result = await h.task; assert.equal(result.ok, false); assert.match(result.err, /sync exec failed/); assert.equal(h.timers.size, 0);
});
for (const ready of [false, true]) {
  test(`connection close ${ready ? "during execution preserves partial output" : "before ready settles without waiting for the deadline"}`, async () => {
    const h = fixture(); if (ready) { const stream = h.ready(); stream.emit("data", Buffer.from("partial")); }
    h.client.emit("close"); assert.equal(h.timers.size, 0);
    const result = await h.task; assert.equal(result.ok, false); assert.equal(result.code, -1); assert.equal(result.out, ready ? "partial" : ""); assert.ok(result.err);
  });
}
test("a ready event after timeout cannot dispatch the command", async () => {
  const h = fixture(); [...h.timers.values()][0](); const result = await h.task; assert.equal(result.ok, false);
  h.client.emit("ready"); assert.equal(h.client.execs, 0); assert.equal(h.timers.size, 0);
});
test("a channel returned after timeout is closed and its late errors are absorbed", async () => {
  const h = fixture(); h.client.emit("ready"); [...h.timers.values()][0](); await h.task;
  const stream = h.stream(); h.client.callback(null, stream); assert.equal(stream.closes, 1);
  assert.doesNotThrow(() => stream.emit("error", new Error("late"))); assert.doesNotThrow(() => stream.stderr.emit("error", new Error("late stderr")));
  assert.equal(h.client.ends, 1); assert.equal(h.timers.size, 0);
});
test("connection error retains captured stdout/stderr and settles once", async () => {
  const h = fixture(), stream = h.ready(); stream.emit("data", Buffer.from("output")); stream.stderr.emit("data", Buffer.from("diagnostic"));
  h.client.emit("error", new Error("transport")); const result = await h.task;
  assert.equal(result.out, "output"); assert.match(result.err, /diagnostic/); assert.match(result.err, /transport/);
  h.client.emit("close"); stream.emit("close", 0); assert.equal(h.client.ends, 1); assert.equal(h.timers.size, 0);
});
test("successful close preserves split UTF-8, exit status and ignores later transport errors", async () => {
  const h = fixture(), stream = h.ready();
  for (const byte of Buffer.from("中文😀")) stream.emit("data", Buffer.from([byte]));
  for (const byte of Buffer.from("错误🚫")) stream.stderr.emit("data", Buffer.from([byte]));
  stream.emit("close", 0); const result = await h.task; assert.equal(result.ok, true); assert.equal(result.code, 0); assert.equal(result.out, "中文😀"); assert.equal(result.err, "错误🚫");
  assert.doesNotThrow(() => stream.emit("error", new Error("late"))); h.client.emit("close"); assert.equal(h.client.ends, 1);
});
test("nonzero remote exit is returned rather than thrown or retried", async () => {
  const h = fixture(), stream = h.ready(); stream.stderr.emit("data", Buffer.from("exit failed")); stream.emit("close", 7);
  const result = await h.task; assert.equal(result.ok, false); assert.equal(result.code, 7); assert.equal(result.err, "exit failed"); assert.equal(h.client.execs, 1);
});
test("exec callback failure clears its timer and ends only its connection", async () => {
  const h = fixture(); h.client.emit("ready"); h.client.callback(new Error("request rejected"));
  const result = await h.task; assert.equal(result.ok, false); assert.match(result.err, /request rejected/); assert.equal(h.timers.size, 0); assert.equal(h.client.ends, 1);
});
test("real event-loop stream error cannot terminate the process", () => {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {EventEmitter} from "node:events";
    import {StringDecoder} from "node:string_decoder";
    class Client extends EventEmitter {
      connect(){setImmediate(()=>this.emit("ready"));}
      exec(command,cb){const stream=new EventEmitter();stream.stderr=new EventEmitter();cb(null,stream);setImmediate(()=>stream.emit("error",new Error("injected channel failure")));}
      end(){}
    }
    const ssh2={Client};const createHostVerifier=()=>()=>true;const appendBounded=(a,b)=>a+b;
    ${helper}
    const result=await execSSHWithSsh2({},"command",1000);
    if(result.ok||!result.err.includes("injected channel failure"))process.exit(2);
    console.log("failure-contained");
  `], { encoding: "utf8", timeout: 5000 });
  assert.equal(child.status, 0, child.stderr); assert.match(child.stdout, /failure-contained/);
});
