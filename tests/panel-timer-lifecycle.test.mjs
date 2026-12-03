import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
function harness({ hidden = false, mounted = true } = {}) {
  const intervals = new Map(), timeouts = new Map(), listeners = new Map(), panelListeners = new Map(), syncs = [];
  let nextId = 0, mounts = 0, disconnects = 0;
  const panel = { open: false, addEventListener: (name, fn) => panelListeners.set(name, fn),
    showModal() { this.open = true; }, close() { this.open = false; panelListeners.get("close")(); } };
  const ctx = vm.createContext({ previewRequestGeneration: 0, sessionSelectionGen: 0, releasePreviewObjectUrl() {}, dlg: { open: false }, panel, panelDisposed: false, logPollTimer: null, moTimer: null, mounted, menuPresent: mounted,
    document: { hidden, getElementById: () => ctx.menuPresent ? {} : null, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
    mountMenuItem() { mounts++; ctx.menuPresent = ctx.mounted; return ctx.mounted; }, ITEM_ID: "menu", mo: { disconnect() { disconnects++; } },
    syncTerminalLogs: (force) => syncs.push(force), refresh() {}, renderCurrent() {}, renderServers() {},
    search: { value: "" }, history: { open: false }, sessionCredentials: new Map(), connectionResults: new Map(),
    cancelPendingUiFrames() {}, window: {},
    setInterval(fn, delay) { const id = nextId++; intervals.set(id, { fn, delay }); return id; }, clearInterval: (id) => intervals.delete(id),
    setTimeout(fn, delay) { const id = nextId++; timeouts.set(id, { fn, delay }); return id; }, clearTimeout: (id) => timeouts.delete(id) });
  vm.runInContext(section("  function startLogPolling()", "  /* ---------------- 侧边栏菜单") +
    section("  function handleVisibilityChange()", "  let moTimer") +
    section("  let tries = 0, timer = null", "  window.__agy_ssh_ver") + "this.retryCount=()=>tries;", ctx);
  return { ctx, intervals, timeouts, listeners, panel, syncs, mounts: () => mounts, disconnects: () => disconnects,
    delays: () => [...intervals.values()].map((i) => i.delay).sort((a, b) => a - b),
    visibility(hidden) { ctx.document.hidden = hidden; ctx.handleVisibilityChange(); },
    tick(delay) { const entry = [...intervals.values()].find((i) => i.delay === delay); assert.ok(entry, `missing interval ${delay}`); entry.fn(); },
    resetIds() { assert.equal(intervals.size + timeouts.size, 0); nextId = 0; } };
}
test("a mounted visible menu starts only its keepalive, not a redundant startup retry", () => {
  const h = harness(); assert.deepEqual(h.delays(), [2000]); assert.equal(h.mounts(), 1);
});
test("hidden initial injection/open creates no repeating timers until visible", () => {
  const h = harness({ hidden: true }); assert.equal(h.intervals.size, 0); h.ctx.open(); assert.equal(h.panel.open, true); assert.equal(h.intervals.size, 0);
  h.visibility(false); assert.deepEqual(h.delays(), [1200, 2000]);
});
test("visible open keeps the 1200ms cadence and cannot create duplicate log timers", () => {
  const h = harness(); h.ctx.open(); h.ctx.open(); h.ctx.startLogPolling();
  assert.deepEqual(h.delays(), [1200, 2000]); assert.deepEqual(h.syncs, [true]);
  h.tick(1200); assert.equal(h.syncs.length, 2);
});
test("hide cancels log/menu timers and pending repairs; show syncs immediately and re-arms once", () => {
  const h = harness(); h.ctx.open(); h.ctx.moTimer = h.ctx.setTimeout(() => {}, 120);
  h.visibility(true); assert.equal(h.intervals.size, 0); assert.equal(h.timeouts.size, 0);
  const syncs = h.syncs.length, mounts = h.mounts(); h.visibility(false);
  assert.equal(h.syncs.length, syncs + 1); assert.equal(h.mounts(), mounts + 1); assert.deepEqual(h.delays(), [1200, 2000]);
});
test("closing the panel stops log polling and visibility restore does not reopen it", () => {
  const h = harness(); h.ctx.open(); h.panel.close(); assert.deepEqual(h.delays(), [2000]);
  const syncs = h.syncs.length; h.visibility(true); h.visibility(false);
  assert.equal(h.panel.open, false); assert.deepEqual(h.delays(), [2000]); assert.equal(h.syncs.length, syncs);
});
test("a missing nav retains the bounded visible startup retry", () => {
  const h = harness({ mounted: false }); assert.deepEqual(h.delays(), [400, 2000]);
  for (let i = 0; i < 41; i++) h.tick(400);
  assert.equal(h.ctx.retryCount(), 41); assert.deepEqual(h.delays(), [2000]);
});
test("hiding pauses the retry budget and restoring does not reset it or catch up missed ticks", () => {
  const h = harness({ mounted: false }); for (let i = 0; i < 10; i++) h.tick(400);
  h.visibility(true); assert.equal(h.intervals.size, 0); assert.equal(h.ctx.retryCount(), 10);
  h.visibility(false); assert.equal(h.ctx.retryCount(), 10);
  for (let i = 0; i < 31; i++) h.tick(400);
  assert.equal(h.ctx.retryCount(), 41); assert.deepEqual(h.delays(), [2000]);
});
test("successful menu discovery cancels retry while retaining the periodic recovery check", () => {
  const h = harness({ mounted: false }); h.ctx.mounted = true; h.tick(400);
  assert.deepEqual(h.delays(), [2000]); assert.equal(h.ctx.menuPresent, true);
});
test("20 hide/show cycles never multiply timers or delay the immediate resume sync", () => {
  const h = harness(); h.ctx.open(); const initial = h.syncs.length;
  for (let i = 0; i < 20; i++) { h.visibility(true); assert.equal(h.intervals.size, 0); h.visibility(false); assert.deepEqual(h.delays(), [1200, 2000]); }
  assert.equal(h.syncs.length, initial + 20);
});
test("log timer ID zero is supported and stopping repeatedly is safe", () => {
  const h = harness(); h.ctx.stopMenuMaintenance(); h.resetIds(); h.panel.open = true;
  h.ctx.startLogPolling(); assert.ok(h.intervals.has(0)); h.ctx.startLogPolling(); assert.equal(h.intervals.size, 1);
  h.ctx.stopLogPolling(); h.ctx.stopLogPolling(); assert.equal(h.intervals.size, 0); assert.equal(h.ctx.logPollTimer, null);
});
test("cleanup clears all timers/listeners and stale open/resume calls cannot re-arm them", () => {
  const h = harness({ mounted: false }); h.ctx.open(); h.ctx.moTimer = h.ctx.setTimeout(() => {}, 120);
  h.ctx.window.__agy_ssh_cleanup(); assert.equal(h.intervals.size, 0); assert.equal(h.timeouts.size, 0);
  assert.equal(h.listeners.size, 0); assert.equal(h.disconnects(), 1);
  h.panel.open = false; h.ctx.open(); h.visibility(false); h.ctx.startLogPolling(); h.ctx.startMenuMaintenance(false);
  assert.equal(h.panel.open, false); assert.equal(h.intervals.size, 0);
});
test("periodic menu recovery remains active when the visible SSH panel is closed", () => {
  const h = harness(), mounts = h.mounts(); h.ctx.menuPresent = false; h.tick(2000);
  assert.equal(h.mounts(), mounts + 1); assert.equal(h.ctx.menuPresent, true); assert.equal(h.panel.open, false);
});
