import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
const sessionCode = section("class PersistentSession {", "class SessionManager {");
const turn = () => new Promise(setImmediate);
function fixture() {
  const clients = [], timers = new Map(); let timerId = 0;
  class Client extends EventEmitter {
    constructor() { super(); this.shellCalls = 0; this.ends = 0; clients.push(this); }
    connect() {}
    shell(_pty, callback) { this.shellCalls++; this.callback = callback; if (this.throwShell) throw new Error("shell setup failed"); }
    end() { this.ends++; }
  }
  const ctx = vm.createContext({ Buffer, StringDecoder, randomUUID, ssh2: { Client }, createHostVerifier: () => () => true, process: { env: {} },
    setTimeout(fn, delay) { const id = ++timerId; timers.set(id, { fn, delay }); return id; }, clearTimeout: (id) => timers.delete(id) });
  vm.runInContext(section("const MAX_STREAM_BUF_CHARS =", "function audit(") + sessionCode + "this.Session=PersistentSession;", ctx);
  const session = new ctx.Session("test", { name: "A", hostname: "host", user: "user" }, null, "test");
  function stream() {
    const stream = new EventEmitter(); stream.stderr = new EventEmitter(); stream.writes = []; stream.ends = 0; stream.closes = 0;
    stream.write = (data) => { stream.writes.push(data); if (stream.throwWrite) throw new Error("init write failed"); };
    stream.end = () => { stream.ends++; }; stream.close = () => { stream.closes++; };
    stream.ack = () => { const marker = stream.writes[0].match(/__AGY_INIT_[a-f0-9]+__/)[0]; stream.emit("data", Buffer.from(`\n${marker}:/work\n`)); };
    return stream;
  }
  return { ctx, session, clients, timers, stream,
    start() { const task = session.connect(); const client = clients.at(-1); client.emit("ready"); const channel = stream(); client.callback(null, channel); return { task, client, channel }; },
    async connected() { const h = this.start(); h.channel.ack(); await h.task; return h; },
    tick(delay) { const entry = [...timers].find(([, timer]) => timer.delay === delay); assert.ok(entry, `missing ${delay}ms timer`); timers.delete(entry[0]); entry[1].fn(); } };
}
for (const which of ["stdout", "stderr"]) {
  test(`${which} channel failure during initialization rejects and clears both timers/listeners`, async () => {
    const h = fixture(), init = h.start(), rejected = assert.rejects(init.task, /channel failure/);
    assert.doesNotThrow(() => (which === "stdout" ? init.channel : init.channel.stderr).emit("error", new Error("channel failure")));
    assert.equal(h.timers.size, 0); await rejected; assert.equal(init.channel.listenerCount("data"), 0); assert.notEqual(h.session.state, "connected");
  });
}
test("shell channel closing during initialization rejects without accepting the fallback timer", async () => {
  const h = fixture(), init = h.start(), rejected = assert.rejects(init.task, /关闭|closed/i);
  init.channel.emit("close"); assert.equal(h.timers.size, 0); await rejected;
});
test("synchronous shell setup exception rejects instead of escaping ready callback", async () => {
  const h = fixture(), task = h.session.connect(), client = h.clients[0], rejected = assert.rejects(task, /shell setup failed/);
  client.throwShell = true; assert.doesNotThrow(() => client.emit("ready")); await rejected; assert.equal(h.timers.size, 0);
});
test("initial write exception fails connection rather than publishing a broken connected session", async () => {
  const h = fixture(), task = h.session.connect(), client = h.clients[0], rejected = assert.rejects(task, /init write failed/);
  client.emit("ready"); const channel = h.stream(); channel.throwWrite = true; client.callback(null, channel);
  assert.notEqual(h.session.state, "connected"); await rejected; assert.equal(h.timers.size, 0);
});
test("late ready after connect timeout cannot request a shell", async () => {
  const h = fixture(), task = h.session.connect(), client = h.clients[0], rejected = assert.rejects(task, /超时/);
  h.tick(15000); await rejected; client.emit("ready"); assert.equal(client.shellCalls, 0); assert.equal(h.timers.size, 0);
});
test("shell delivered after connect timeout is disposed without installing an init timer", async () => {
  const h = fixture(), task = h.session.connect(), client = h.clients[0], rejected = assert.rejects(task, /超时/);
  client.emit("ready"); h.tick(15000); await rejected;
  const channel = h.stream(); client.callback(null, channel); assert.equal(h.timers.size, 0); assert.ok(channel.ends + channel.closes > 0);
  assert.doesNotThrow(() => channel.emit("error", new Error("late"))); assert.doesNotThrow(() => channel.stderr.emit("error", new Error("late stderr")));
});
test("connection failure during init clears the init fallback and data listener as well as deadline", async () => {
  const h = fixture(), init = h.start(), rejected = assert.rejects(init.task, /connection failed/);
  init.client.emit("error", new Error("connection failed")); await rejected;
  assert.equal(h.timers.size, 0); assert.equal(init.channel.listenerCount("data"), 0);
});
for (const which of ["stdout", "stderr"]) {
  test(`${which} error during execution returns captured output without waiting for timeout`, async () => {
    const h = fixture(), init = await h.connected(), task = h.session.run("first", 30000); await turn();
    init.channel.emit("data", Buffer.from("partial-out")); init.channel.stderr.emit("data", Buffer.from("partial-err"));
    assert.doesNotThrow(() => (which === "stdout" ? init.channel : init.channel.stderr).emit("error", new Error("channel failed")));
    assert.equal(h.timers.size, 0); const result = await task; assert.equal(result.ok, false); assert.equal(result.code, -1);
    assert.equal(result.stdout, "partial-out"); assert.match(result.stderr, /partial-err/); assert.match(result.stderr, /channel failed/);
    assert.equal(h.session.currentTask, null); assert.equal(h.session.queue.length, 0); assert.equal(h.session.state, "disconnected");
  });
}
for (const transport of ["channel", "connection"]) {
  test(`${transport} close during a running command settles immediately`, async () => {
    const h = fixture(), init = await h.connected(), task = h.session.run("first", 30000); await turn();
    init[transport === "channel" ? "channel" : "client"].emit("close"); assert.equal(h.timers.size, 0);
    const result = await task; assert.equal(result.ok, false); assert.equal(h.session.queue.length, 0);
  });
}
test("queued commands reconnect once; the failed command is not replayed and stale transport events are ignored", async () => {
  const h = fixture(), init = await h.connected(); const first = h.session.run("first", 30000), second = h.session.run("second", 30000); await turn();
  // Closing a failed channel/client may synchronously emit more events.
  init.channel.close = () => { init.channel.emit("error", new Error("reentrant channel")); init.channel.emit("close"); };
  init.client.end = () => { init.client.emit("error", new Error("reentrant connection")); init.client.emit("close"); };
  init.client.emit("error", new Error("lost")); await turn();
  assert.equal(h.clients.length, 2); const failed = await first; assert.equal(failed.ok, false);
  const next = h.clients[1]; next.emit("ready"); const channel = h.stream(); next.callback(null, channel); channel.ack(); await turn();
  assert.ok(channel.writes[1].startsWith("second\n")); assert.equal(channel.writes.some((data) => data.startsWith("first\n")), false);
  assert.doesNotThrow(() => init.channel.emit("error", new Error("stale"))); init.channel.emit("close"); init.client.emit("close"); init.channel.emit("data", Buffer.from("poison"));
  assert.equal(h.session.client, next); assert.equal(h.session.state, "connected"); assert.equal(h.session.stdoutBuf, "");
  const marker = h.session.currentTask.sentinel; channel.emit("data", Buffer.from(`second output\n${marker}:0:/work\n`)); channel.stderr.emit("data", Buffer.from(`\n${marker}_ERR\n`));
  const result = await second; assert.equal(result.ok, true); assert.equal(result.stdout, "second output"); assert.equal(h.timers.size, 0); h.session.close();
});
test("an idle channel error is contained and the next command establishes a fresh transport", async () => {
  const h = fixture(), init = await h.connected();
  assert.doesNotThrow(() => init.channel.emit("error", new Error("idle failure")));
  assert.equal(h.session.state, "disconnected"); assert.equal(h.session.currentTask, null); assert.equal(h.timers.size, 0);
  const task = h.session.run("after idle", 30000); await turn(); assert.equal(h.clients.length, 2);
  const client = h.clients[1]; client.emit("ready"); const channel = h.stream(); client.callback(null, channel); channel.ack(); await turn();
  const marker = h.session.currentTask.sentinel; channel.emit("data", Buffer.from(`ok\n${marker}:0:/work\n`)); channel.stderr.emit("data", Buffer.from(`\n${marker}_ERR\n`));
  assert.equal((await task).stdout, "ok"); assert.equal(h.timers.size, 0); h.session.close();
});
test("synchronous command-write failure detaches the broken transport instead of keeping it connected", async () => {
  const h = fixture(), init = await h.connected(); init.channel.throwWrite = true;
  const result = await h.session.run("broken write", 30000);
  assert.equal(result.ok, false); assert.match(result.stderr, /init write failed/); assert.equal(h.session.state, "disconnected");
  assert.equal(h.session.stream, null); assert.equal(h.session.client, null); assert.equal(h.timers.size, 0); assert.equal(h.session.queue.length, 0);
});
test("close while queue awaits readiness cannot resume stale command dispatch or increment its count", async () => {
  const h = fixture(); await h.connected(); const task = h.session.run("cancelled", 30000); h.session.close(); await task; await turn();
  assert.equal(h.session.commandCount, 0); assert.equal(h.timers.size, 0); assert.equal(h.session.queue.length, 0);
});
test("ordinary task completion still waits for split stdout and stderr markers", async () => {
  const h = fixture(), init = await h.connected(), task = h.session.run("normal", 30000); await turn();
  const marker = h.session.currentTask.sentinel;
  init.channel.emit("data", Buffer.from(`out\n${marker}:0:/next`)); assert.equal(h.session.running, true);
  init.channel.emit("data", Buffer.from("\n")); assert.equal(h.session.running, true);
  init.channel.stderr.emit("data", Buffer.from(`err\n${marker}_ERR\n`)); const result = await task;
  assert.equal(result.ok, true); assert.equal(result.stdout, "out"); assert.equal(result.stderr, "err"); assert.equal(result.cwd, "/next"); assert.equal(h.timers.size, 0); h.session.close();
});
test("healthy initialization without a marker retains the existing five-second fallback", async () => {
  const h = fixture(), init = h.start(); h.tick(5000); await init.task;
  assert.equal(h.session.state, "connected"); assert.equal(h.timers.size, 0); h.session.close();
});
test("the exec route returns a dispatched task failure without invoking one-shot fallback", async () => {
  const h = fixture(), init = await h.connected(); let fallbacks = 0;
  Object.assign(h.ctx, { readBody: async (req) => req.body, ensureServers: () => [{ name: "A", hostname: "host", user: "user" }],
    connectionCredential: () => ({ credential: null }), checkCommand: () => null, clampTimeout: () => 30000,
    audit() {}, pushHistory() {}, pushTerminalLog() {}, console: { warn() {} },
    sessionManager: { getOrCreateSession: async () => h.session },
    execSSH: async () => { fallbacks++; return { ok: true, code: 0, out: "replayed" }; },
    json: (_res, body, status = 200) => ({ body, status }) });
  vm.runInContext('this.route=async function(){const p="/api/exec",method="POST",req={body:{server:"A",command:"once"}},res={};' +
    section('    if (p === "/api/exec" &&', '    /* ---- 批量执行命令') + '};', h.ctx);
  const task = h.ctx.route(); await turn();
  assert.doesNotThrow(() => init.channel.emit("error", new Error("lost after dispatch")));
  const result = await task; assert.equal(result.status, 200); assert.equal(result.body.ok, false); assert.equal(result.body.code, -1);
  assert.match(result.body.stderr, /lost after dispatch/); assert.equal(fallbacks, 0);
  assert.equal(init.channel.writes.filter((data) => data.startsWith("once\n")).length, 1); assert.equal(h.timers.size, 0);
});
test("real event-loop persistent channel error is contained and fails its command", () => {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {EventEmitter} from "node:events";
    import {StringDecoder} from "node:string_decoder";
    import {randomUUID} from "node:crypto";
    let channel;
    class Client extends EventEmitter {
      connect(){setImmediate(()=>this.emit("ready"));}
      shell(pty,cb){channel=new EventEmitter();channel.stderr=new EventEmitter();channel.end=()=>{};channel.close=()=>{};
        channel.write=(data)=>{const marker=data.match(/__AGY_INIT_[a-f0-9]+__/);if(marker)queueMicrotask(()=>channel.emit("data",Buffer.from(marker[0]+":/work\\n")));};cb(null,channel);}
      end(){}
    }
    const ssh2={Client};const createHostVerifier=()=>()=>true;const appendBounded=(a,b)=>a+b;
    ${sessionCode}
    const session=new PersistentSession("test",{name:"A"},null,"test");await session.connect();
    const task=session.run("command",1000);setImmediate(()=>channel.emit("error",new Error("injected channel failure")));
    const result=await task;if(result.ok||!result.stderr.includes("injected channel failure"))process.exit(2);
    session.close();console.log("persistent-error-contained");
  `], { encoding: "utf8", timeout: 5000 });
  assert.equal(child.status, 0, child.stderr); assert.match(child.stdout, /persistent-error-contained/);
});
