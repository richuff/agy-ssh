import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
const start = source.indexOf("  function mountMenuItem()"), end = source.indexOf("  window.__agy_ssh_ver", start);
assert.ok(start >= 0 && end > start);
function harness(withNav = true) {
  const html = { parentElement: null }, body = { parentElement: html }, shell = { parentElement: body }, sidebar = { parentElement: shell };
  let nav = withNav ? { parentElement: sidebar } : null, item = null, mounts = 0, timeoutId = 0, intervalId = 100, syncs = 0;
  const timeouts = new Map(), intervals = new Map(), listeners = new Map();
  class Observer {
    constructor(callback) { this.callback = callback; this.targets = []; this.disconnects = 0; this.deliveries = 0; }
    observe(target, options) { this.targets.push({ target, options }); }
    disconnect() { this.targets = []; this.disconnects++; }
    emit(target) {
      const covered = this.targets.some(({ target: root, options }) => {
        for (let node = target; node; node = options.subtree ? node.parentElement : null) if (node === root) return true;
        return false;
      });
      if (covered) { this.deliveries++; this.callback([{ target }]); }
    }
  }
  const ctx = vm.createContext({ previewRequestGeneration: 0, sessionSelectionGen: 0, releasePreviewObjectUrl() {}, dlg: { open: false }, ITEM_ID: "menu", MutationObserver: Observer,
    document: { body, hidden: false, querySelector: () => nav, getElementById: () => item,
      addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name) },
    performMenuMount() { mounts++; if (nav) item ||= {}; return !!nav; }, panel: { open: false }, syncTerminalLogs() { syncs++; },
    window: {}, cancelPendingUiFrames() {}, logPollTimer: null, panelDisposed: false, startLogPolling() {}, stopLogPolling() {},
    setTimeout(fn) { const id = timeoutId++; timeouts.set(id, fn); return id; }, clearTimeout: (id) => timeouts.delete(id),
    setInterval(fn) { const id = intervalId++; intervals.set(id, fn); return id; }, clearInterval: (id) => intervals.delete(id) });
  vm.runInContext(source.slice(start, end) + "this.observer=mo;this.mount=mountMenuItem;", ctx);
  return { ctx, html, body, shell, sidebar, timeouts, intervals, listeners, observer: ctx.observer,
    nav: () => nav, item: () => item, mounts: () => mounts, syncs: () => syncs,
    setNav(value) { nav = value; }, removeItem() { item = null; },
    flush() { const queued = [...timeouts.values()]; timeouts.clear(); for (const fn of queued) fn(); } };
}
test("steady-state observation covers nav and its ancestors without subtree observation", () => {
  const h = harness(); assert.deepEqual(h.observer.targets.map((t) => t.target), [h.nav(), h.sidebar, h.shell, h.body, h.html]);
  assert.ok(h.observer.targets.every((t) => t.options.childList && !t.options.subtree));
});
test("1000 deep editor/log mutations outside the nav chain deliver no records", () => {
  const h = harness(), editor = { parentElement: { parentElement: h.shell } }, log = { parentElement: { parentElement: h.body } };
  for (let i = 0; i < 1000; i++) h.observer.emit(i % 2 ? editor : log);
  assert.equal(h.observer.deliveries, 0); assert.equal(h.timeouts.size, 0); assert.equal(h.mounts(), 1);
});
test("normal nav child changes do not trigger redundant mounts when the menu exists", () => {
  const h = harness(); h.observer.emit(h.nav()); assert.equal(h.timeouts.size, 0); assert.equal(h.mounts(), 1);
});
test("menu removal schedules one repair including when the pending timer ID is zero", () => {
  const h = harness(); h.removeItem(); for (let i = 0; i < 100; i++) h.observer.emit(h.nav());
  assert.equal(h.timeouts.size, 1); assert.ok(h.timeouts.has(0)); h.flush(); assert.ok(h.item()); assert.equal(h.mounts(), 2);
});
test("ancestor changes schedule scope refresh even when the menu still exists", () => {
  const h = harness(); h.observer.emit(h.shell); assert.equal(h.timeouts.size, 1); h.flush(); assert.equal(h.mounts(), 2);
});
test("unchanged ancestor chains do not disconnect/re-register the observer", () => {
  const h = harness(), disconnects = h.observer.disconnects;
  for (let i = 0; i < 100; i++) h.ctx.mount(); assert.equal(h.observer.disconnects, disconnects);
});
test("moving the same nav to a new parent refreshes all observed ancestors", () => {
  const h = harness(), oldSidebar = h.sidebar, next = { parentElement: h.body };
  h.nav().parentElement = next; h.observer.emit(oldSidebar); h.flush();
  assert.deepEqual(h.observer.targets.map((t) => t.target), [h.nav(), next, h.body, h.html]);
  assert.ok(!h.observer.targets.some((t) => t.target === oldSidebar));
});
test("replacing the sidebar updates the scope to the replacement nav", () => {
  const h = harness(), oldNav = h.nav(), nextSidebar = { parentElement: h.shell }, nextNav = { parentElement: nextSidebar };
  h.setNav(nextNav); h.removeItem(); h.observer.emit(h.shell); h.flush();
  assert.ok(h.item()); assert.equal(h.observer.targets[0].target, nextNav); assert.ok(!h.observer.targets.some((t) => t.target === oldNav));
});
test("missing nav uses broad discovery only until a nav appears", () => {
  const h = harness(false); assert.equal(h.observer.targets.length, 1); assert.equal(h.observer.targets[0].target, h.body);
  assert.equal(h.observer.targets[0].options.subtree, true);
  const next = { parentElement: h.sidebar }; h.setNav(next); h.observer.emit(h.sidebar); h.flush();
  assert.ok(h.item()); assert.equal(h.observer.targets[0].target, next); assert.ok(h.observer.targets.every((t) => !t.options.subtree));
});
test("nav removal returns to discovery and later re-narrows", () => {
  const h = harness(); h.setNav(null); h.removeItem(); h.observer.emit(h.sidebar); h.flush();
  assert.equal(h.observer.targets.length, 1); assert.equal(h.observer.targets[0].options.subtree, true);
  const next = { parentElement: h.shell }; h.setNav(next); h.observer.emit(next); h.flush(); assert.equal(h.observer.targets[0].target, next);
});
test("hidden documents skip repairs, and visibility restore repairs/re-scopes immediately", () => {
  const h = harness(); h.ctx.document.hidden = true; h.removeItem(); h.observer.emit(h.nav()); assert.equal(h.timeouts.size, 0);
  h.ctx.panel.open = true; h.ctx.document.hidden = false; h.listeners.get("visibilitychange")();
  assert.ok(h.item()); assert.equal(h.syncs(), 1);
});
test("cleanup cancels timer zero, intervals, visibility listener and every observation", () => {
  const h = harness(); h.removeItem(); h.observer.emit(h.nav()); assert.ok(h.timeouts.has(0)); h.ctx.window.__agy_ssh_cleanup();
  assert.equal(h.timeouts.size, 0); assert.equal(h.intervals.size, 0); assert.equal(h.listeners.size, 0); assert.equal(h.observer.targets.length, 0);
  h.flush(); assert.equal(h.item(), null);
});
