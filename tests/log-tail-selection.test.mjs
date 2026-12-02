import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import http from "node:http";
import { randomUUID } from "node:crypto";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
function harness() {
  const ctx = vm.createContext({ randomUUID, URL, process: { env: { AGY_SSH_MAX_LOGS: "500" } },
    ensureServers: () => [{ name: "A", user: "alice", hostname: "host" }], connectionCredential: () => ({ credential: null }),
    sessionManager: { serverDefaults: new Map(), sessions: new Map() }, json: (_, body, status = 200) => ({ body, status }) });
  vm.runInContext(section("const serverTerminalLogs =", "/* ---------------- HTTP") +
    'this.push=pushTerminalLog; this.page=getTerminalLogPage; this.lists=serverTerminalLogs; this.epochs=terminalLogEpochs; this.sequence=()=>terminalLogSequence;' +
    'this.route=async function(url,method="GET"){ const u=new URL(url,"http://local"),p=u.pathname,res={};try {' +
    section('    if (p === "/api/terminal/logs" && method === "GET")', "    /* ---- 测试") +
    '}catch(e){return json(res,{ok:false,error:e.message},e.statusCode||500);}};', ctx);
  return { ctx, push(id, server = "A", extra = {}) { return ctx.push(server, { id, command: id, ...extra }); },
    ids(page) { return Array.from(page.logs, (entry) => entry.id); },
    instrument(server = "A") {
      let reads = 0;
      for (const entry of ctx.lists.get(server) || []) {
        const sequence = entry.sequence;
        Object.defineProperty(entry, "sequence", { configurable: true, enumerable: true, get() { reads++; return sequence; } });
      }
      return { count: () => reads, reset() { reads = 0; } };
    } };
}
function seed(h, count = 500) { for (let i = 1; i <= count; i++) h.push(`entry-${i}`); }
const plain = (value) => JSON.parse(JSON.stringify(value));
test("100 idle polls inspect one boundary each, not all 500 retained sequences", () => {
  const h = harness(); seed(h); const cursor = h.ctx.page("A").cursor, reads = h.instrument();
  for (let i = 0; i < 100; i++) { const page = h.ctx.page("A", cursor); assert.equal(page.logs.length, 0); assert.equal(page.cursor, cursor); assert.equal(page.reset, false); }
  assert.equal(reads.count(), 100);
});
test("one unread entry inspects only that entry and the read boundary", () => {
  const h = harness(); seed(h, 499); const cursor = h.ctx.page("A").cursor; h.push("new"); const reads = h.instrument();
  assert.deepEqual(h.ids(h.ctx.page("A", cursor)), ["new"]); assert.equal(reads.count(), 2);
});
test("a short unread tail stays chronological and stops at its boundary", () => {
  const h = harness(); seed(h, 490); const cursor = h.ctx.page("A").cursor;
  for (let i = 0; i < 10; i++) h.push(`new-${i}`);
  const reads = h.instrument(); assert.deepEqual(h.ids(h.ctx.page("A", cursor)), Array.from({ length: 10 }, (_, i) => `new-${i}`)); assert.equal(reads.count(), 11);
});
test("a cursor behind retained history still receives all retained entries", () => {
  const h = harness(); h.push("old"); const cursor = h.ctx.page("A").cursor; seed(h, 510); const reads = h.instrument();
  const page = h.ctx.page("A", cursor); assert.equal(page.logs.length, 500); assert.equal(page.logs[0].id, "entry-11"); assert.equal(page.logs.at(-1).id, "entry-510"); assert.equal(reads.count(), 500); assert.equal(page.reset, false);
});
test("an epoch reset copies the full retained list without inspecting sequence fields", () => {
  const h = harness(); seed(h); const reads = h.instrument(); const page = h.ctx.page("A", "old-process:1");
  assert.equal(page.reset, true); assert.equal(page.logs.length, 500); assert.equal(reads.count(), 0);
  assert.notEqual(page.logs, h.ctx.lists.get("A"));
});
test("a future cursor resets even in the current epoch", () => {
  const h = harness(); seed(h, 3); const epoch = h.ctx.epochs.get("A") || h.ctx.page("A").cursor.split(":")[0];
  const page = h.ctx.page("A", `${epoch}:4`); assert.equal(page.reset, true); assert.equal(page.logs.length, 3);
});
test("global sequences interleaved across servers do not create gaps in delivery", () => {
  const h = harness(); h.push("a1"); let cursor = h.ctx.page("A").cursor;
  for (let i = 0; i < 20; i++) h.push(`b${i}`, "B");
  const idle = h.ctx.page("A", cursor); assert.equal(idle.logs.length, 0); assert.notEqual(idle.cursor, cursor); cursor = idle.cursor;
  h.push("a2"); h.push("b-later", "B"); const page = h.ctx.page("A", cursor);
  assert.deepEqual(h.ids(page), ["a2"]); assert.equal(h.ctx.page("A", page.cursor).logs.length, 0);
});
test("empty streams and streams cleared by another client preserve reset behavior", async () => {
  const h = harness(); const empty = h.ctx.page("A"); assert.equal(empty.logs.length, 0);
  assert.equal(h.ctx.page("A", empty.cursor).logs.length, 0); h.push("gone"); const before = h.ctx.page("A");
  await h.ctx.route("/api/terminal/logs?server=A", "DELETE"); const reset = h.ctx.page("A", before.cursor);
  assert.equal(reset.reset, true); assert.equal(reset.logs.length, 0); h.push("new"); assert.deepEqual(h.ids(h.ctx.page("A", reset.cursor)), ["new"]);
});
test("returned array edits cannot mutate stored history", () => {
  const h = harness(); seed(h, 4); const first = h.ctx.page("A"), epoch = first.cursor.split(":")[0];
  const tail = h.ctx.page("A", `${epoch}:2`); tail.logs.pop(); tail.logs.push({ id: "injected" });
  assert.deepEqual(h.ids(h.ctx.page("A")), ["entry-1", "entry-2", "entry-3", "entry-4"]);
});
test("no cursor and legacy since keep the full/strict-timestamp behavior", () => {
  const h = harness(); h.push("first", "A", { timestamp: 1000 }); h.push("same", "A", { timestamp: 1000 }); h.push("later", "A", { timestamp: 2000 });
  assert.deepEqual(h.ids(h.ctx.page("A")), ["first", "same", "later"]);
  assert.deepEqual(h.ids(h.ctx.page("A", null, 1000)), ["later"]);
  const epoch = h.ctx.page("A").cursor.split(":")[0]; assert.deepEqual(h.ids(h.ctx.page("A", `${epoch}:1`, 999999)), ["same", "later"]);
});
test("deterministic mixed operations match the former filter selector exactly", async () => {
  const h = harness(), cursors = [null, "old-epoch:0"]; let random = 1729;
  function next(n) { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random % n; }
  for (let i = 0; i < 2200; i++) {
    const server = next(2) ? "A" : "B";
    if (i === 900 || i === 1600) await h.ctx.route(`/api/terminal/logs?server=${server}`, "DELETE");
    h.push(`id-${i}`, server, { timestamp: next(20) });
    if (i % 3) continue;
    const full = h.ctx.page(server); cursors.push(full.cursor);
    const cursor = cursors[next(cursors.length)]; const since = next(20);
    const page = h.ctx.page(server, cursor, since), list = h.ctx.lists.get(server) || [];
    let expected, reset = false;
    if (cursor === null) expected = list.filter((entry) => !since || entry.timestamp > since).slice(-500);
    else { const split = cursor.lastIndexOf(":"), after = Number(cursor.slice(split + 1)); reset = cursor.slice(0, split) !== h.ctx.epochs.get(server) || after > h.ctx.sequence(); expected = list.filter((entry) => reset || entry.sequence > after); }
    assert.deepEqual(plain(page.logs), plain(expected)); assert.equal(page.reset, reset); assert.equal(page.cursor, `${h.ctx.epochs.get(server)}:${h.ctx.sequence()}`);
  }
});
test("real HTTP keeps response metadata, ordered incremental payload and invalid-cursor status", async (t) => {
  const h = harness(); const server = http.createServer(async (req, res) => { const result = await h.ctx.route(req.url, req.method); res.writeHead(result.status, { "Content-Type": "application/json" }); res.end(JSON.stringify(result.body)); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/terminal/logs?server=A`;
  seed(h, 500); const first = await (await fetch(base)).json(); h.push("fresh");
  const next = await (await fetch(base + "&cursor=" + encodeURIComponent(first.cursor))).json();
  assert.deepEqual(next.logs.map((entry) => entry.id), ["fresh"]); assert.equal(next.user, "alice"); assert.equal(next.host, "host"); assert.equal(next.cwd, "~"); assert.equal(next.state, "idle"); assert.equal(next.reset, false);
  const idle = await (await fetch(base + "&cursor=" + encodeURIComponent(next.cursor))).json(); assert.deepEqual(idle.logs, []); assert.equal(idle.cursor, next.cursor);
  assert.equal((await fetch(base + "&cursor=invalid")).status, 400);
});
