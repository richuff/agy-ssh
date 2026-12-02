import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
const servers = () => [{ name: "A", hostname: "alpha", user: "u" }, { name: "B", hostname: "beta", group: "work" }];
function harness() {
  const allNodes = [], nodes = new Map(), frames = new Map(); let rows = [], html = "", listWrites = 0, frameId = 0, pageControlCalls = 0;
  function node() {
    const attrs = new Map(), writes = [], handlers = new Map(), values = { disabled: false, value: "", title: "", textContent: "", hidden: false };
    const n = { writes, handlers, attrs, dataset: new Proxy({}, { set(target, key, value) { writes.push(`data-${key}`); target[key] = value; return true; } }),
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute(name, value) { writes.push(name); attrs.set(name, value); },
      addEventListener(name, fn) { handlers.set(name, fn); } };
    for (const key of Object.keys(values)) Object.defineProperty(n, key, { get: () => values[key], set(value) { writes.push(key); values[key] = value; } });
    allNodes.push(n); return n;
  }
  const $ = (selector) => { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); };
  const srvList = { querySelectorAll: () => rows, get innerHTML() { return html; }, set innerHTML(value) {
    listWrites++; html = value; rows = [...html.matchAll(/data-name="([^"]*)"/g)].map((m) => {
      const row = node(), dot = node(); row.dataset.name = m[1]; row.attrs.set("aria-pressed", "false"); row.dot = dot; row.querySelector = () => dot; return row;
    });
  } };
  const ctx = vm.createContext({ $, srvList, servers: servers(), current: { name: "A" }, serviceAvailable: true, activity: "", filesLoading: false,
    connectionResults: new Map(), sessionCredentials: new Map(), credentials: [], stateLabels: { testing: "测试连接中…", ok: "连接正常", failed: "连接失败" },
    esc: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    search: $("search"), updateFilePageControls() { pageControlCalls++; },
    requestAnimationFrame(fn) { const id = frameId++; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); } });
  for (const name of ["input", "runBtn", "refreshBtn", "editBtn", "testConnBtn", "addBtn", "saveCredentialBtn", "useOnceBtn", "fileUploadBtn", "fileMkdirBtn", "fileSyncCwdBtn", "fileRefreshBtn", "fileUpBtn", "filePathInput"]) ctx[name] = $(name);
  vm.runInContext(section("  const pendingUiFrames", "  /* ---- Sidebar Collapse") + section("  function serverAddress(", "  function isGitHubServer(") +
    section("  let lastServerListHtml", "  /* ---- Remote File Browser") + section("  const searchRender =", '  srvList.addEventListener("click"') +
    source.match(/  input\.addEventListener\("input", [^)]+\);/)[0], ctx);
  return { ctx, $, allNodes, frames, rows: () => rows, html: () => html, listWrites: () => listWrites, pageControlCalls: () => pageControlCalls,
    reset() { allNodes.forEach((n) => { n.writes.length = 0; }); },
    render() { ctx.renderServers(); ctx.renderServerStates(); },
    frame() { for (const fn of [...frames.values()]) fn(); } };
}
test("100 identical server renders write list/count once and preserve row objects", () => {
  const h = harness(); h.render(); const first = h.rows()[0];
  for (let i = 0; i < 100; i++) h.render();
  assert.equal(h.listWrites(), 1); assert.equal(h.rows()[0], first);
  assert.equal(h.$("[data-count]").writes.filter((k) => k === "textContent").length, 1);
});
test("equivalent normalized search results do not replace focused server rows", () => {
  const h = harness(); h.ctx.search.value = "alpha"; h.render(); const first = h.rows()[0];
  h.ctx.search.value = " ALPHA "; h.render(); assert.equal(h.listWrites(), 1); assert.equal(h.rows()[0], first);
});
test("reloading equivalent server snapshots preserves nodes", () => {
  const h = harness(); h.render(); const first = h.rows()[0]; h.ctx.servers = servers(); h.render();
  assert.equal(h.rows()[0], first); assert.equal(h.listWrites(), 1);
});
test("address, group and credential username changes invalidate rendered markup", () => {
  const h = harness(); h.render(); h.ctx.servers[0].hostname = "new-host"; h.render(); assert.equal(h.listWrites(), 2);
  h.ctx.servers[0].group = "new-group"; h.render(); assert.equal(h.listWrites(), 3);
  h.ctx.sessionCredentials.set("A", { username: "other" }); h.render(); assert.equal(h.listWrites(), 4); assert.match(h.html(), /other@new-host/);
  h.ctx.sessionCredentials.clear(); h.ctx.servers[0].credentialId = "cred"; h.ctx.credentials = [{ id: "cred", username: "saved" }];
  h.render(); assert.equal(h.listWrites(), 5); assert.match(h.html(), /saved@new-host/);
});
test("changed ordering and names rebuild the list and continue escaping markup", () => {
  const h = harness(); h.render(); h.ctx.servers.reverse(); h.render(); assert.deepEqual(h.rows().map((n) => n.dataset.name), ["B", "A"]);
  h.ctx.servers.push({ name: '<script>"', hostname: "host" }); h.render();
  assert.match(h.html(), /&lt;script&gt;&quot;/); assert.doesNotMatch(h.html(), /<script>/);
});
test("empty online/offline and no-match states are cached independently", () => {
  const h = harness(); h.ctx.servers = []; h.render(); h.render(); assert.equal(h.listWrites(), 1); assert.match(h.html(), /还没有服务器/);
  h.ctx.serviceAvailable = false; h.render(); assert.equal(h.listWrites(), 2); assert.match(h.html(), /无法加载服务器/);
  h.ctx.servers = servers(); h.ctx.search.value = "missing"; h.render(); h.render(); assert.equal(h.listWrites(), 3); assert.match(h.html(), /没有匹配/);
  h.ctx.search.value = ""; h.render(); assert.equal(h.rows().length, 2);
});
test("100 unchanged state passes produce no attributes or title writes", () => {
  const h = harness(); h.render(); h.reset(); for (let i = 0; i < 100; i++) h.ctx.renderServerStates();
  assert.equal(h.allNodes.reduce((n, node) => n + node.writes.length, 0), 0);
});
test("changing selection only updates the two affected aria-pressed values", () => {
  const h = harness(); h.render(); h.reset(); h.ctx.current = { name: "B" }; h.ctx.renderServerStates();
  assert.deepEqual(h.rows().map((r) => r.getAttribute("aria-pressed")), ["false", "true"]);
  assert.deepEqual(h.rows().map((r) => r.writes), [["aria-pressed"], ["aria-pressed"]]);
  assert.ok(h.rows().every((r) => r.dot.writes.length === 0));
});
test("changed connection results update row and active indicators without rebuilding", () => {
  const h = harness(); h.render(); h.ctx.connectionResults.set("A", { state: "failed" }); h.ctx.renderServerStates();
  assert.equal(h.rows()[0].dot.dataset.state, "failed"); assert.equal(h.rows()[0].dot.getAttribute("aria-label"), "连接失败");
  assert.equal(h.$("[data-active-dot]").title, "连接失败"); assert.equal(h.listWrites(), 1);
  h.ctx.connectionResults.delete("A"); h.ctx.renderServerStates(); assert.equal(h.rows()[0].dot.title, "未测试");
});
test("a rebuilt row receives state and selection even if the previous row had the same state", () => {
  const h = harness(); h.ctx.connectionResults.set("A", { state: "ok" }); h.render();
  h.ctx.servers[0].hostname = "changed"; h.render();
  assert.equal(h.rows()[0].dot.dataset.state, "ok"); assert.equal(h.rows()[0].getAttribute("aria-pressed"), "true");
});
test("100 command input events update only the run button once, not unrelated controls", () => {
  const h = harness(); h.ctx.renderControls(); h.reset(); const pages = h.pageControlCalls();
  for (let i = 0; i < 100; i++) { h.ctx.input.value = `echo ${i}`; h.ctx.input.handlers.get("input")(); }
  assert.deepEqual(h.ctx.runBtn.writes, ["disabled"]); assert.equal(h.ctx.input.writes.filter((k) => k === "disabled").length, 0);
  assert.equal(h.pageControlCalls(), pages); assert.equal(h.$("[data-status]").writes.length, 0); assert.equal(h.ctx.fileUploadBtn.writes.length, 0);
});
test("command whitespace/clear transitions toggle run immediately", () => {
  const h = harness(); h.ctx.input.value = "echo"; h.ctx.renderCommandControls(); assert.equal(h.ctx.runBtn.disabled, false);
  for (const value of ["", "  ", "\t\n"]) { h.ctx.input.value = value; h.ctx.renderCommandControls(); assert.equal(h.ctx.runBtn.disabled, true); }
  h.ctx.input.value = "pwd"; h.ctx.renderCommandControls(); assert.equal(h.ctx.runBtn.disabled, false);
});
test("typing cannot enable commands while offline, unselected, or busy", () => {
  for (const block of [(c) => { c.serviceAvailable = false; }, (c) => { c.current = null; }, (c) => { c.activity = "执行中…"; }]) {
    const h = harness(); h.ctx.input.value = "echo"; block(h.ctx); h.ctx.input.handlers.get("input")();
    assert.equal(h.ctx.input.disabled, true); assert.equal(h.ctx.runBtn.disabled, true);
  }
});
test("full state changes still update unrelated controls and restore command availability", () => {
  const h = harness(); h.ctx.input.value = "pwd"; h.ctx.activity = "执行中…"; h.ctx.renderControls();
  assert.equal(h.ctx.input.disabled, true); assert.equal(h.ctx.editBtn.disabled, true); assert.equal(h.$("[data-status]").textContent, "执行中…");
  h.ctx.activity = ""; h.ctx.renderControls(); assert.equal(h.ctx.runBtn.disabled, false); assert.equal(h.ctx.editBtn.disabled, false);
});
test("100 same-frame search inputs schedule one render using the final query", () => {
  const h = harness();
  for (let i = 0; i < 100; i++) { h.ctx.search.value = i === 99 ? "beta" : "alpha"; h.ctx.search.handlers.get("input")(); }
  assert.equal(h.frames.size, 1); assert.equal(h.listWrites(), 0); h.frame();
  assert.equal(h.listWrites(), 1); assert.deepEqual(h.rows().map((r) => r.dataset.name), ["B"]);
});
test("cleanup cancels queued search rendering", () => {
  const h = harness(); h.ctx.search.handlers.get("input")(); h.ctx.cancelPendingUiFrames(); h.frame(); assert.equal(h.listWrites(), 0);
});
