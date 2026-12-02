import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
function harness() {
  const nodes = new Map(); let html = "", writes = 0, reads = 0;
  const ctx = vm.createContext({ servers: [], credentials: [], sessionCredentials: new Map(), serviceAvailable: true, search: { value: "" },
    $: (selector) => { if (!nodes.has(selector)) nodes.set(selector, { hidden: false, textContent: "" }); return nodes.get(selector); },
    srvList: { set innerHTML(value) { html = value; writes++; } },
    esc: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])) });
  vm.runInContext(section("  function serverAddress(", "  function isGitHubServer(") + section("  let lastServerListHtml", "  function renderServerStates("), ctx);
  return { ctx, html: () => html, writes: () => writes, reads: () => reads, resetReads() { reads = 0; },
    render() { ctx.renderServers(); },
    seed(count = 200) {
      ctx.credentials = Array.from({ length: count }, (_, i) => ({ get id() { reads++; return `cred-${i}`; }, username: `user-${i}` }));
      ctx.servers = Array.from({ length: count }, (_, i) => ({ name: `node-${i}`, hostname: `host-${i}`, credentialId: `cred-${i}`, user: "fallback" }));
    } };
}
test("a 200-server render reads credential IDs once each rather than once per candidate match", () => {
  const h = harness(); h.seed(); h.render(); assert.equal(h.reads(), 200); assert.match(h.html(), /user-199@host-199:22/);
});
test("search filtering and matching-row rendering share one lazy index", () => {
  const h = harness(); h.seed(); h.ctx.search.value = "user-"; h.render(); assert.equal(h.reads(), 200);
  assert.equal((h.html().match(/class="as-server"/g) || []).length, 200);
});
test("100 equivalent renders rebuild only ephemeral indexes and preserve unchanged HTML", () => {
  const h = harness(); h.seed(); h.render(); h.resetReads();
  for (let i = 0; i < 100; i++) h.render(); assert.equal(h.reads(), 20000); assert.equal(h.writes(), 1);
});
test("empty server lists never inspect credentials", () => {
  const h = harness(); h.seed(); h.ctx.servers = []; h.render(); assert.equal(h.reads(), 0);
});
test("session username overrides skip the index when all servers have overrides", () => {
  const h = harness(); h.seed(); for (const s of h.ctx.servers) h.ctx.sessionCredentials.set(s.name, { username: "session" });
  h.render(); assert.equal(h.reads(), 0); assert.match(h.html(), /session@host-199/);
});
test("mixed session overrides and saved credentials keep their priorities", () => {
  const h = harness(); h.seed(3); h.ctx.sessionCredentials.set("node-0", { username: "session" }); h.ctx.sessionCredentials.set("node-1", { username: "" });
  h.render(); assert.match(h.html(), /session@host-0/); assert.match(h.html(), /user-1@host-1/); assert.match(h.html(), /user-2@host-2/); assert.equal(h.reads(), 3);
});
test("duplicate credential IDs keep the first match, including an empty first username", () => {
  const h = harness(); h.seed(1); h.ctx.credentials = [{ id: "cred-0", username: "first" }, { id: "cred-0", username: "last" }];
  h.render(); assert.match(h.html(), /first@host-0/); assert.doesNotMatch(h.html(), /last@/);
  h.ctx.credentials[0].username = ""; h.render(); assert.match(h.html(), /fallback@host-0/); assert.doesNotMatch(h.html(), /last@/);
});
test("missing credentials and empty usernames fall back to the configured server user", () => {
  const h = harness(); h.seed(2); h.ctx.credentials = [{ id: "cred-0", username: "" }]; h.render();
  assert.match(h.html(), /fallback@host-0/); assert.match(h.html(), /fallback@host-1/);
});
test("fresh snapshots and in-place username/ID edits are reflected on the next render", () => {
  const h = harness(); h.seed(1); h.ctx.credentials = [{ id: "cred-0", username: "before" }]; h.render();
  h.ctx.credentials[0].username = "edited"; h.render(); assert.match(h.html(), /edited@host-0/);
  h.ctx.credentials[0].id = "other"; h.render(); assert.match(h.html(), /fallback@host-0/);
  h.ctx.credentials = [{ id: "cred-0", username: "reloaded" }]; h.render(); assert.match(h.html(), /reloaded@host-0/);
});
test("session removal and saved credential deletion cannot leave an indexed stale username", () => {
  const h = harness(); h.seed(1); h.ctx.sessionCredentials.set("node-0", { username: "session" }); h.render();
  h.ctx.sessionCredentials.clear(); h.render(); assert.match(h.html(), /user-0@host-0/);
  h.ctx.credentials = []; h.render(); assert.match(h.html(), /fallback@host-0/);
});
test("username searches update after credential edits, and markup remains escaped", () => {
  const h = harness(); h.seed(1); h.ctx.credentials = [{ id: "cred-0", username: '<img src=x onerror="bad">' }];
  h.ctx.search.value = "ONERROR"; h.render(); assert.match(h.html(), /&lt;img/); assert.doesNotMatch(h.html(), /<img/);
  h.ctx.credentials[0].username = "safe"; h.render(); assert.match(h.html(), /没有匹配/);
  h.ctx.search.value = "safe@"; h.render(); assert.match(h.html(), /safe@host-0/);
});
test("IPv6, ports and standalone address formatting preserve the existing output", () => {
  const h = harness(); h.seed(1); h.ctx.servers[0].hostname = "2001:db8::1"; h.ctx.servers[0].port = 2222; h.render();
  assert.match(h.html(), /user-0@\[2001:db8::1\]:2222/); assert.equal(h.ctx.serverAddress(h.ctx.servers[0]), "user-0@[2001:db8::1]:2222");
  h.ctx.credentials[0].username = "updated"; assert.equal(h.ctx.serverAddress(h.ctx.servers[0]), "updated@[2001:db8::1]:2222");
});
test("index matching preserves strict ID equality, prototype-like keys and missing IDs", () => {
  const h = harness(); const ids = ["__proto__", "constructor", 1, "1", null, undefined, NaN, -0];
  h.ctx.credentials = ids.map((id, i) => ({ id, username: `u${i}` }));
  h.ctx.servers = ids.map((credentialId, i) => ({ name: `node-${i}`, hostname: `host-${i}`, credentialId, user: "fallback" })); h.render();
  for (let i = 0; i < ids.length; i++) assert.ok(h.html().includes(`${i === 6 ? "fallback" : `u${i}`}@host-${i}:22`));
});
test("indexed and standalone addresses agree over varied deterministic snapshots", () => {
  const h = harness(); let state = 42;
  function next(n) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % n; }
  for (let round = 0; round < 50; round++) {
    h.ctx.credentials = Array.from({ length: 50 }, (_, i) => ({ id: `id-${next(30)}`, username: i % 7 ? `u${round}-${i}` : "" }));
    h.ctx.servers = Array.from({ length: 60 }, (_, i) => ({ name: `node-${i}`, hostname: `host-${i}`, credentialId: `id-${next(40)}`, user: "fallback", port: i % 3 ? 22 : 2222 }));
    h.ctx.sessionCredentials.clear(); for (const s of h.ctx.servers) if (next(4) === 0) h.ctx.sessionCredentials.set(s.name, { username: "session" });
    h.render(); for (const s of h.ctx.servers) assert.ok(h.html().includes(h.ctx.esc(h.ctx.serverAddress(s))));
  }
});
