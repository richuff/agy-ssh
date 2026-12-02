import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const panel = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(from, to) {
  const a = panel.indexOf(from), b = panel.indexOf(to, a); assert.ok(a >= 0 && b > a); return panel.slice(a, b);
}
function element() {
  const handlers = new Map();
  return { handlers, dataset: {}, setAttribute() {}, removeAttribute() {}, setPointerCapture() {},
    addEventListener(name, fn) { handlers.set(name, fn); }, removeEventListener(name) { handlers.delete(name); } };
}
function resizeHarness(mode = "sidebar") {
  const frames = new Map(), writes = [], saved = new Map(); let frameId = 0;
  const sidebarResizer = element(), filesResizer = element();
  const ctx = vm.createContext({ sidebarResizer, filesResizer, sidebarCollapsed: false, sidebarWidth: 195,
    filesOpen: true, filesDock: mode === "bottom" ? "bottom" : "side", filesWidth: 360, filesHeight: 250,
    panel: { dataset: {} }, root: { style: { setProperty: (...args) => writes.push(args) } },
    localStorage: { setItem: (...args) => saved.set(...args) },
    requestAnimationFrame(fn) { const id = frameId++; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); } });
  vm.runInContext(section("  const pendingUiFrames", "  /* ---- Sidebar Collapse") +
    (mode === "sidebar"
      ? section('  sidebarResizer.addEventListener("pointerdown"', "  /* ---- File Explorer Toggle")
      : section('  filesResizer.addEventListener("pointerdown"', "  function serverAddress(")) +
    "this.cancelFrames=cancelPendingUiFrames;", ctx);
  const resizer = mode === "sidebar" ? sidebarResizer : filesResizer;
  resizer.handlers.get("pointerdown")({ clientX: 0, clientY: 0, pointerId: 1, preventDefault() {} });
  return { ctx, frames, writes, saved, resizer, frame() { for (const fn of [...frames.values()]) fn(); } };
}
for (const mode of ["sidebar", "side", "bottom"]) {
  test(`${mode} resize coalesces 100 moves into one style write per frame`, () => {
    const h = resizeHarness(mode);
    for (let i = 1; i <= 100; i++) h.resizer.handlers.get("pointermove")({ clientX: i / 10, clientY: i / 10 });
    assert.equal(h.writes.length, 0); assert.equal(h.frames.size, 1);
    h.frame(); assert.equal(h.writes.length, 1); assert.equal(h.frames.size, 0);
    assert.equal(h.writes[0][1], mode === "sidebar" ? "205px" : mode === "side" ? "350px" : "240px");
    h.resizer.handlers.get("pointerup")();
  });
}
test("pointerup flushes the last move before persisting, even before the next animation frame", () => {
  const h = resizeHarness(); h.resizer.handlers.get("pointermove")({ clientX: 10 });
  h.resizer.handlers.get("pointerup")();
  assert.equal(h.saved.get("as_sidebar_width"), "205"); assert.equal(h.writes.length, 1); assert.equal(h.frames.size, 0);
  assert.equal(h.resizer.handlers.has("pointermove"), false);
});
test("clamped repeated resize positions avoid redundant style writes", () => {
  const h = resizeHarness(); h.resizer.handlers.get("pointermove")({ clientX: 10000 }); h.frame();
  h.resizer.handlers.get("pointermove")({ clientX: 20000 }); h.frame();
  assert.equal(h.writes.length, 1); assert.equal(h.ctx.sidebarWidth, 340); h.resizer.handlers.get("pointercancel")();
});
test("reinjection cleanup cancels all queued UI frames", () => {
  const h = resizeHarness(); h.resizer.handlers.get("pointermove")({ clientX: 10 });
  h.ctx.cancelFrames(); h.frame(); assert.equal(h.frames.size, 0); assert.equal(h.writes.length, 0);
});
function trackedNode() {
  const counts = {}, values = { innerHTML: "", textContent: "", hidden: false, title: "" }, node = {};
  for (const key of Object.keys(values)) Object.defineProperty(node, key, {
    get: () => values[key], set: (value) => { counts[key] = (counts[key] || 0) + 1; values[key] = value; },
  });
  return { node, counts };
}
test("100 unchanged prompt updates render markup once without repeated label writes", () => {
  const prompt = trackedNode(), badge = trackedNode(), title = trackedNode();
  const nodes = { "[data-prompt]": prompt.node, "[data-cwd-badge]": badge.node, "[data-console-title]": title.node };
  const ctx = vm.createContext({ currentServerUser: "user", currentServerHost: "host", currentServerCwd: "~",
    current: { name: "A" }, panel: { open: true }, filesOpen: false, esc: String, $: (selector) => nodes[selector] });
  vm.runInContext(section("  let lastPromptRender", "  let logRequestGeneration") + "this.update=updateInputPrompt;", ctx);
  for (let i = 0; i < 100; i++) ctx.update("user", "host", "/work");
  assert.equal(prompt.counts.innerHTML, 1); assert.equal(badge.counts.textContent, 1); assert.equal(title.counts.textContent, 1);
  ctx.update("root", "host", "/work"); assert.equal(prompt.counts.innerHTML, 2); assert.match(prompt.node.innerHTML, /#/);
  nodes["[data-prompt]"] = trackedNode().node; ctx.update("root", "host", "/work");
  assert.match(nodes["[data-prompt]"].innerHTML, /root/);
});
function logsHarness() {
  const children = [], calls = [], counts = { commits: 0, metrics: 0, scrollWrites: 0, renders: 0 };
  let response = { ok: true, logs: [], cursor: "stream:0" }, scrollTop = 0;
  const out = { replaceChildren() { children.length = 0; }, appendChild(node) { counts.commits++; children.push(node); },
    append(...nodes) { counts.commits++; children.push(...nodes); }, get childElementCount() { return children.length; }, querySelector() { return null; },
    get scrollHeight() { counts.metrics++; return 1000; }, get clientHeight() { counts.metrics++; return 100; },
    get scrollTop() { counts.metrics++; return scrollTop; }, set scrollTop(value) { counts.scrollWrites++; scrollTop = value; } };
  const ctx = vm.createContext({ current: { name: "A" }, panel: { open: true }, document: { hidden: false }, lastSyncServer: "A", lastSyncCursor: null,
    renderedLogIds: new Set(), maxTerminalLogs: 100, out, updateInputPrompt() {}, renderLogEntry(entry) { counts.renders++; return entry; },
    renderWelcomeBanner: () => ({ id: "welcome" }), trimTerminalLogs() {}, api: async (url) => { calls.push(url); return response; } });
  vm.runInContext(section("  let logRequestGeneration", "  function trimTerminalLogs") + "this.sync=syncTerminalLogs;", ctx);
  return { ctx, calls, counts, children, setResponse(value) { response = value; }, setScroll(value) { scrollTop = value; } };
}
test("100 log entries use one DOM batch and do not force-scroll a reader above the bottom", async () => {
  const h = logsHarness(); h.setResponse({ ok: true, logs: Array.from({ length: 100 }, (_, id) => ({ id: String(id) })), cursor: "stream:100" });
  await h.ctx.sync(); assert.equal(h.counts.commits, 1); assert.equal(h.counts.renders, 100); assert.equal(h.children.length, 100);
  assert.equal(h.counts.scrollWrites, 0);
  const metrics = h.counts.metrics; await h.ctx.sync();
  assert.equal(h.counts.commits, 1); assert.equal(h.counts.metrics, metrics); assert.equal(h.counts.renders, 100);
});
test("empty polls do not read scroll layout and still advance the cursor", async () => {
  const h = logsHarness(); await h.ctx.sync(); await h.ctx.sync();
  assert.equal(h.counts.metrics, 0); assert.equal(h.counts.commits, 1); assert.equal(h.ctx.lastSyncCursor, "stream:0");
});
test("batched logs follow the bottom only when the user was already there", async () => {
  const h = logsHarness(); h.setScroll(900); h.setResponse({ ok: true, logs: [{ id: "one" }], cursor: "stream:1" });
  await h.ctx.sync(); assert.equal(h.counts.scrollWrites, 1);
});
test("hidden pages skip network polling and resume from the last committed cursor", async () => {
  const h = logsHarness(); h.ctx.document.hidden = true; await h.ctx.sync(); assert.equal(h.calls.length, 0);
  h.ctx.document.hidden = false; await h.ctx.sync(); assert.equal(h.calls.length, 1);
});
function directoryHarness() {
  const pending = [];
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true, filesLoading: false,
    currentFileDir: "~", currentServerCwd: "~", fileListEl: {}, fileSummaryEl: {}, filePagination: {}, filePathInput: {}, dropTargetDir: {},
    fileCredentialPayload: () => ({}), renderControls() {}, renderFileList() {}, esc: String,
    api: (_url, opts) => new Promise((resolve) => pending.push({ path: opts.body.path, resolve })) });
  vm.runInContext(section("  let fileRequestGeneration", "  function renderFileList") + "this.load=loadRemoteFiles;", ctx);
  return { ctx, pending };
}
test("10 concurrent identical directory loads share one request and promise", async () => {
  const h = directoryHarness(), loads = Array.from({ length: 10 }, () => h.ctx.load("/same"));
  assert.equal(h.pending.length, 1); assert.equal(loads.every((promise) => promise === loads[0]), true);
  h.pending[0].resolve({ ok: true, path: "/same", items: [] }); await Promise.all(loads);
  const next = h.ctx.load("/same"); assert.equal(h.pending.length, 2);
  h.pending[1].resolve({ ok: true, path: "/same", items: [] }); await next;
});
test("A/B/A navigation starts a fresh last request instead of reusing an obsolete response", async () => {
  const h = directoryHarness(), a = h.ctx.load("/A"), b = h.ctx.load("/B"), again = h.ctx.load("/A");
  assert.equal(h.pending.length, 3);
  h.pending[2].resolve({ ok: true, path: "/A", items: [] }); await again;
  h.pending[0].resolve({ ok: true, path: "/obsolete", items: [] }); h.pending[1].resolve({ ok: true, path: "/B", items: [] });
  await Promise.all([a, b]); assert.equal(h.ctx.currentFileDir, "/A");
});
test("a response arriving while hidden does not commit DOM or cursor and is retried on resume", async () => {
  const h = logsHarness(); let resolve;
  h.ctx.api = () => new Promise((done) => { resolve = done; });
  const request = h.ctx.sync(); h.ctx.document.hidden = true;
  resolve({ ok: true, logs: [{ id: "late" }], cursor: "stream:1" }); await request;
  assert.equal(h.ctx.lastSyncCursor, null); assert.equal(h.counts.commits, 0);
  h.ctx.document.hidden = false;
  h.ctx.api = async () => ({ ok: true, logs: [{ id: "late" }], cursor: "stream:1" });
  await h.ctx.sync(); assert.equal(h.counts.renders, 1); assert.equal(h.ctx.lastSyncCursor, "stream:1");
});
test("visibility restore immediately syncs an open panel without polling a closed panel", () => {
  let mounts = 0, syncs = 0;
  const ctx = vm.createContext({ document: { hidden: true, addEventListener() {} }, panel: { open: true },
    panelDisposed: false, startMenuMaintenance() {}, stopMenuMaintenance() {}, startLogPolling() {}, stopLogPolling() {},
    mountMenuItem() { mounts++; }, syncTerminalLogs() { syncs++; } });
  vm.runInContext(section("  function handleVisibilityChange()", "  let moTimer"), ctx);
  ctx.handleVisibilityChange(); assert.equal(mounts, 0); assert.equal(syncs, 0);
  ctx.document.hidden = false; ctx.handleVisibilityChange(); assert.equal(mounts, 1); assert.equal(syncs, 1);
  ctx.panel.open = false; ctx.handleVisibilityChange(); assert.equal(mounts, 2); assert.equal(syncs, 1);
});
test("identical directory paths on different servers are not coalesced", async () => {
  const h = directoryHarness(), a = h.ctx.load("/same");
  h.ctx.current = { name: "B" }; const b = h.ctx.load("/same");
  assert.equal(h.pending.length, 2);
  h.pending[1].resolve({ ok: true, path: "/B", items: [] }); await b;
  h.pending[0].resolve({ ok: true, path: "/A", items: [] }); await a;
  assert.equal(h.ctx.currentFileDir, "/B");
});
