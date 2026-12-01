import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import http from "node:http";
const server = fs.readFileSync(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../sidecars/ssh-panel/panel.js", import.meta.url), "utf8");
function section(src, from, to) { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a); return src.slice(a, b); }
const helper = section(server, "function recentHistoryCommands(", "function pushHistory(");
const plain = (value) => JSON.parse(JSON.stringify(value));
function backend(records = []) {
  let reads = 0, failure = null;
  const ctx = vm.createContext({ URL, Buffer, readHistory() { reads++; if (failure) throw failure; return records; } });
  vm.runInContext(helper + section(server, "function json(", "function readBody(") +
    'this.select=recentHistoryCommands;this.route=function(req,res){const u=new URL(req.url,"http://localhost"),p=u.pathname;try{' +
    section(server, '    if (p === "/api/history")', "    /* ---- 持久化会话管理") +
    '}catch(err){return json(res,{ok:false,error:err.message},500)}};', ctx);
  return { ctx, fail(error) { failure = error; }, reads: () => reads };
}
async function withHTTP(t, records, fn) {
  const h = backend(records), listener = http.createServer((req, res) => h.ctx.route(req, res));
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => listener.close(resolve)));
  return fn(`http://127.0.0.1:${listener.address().port}`, h);
}
function frontend() {
  const pending = [], counts = { html: 0, hidden: 0, open: 0 }, values = { hidden: true, open: false }; let markup = "";
  const history = {};
  for (const key of Object.keys(values)) Object.defineProperty(history, key, { get: () => values[key], set(value) { counts[key]++; values[key] = value; } });
  const list = { get innerHTML() { return markup; }, set innerHTML(value) { counts.html++; markup = value; } };
  const ctx = vm.createContext({ history, $: () => list,
    esc: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    request: (url) => new Promise((resolve, reject) => pending.push({ url, resolve, reject })) });
  vm.runInContext(section(panel, "  let historyRequestGeneration", "  function connectionBody("), ctx);
  return { ctx, counts, list, history, pending,
    async load(response) { const promise = ctx.loadHistory(); pending.at(-1).resolve(response); await promise; } };
}
test("selector stops after the first 20 distinct commands", () => {
  let visits = 0;
  const records = Array.from({ length: 100 }, (_, i) => ({ get command() { visits++; return `cmd-${i}`; } }));
  assert.deepEqual(plain(backend().ctx.select(records)), Array.from({ length: 20 }, (_, i) => `cmd-${i}`)); assert.equal(visits, 20);
});
test("selector preserves first occurrence order and literal commands while skipping falsy duplicates", () => {
  const values = [undefined, "", null, false, 0, " pwd ", "pwd", " pwd ", "\t", "echo <&>"];
  assert.deepEqual(plain(backend().ctx.select(values.map((command) => ({ command })))), [" pwd ", "pwd", "\t", "echo <&>"]);
});
test("selector never reads output metadata or mutates stored history", () => {
  const records = Object.freeze(Array.from({ length: 100 }, (_, i) => Object.freeze({ command: `cmd-${i}`, get out() { throw new Error("must not serialize output"); } })));
  assert.equal(backend().ctx.select(records).length, 20); assert.equal(records.length, 100);
});
test("selector returns empty/small histories without padding or reordering", () => {
  const h = backend(); assert.deepEqual(plain(h.ctx.select([])), []);
  assert.deepEqual(plain(h.ctx.select([{ command: "newest" }, { command: "oldest" }])), ["newest", "oldest"]);
});
test("real HTTP preserves full default history and offers a compact command-only view", async (t) => {
  const records = Array.from({ length: 100 }, (_, i) => ({ command: `cmd-${i}`, out: "x".repeat(500), server: "A", at: i }));
  await withHTTP(t, records, async (url, h) => {
    const fullResponse = await fetch(url + "/api/history"), fullText = await fullResponse.text();
    const compactResponse = await fetch(url + "/api/history?view=commands"), compactText = await compactResponse.text();
    assert.equal(fullResponse.status, 200); assert.equal(compactResponse.status, 200);
    assert.deepEqual(JSON.parse(fullText), { ok: true, history: records });
    assert.deepEqual(JSON.parse(compactText), { ok: true, commands: records.slice(0, 20).map((e) => e.command) });
    assert.ok(Buffer.byteLength(compactText) < Buffer.byteLength(fullText) / 20);
    assert.equal(compactResponse.headers.get("cache-control"), "no-store"); assert.equal(h.reads(), 2);
  });
});
test("unrecognized history views keep the original full response", async (t) => {
  const records = [{ command: "pwd", out: "full", server: "A" }];
  await withHTTP(t, records, async (url) => assert.deepEqual(await (await fetch(url + "/api/history?view=other")).json(), { ok: true, history: records }));
});
test("both history views preserve read errors instead of silently returning empty commands", async (t) => {
  await withHTTP(t, [], async (url, h) => {
    h.fail(new Error("damaged history"));
    for (const path of ["/api/history", "/api/history?view=commands"]) {
      const response = await fetch(url + path); assert.equal(response.status, 500); assert.equal((await response.json()).error, "damaged history");
    }
  });
});
test("100 unchanged history loads still fetch fresh data but render buttons only once", async () => {
  const h = frontend();
  for (let i = 0; i < 100; i++) await h.load({ commands: ["pwd", "ls"] });
  assert.equal(h.pending.length, 100); assert.ok(h.pending.every((p) => p.url === "/api/history?view=commands"));
  assert.equal(h.counts.html, 1); assert.equal(h.counts.hidden, 1);
});
test("changed command lists re-render and continue escaping button content/attributes", async () => {
  const h = frontend(); await h.load({ commands: ["pwd"] }); await h.load({ commands: ['echo "<&>'] });
  assert.equal(h.counts.html, 2); assert.match(h.list.innerHTML, /echo &quot;&lt;&amp;&gt;/); assert.doesNotMatch(h.list.innerHTML, /<script/);
});
test("legacy full-record responses produce the same recent unique command buttons", async () => {
  const a = frontend(), b = frontend(), records = [{ command: "pwd" }, { command: "ls" }, { command: "pwd" }, {}];
  await a.load({ history: records }); await b.load({ commands: ["pwd", "ls"] }); assert.equal(a.list.innerHTML, b.list.innerHTML);
});
test("empty history hides and closes the menu without repeated DOM writes", async () => {
  const h = frontend(); await h.load({ commands: ["pwd"] }); h.history.open = true; await h.load({ commands: [] });
  assert.equal(h.history.hidden, true); assert.equal(h.history.open, false); assert.equal(h.list.innerHTML, "");
  const counts = { ...h.counts }; await h.load({ commands: [] }); assert.deepEqual(h.counts, counts);
});
test("request failure preserves the committed buttons and menu state", async () => {
  const h = frontend(); await h.load({ commands: ["pwd"] }); h.history.open = true; const counts = { ...h.counts }, markup = h.list.innerHTML;
  const pending = h.ctx.loadHistory(); h.pending.at(-1).reject(new Error("offline")); await pending;
  assert.equal(h.list.innerHTML, markup); assert.equal(h.history.open, true); assert.deepEqual(h.counts, counts);
});
test("late older responses cannot replace a newer command list", async () => {
  const h = frontend(), old = h.ctx.loadHistory(), latest = h.ctx.loadHistory();
  h.pending[1].resolve({ commands: ["new"] }); await latest; h.pending[0].resolve({ commands: ["old"] }); await old;
  assert.match(h.list.innerHTML, /data-cmd="new"/); assert.equal(h.counts.html, 1);
});
test("if the latest load fails, an older in-flight response cannot overwrite committed history", async () => {
  const h = frontend(); await h.load({ commands: ["committed"] }); const old = h.ctx.loadHistory(), latest = h.ctx.loadHistory();
  h.pending[2].reject(new Error("offline")); await latest; h.pending[1].resolve({ commands: ["stale"] }); await old;
  assert.match(h.list.innerHTML, /committed/); assert.equal(h.counts.html, 1);
});
test("compact responses cannot exceed the menu's existing 20-command limit", async () => {
  const h = frontend(); await h.load({ commands: Array.from({ length: 100 }, (_, i) => `cmd-${i}`) });
  assert.equal((h.list.innerHTML.match(/<button/g) || []).length, 20); assert.doesNotMatch(h.list.innerHTML, /data-cmd="cmd-20"/);
});
test("late empty responses cannot close a menu populated by a newer response", async () => {
  const h = frontend(), old = h.ctx.loadHistory(), latest = h.ctx.loadHistory();
  h.pending[1].resolve({ commands: ["new"] }); await latest; h.history.open = true;
  h.pending[0].resolve({ commands: [] }); await old;
  assert.equal(h.history.hidden, false); assert.equal(h.history.open, true); assert.match(h.list.innerHTML, /data-cmd="new"/);
});
