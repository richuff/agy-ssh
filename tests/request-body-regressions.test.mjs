import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import http from "node:http";
import { EventEmitter } from "node:events";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const code = source.slice(source.indexOf("function readBody("), source.indexOf("function normalizeCredBody("));
function parser() {
  const ctx = vm.createContext({ Buffer, setTimeout, clearTimeout });
  vm.runInContext(code + "this.parse = readBody;", ctx);
  return ctx.parse;
}
function request() { const req = new EventEmitter(); req.headers = {}; req.resume = () => {}; return req; }
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_r, reject) => { timer = setTimeout(() => reject(new Error("parser did not settle")), 100); })]); }
  finally { clearTimeout(timer); }
}
for (const value of ["null", "[]", '"string"', "42", "true"]) {
  test(`JSON body ${value} is rejected as a non-object with HTTP 400`, async () => {
    const req = request(), p = parser()(req);
    req.emit("data", Buffer.from(value)); req.emit("end");
    await assert.rejects(p, { statusCode: 400 });
  });
}
test("default body budget rejects more than 1 MiB with 413", async () => {
  const req = request(), p = parser()(req);
  req.emit("data", Buffer.alloc(1024 * 1024 + 1)); req.emit("end");
  await assert.rejects(p, { statusCode: 413 });
});
test("explicit upload budget still accepts a JSON payload larger than 1 MiB", async () => {
  const req = request(), p = parser()(req, 80 * 1024 * 1024);
  req.emit("data", Buffer.from(JSON.stringify({ data: "x".repeat(1024 * 1024) }))); req.emit("end");
  assert.equal((await p).data.length, 1024 * 1024);
});
for (const event of ["aborted", "close"]) {
  test(`incomplete request ${event} rejects instead of hanging`, async () => {
    const req = request(), p = parser()(req);
    req.emit("data", Buffer.from('{"partial":')); req.emit(event);
    await assert.rejects(bounded(p), { statusCode: 400 });
  });
}
test("body receive deadline rejects stalled input with HTTP 408", async () => {
  const req = request(), p = parser()(req, 1024, 15);
  await assert.rejects(bounded(p), { statusCode: 408 });
});
test("valid UTF-8 object and empty body are accepted; later close/error events are harmless", async () => {
  for (const raw of [Buffer.from('{"text":"中文😀"}'), Buffer.alloc(0)]) {
    const req = request(), p = parser()(req);
    for (const byte of raw) req.emit("data", Buffer.from([byte]));
    req.emit("end"); req.emit("close"); req.emit("error", new Error("late"));
    const result = await p;
    assert.equal(result.text, raw.length ? "中文😀" : undefined);
  }
});
test("oversized real HTTP request receives JSON 413 and backend remains responsive", async (t) => {
  const parse = parser();
  const backend = http.createServer(async (req, res) => {
    try { const body = await parse(req, 32); res.end(JSON.stringify({ ok: true, body })); }
    catch (err) { res.writeHead(err.statusCode || 500, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: false })); }
  });
  await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
  t.after(() => { backend.closeAllConnections(); backend.close(); });
  const send = (data) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: backend.address().port, method: "POST" }, (res) => {
      let text = ""; res.setEncoding("utf8"); res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
    }); req.on("error", reject); req.end(data);
  });
  assert.equal((await send(JSON.stringify({ data: "x".repeat(64) }))).status, 413);
  assert.equal((await send("{}")).body.ok, true);
});

test("an exact-limit object is accepted and malformed JSON returns 400", async () => {
  const parse = parser();
  for (const raw of ['{"x":1}', '{"x":']) {
    const req = request(), p = parse(req, Buffer.byteLength(raw));
    req.emit("data", Buffer.from(raw)); req.emit("end");
    if (raw.endsWith("}")) assert.equal((await p).x, 1);
    else await assert.rejects(p, { statusCode: 400 });
  }
});
test("continuous trickling cannot extend the body receive deadline", async () => {
  const req = request(), p = parser()(req, 1024, 30);
  const timer = setInterval(() => req.emit("data", Buffer.from(" ")), 3);
  try { await assert.rejects(bounded(p), { statusCode: 408 }); }
  finally { clearInterval(timer); }
});
test("successful parsing clears the receive deadline timer", async () => {
  let active = 0;
  const ctx = vm.createContext({ Buffer,
    setTimeout(fn, ms) { active++; return setTimeout(fn, ms); },
    clearTimeout(timer) { active--; clearTimeout(timer); } });
  vm.runInContext(code + "this.parse = readBody;", ctx);
  const req = request(), p = ctx.parse(req);
  req.emit("end"); await p;
  assert.equal(active, 0);
});
