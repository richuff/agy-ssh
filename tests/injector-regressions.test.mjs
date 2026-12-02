import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import http from "node:http";
const source = readSource(new URL("../sidecars/ssh-panel/main.mjs", import.meta.url));
function section(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
for (const mode of ["unicode", "abort", "stall", "trickle", "oversize", "invalid-json", "http-error"]) {
  test(`injector DevTools HTTP handles ${mode}`, async (t) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(mode === "http-error" ? 503 : 200);
      if (mode === "unicode") {
        const bytes = Buffer.from('{"title":"中文😀"}'), i = bytes.indexOf(Buffer.from("中")) + 1;
        res.write(bytes.subarray(0, i)); setTimeout(() => res.end(bytes.subarray(i)), 5);
      } else if (mode === "abort") { res.write('{"partial":'); setTimeout(() => res.destroy(), 5); }
      else if (mode === "stall") res.write("{");
      else if (mode === "trickle") {
        res.write("{"); const timer = setInterval(() => res.write(" "), 3); res.on("close", () => clearInterval(timer));
      } else if (mode === "oversize") res.end("x".repeat(4 * 1024 * 1024 + 1));
      else if (mode === "invalid-json") res.end("not JSON");
      else res.end('{"error":"unavailable"}');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const ctx = vm.createContext({ http, Buffer, setTimeout, clearTimeout });
    vm.runInContext(section("function fetchJson(", "class Cdp {") + "this.fetch = fetchJson;", ctx);
    let guard;
    const response = Promise.race([ctx.fetch(`http://127.0.0.1:${server.address().port}`, ["stall", "trickle"].includes(mode) ? 80 : 2000),
      new Promise((_resolve, reject) => { guard = setTimeout(() => reject(new Error("did not settle")), 5000); })]);
    try {
      if (mode === "unicode") assert.equal((await response).title, "中文😀");
      else if (mode === "invalid-json") await assert.rejects(response);
      else await assert.rejects(response, /timeout|closed|aborted|响应|4 MiB|503/);
    } finally { clearTimeout(guard); }
  });
}
function cdpHarness() {
  const sockets = [], timers = new Map(); let id = 0;
  class WebSocket extends EventTarget {
    constructor() { super(); this.readyState = 0; sockets.push(this); }
    open() { this.readyState = 1; this.dispatchEvent(new Event("open")); }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
    send(text) { this.sent = text; }
    message(value) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) })); }
  }
  const ctx = vm.createContext({ WebSocket,
    setTimeout(fn, ms) { const timer = ++id; timers.set(timer, { fn, ms }); return timer; },
    clearTimeout(timer) { timers.delete(timer); } });
  vm.runInContext(section("class Cdp {", "let cdp = null;") + "this.Cdp=Cdp;", ctx);
  const cdp = new ctx.Cdp("ws://test");
  const fire = (ms) => { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); } };
  return { cdp, sockets, timers, fire };
}
for (const explicit of [false, true]) {
  test(`CDP ${explicit ? "explicit close" : "socket close"} rejects all pending requests and clears timers`, async () => {
    const h = cdpHarness(), connected = h.cdp.connect(); h.sockets[0].open(); await connected;
    const a = h.cdp.send("one"), b = h.cdp.send("two");
    const done = [assert.rejects(a, /closed/), assert.rejects(b, /closed/)];
    if (explicit) h.cdp.close(); else h.sockets[0].close();
    assert.equal(h.cdp.pending.size, 0); assert.equal(h.timers.size, 0); await Promise.all(done);
  });
}
test("CDP connect timeout closes its socket and cannot resurrect on late open", async () => {
  const h = cdpHarness(), pending = h.cdp.connect(), rejected = assert.rejects(pending, /timeout/);
  h.fire(8000); await rejected; assert.equal(h.sockets[0].readyState, 3);
  h.sockets[0].open(); assert.equal(h.sockets[0].readyState, 3); assert.equal(h.timers.size, 0);
});
test("CDP socket close during handshake rejects immediately", async () => {
  const h = cdpHarness(), pending = h.cdp.connect(), rejected = assert.rejects(pending, /closed/);
  h.sockets[0].close(); assert.equal(h.timers.size, 0); await rejected;
});
test("CDP replies settle once, ignore invalid payloads and ignore old sockets after reconnect", async () => {
  const h = cdpHarness(); let connected = h.cdp.connect(); h.sockets[0].open(); await connected;
  const result = h.cdp.send("one"), id = JSON.parse(h.sockets[0].sent).id;
  h.sockets[0].message(null); h.sockets[0].message({ id, result: { value: 1 } });
  assert.equal((await result).value, 1); assert.equal(h.timers.size, 0);
  h.cdp.close(); connected = h.cdp.connect(); h.sockets[1].open(); await connected;
  const next = h.cdp.send("two"), nextId = JSON.parse(h.sockets[1].sent).id;
  h.sockets[0].message({ id: nextId, result: { value: "old" } });
  h.sockets[1].message({ id: nextId, result: { value: "new" } });
  assert.equal((await next).value, "new"); h.cdp.close();
});
test("failed injection closes the old CDP connection before dropping its reference", async () => {
  let closed = 0;
  const ctx = vm.createContext({ cdp: { async send() { throw new Error("stale session"); }, close() { closed++; } },
    sessionId: "stale", failures: 0, readPort: () => 123, ensureConnection: async () => {},
    loadScriptInfo: () => ({ version: "", script: "1" }), readApiConfig: () => ({ port: 18761, token: "test" }), LOG() {}, setTimeout() {} });
  vm.runInContext(section("async function tick()", "let shuttingDown = false;") + "this.tick=tick;", ctx);
  await ctx.tick(); assert.equal(closed, 1); assert.equal(ctx.cdp, null); assert.equal(ctx.sessionId, null);
});

for (const handshaking of [false, true]) {
  test(`CDP websocket error cleans up ${handshaking ? "handshake" : "active requests"}`, async () => {
    const h = cdpHarness(), connected = h.cdp.connect();
    let rejected;
    if (handshaking) rejected = assert.rejects(connected, /ws error/);
    else { h.sockets[0].open(); await connected; rejected = assert.rejects(h.cdp.send("test"), /ws error/); }
    h.sockets[0].dispatchEvent(new Event("error"));
    await rejected; assert.equal(h.cdp.pending.size, 0); assert.equal(h.timers.size, 0);
    assert.equal(h.sockets[0].readyState, 3);
  });
}
test("CDP request timeout and synchronous send failure remove their pending entries", async () => {
  const h = cdpHarness(), connected = h.cdp.connect(); h.sockets[0].open(); await connected;
  const pending = h.cdp.send("timed"), rejected = assert.rejects(pending, /cdp timeout/);
  h.fire(20000); await rejected; assert.equal(h.cdp.pending.size, 0);
  h.sockets[0].send = () => { throw new Error("send failed"); };
  await assert.rejects(h.cdp.send("broken"), /send failed/);
  assert.equal(h.cdp.pending.size, 0); assert.equal(h.timers.size, 0); h.cdp.close();
});
test("explicit close cancels a pending handshake without waiting for connect timeout", async () => {
  const h = cdpHarness(), connected = h.cdp.connect(), rejected = assert.rejects(connected, /closed/);
  h.cdp.close(); await rejected; assert.equal(h.timers.size, 0); assert.equal(h.sockets[0].readyState, 3);
});
