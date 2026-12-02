import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const panel = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
const start = panel.indexOf("  let logRequestGeneration");
const end = panel.indexOf("  function renderCurrent()", start);
assert.ok(start >= 0 && end > start);
const entries = (count, offset = 0) => Array.from({ length: count }, (_, i) => ({ id: String(i + offset), command: `echo ${i + offset}` }));
function harness(limit = 10) {
  const children = [], built = [], counts = { commits: 0, layout: 0, scrolls: 0 };
  let response, failId = null;
  const node = (className, id) => ({ className, dataset: id === undefined ? {} : { id }, textContent: "",
    remove() { const i = children.indexOf(this); if (i >= 0) children.splice(i, 1); } });
  const out = { replaceChildren() { children.length = 0; },
    append(...nodes) { counts.commits++; children.push(...nodes); }, appendChild(n) { counts.commits++; children.push(n); },
    prepend(n) { children.unshift(n); }, get childElementCount() { return children.length; },
    querySelectorAll(selector) { return children.filter((n) => `.${n.className}` === selector); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    get scrollHeight() { counts.layout++; return 1000; }, get clientHeight() { counts.layout++; return 100; },
    get scrollTop() { counts.layout++; return 900; }, set scrollTop(_value) { counts.scrolls++; } };
  const ctx = vm.createContext({ current: { name: "A" }, panel: { open: true },
    document: { hidden: false, createElement: () => node("") }, out, renderedLogIds: new Set(),
    lastSyncCursor: null, lastSyncServer: "A", maxTerminalLogs: limit, updateInputPrompt() {},
    renderLogEntry(entry) { built.push(entry); if (entry.id === failId) throw new Error("render failure"); return node("as-log-entry", entry.id); },
    renderWelcomeBanner: () => node("as-term-welcome"), api: async () => response });
  vm.runInContext(panel.slice(start, end) + "this.sync=syncTerminalLogs;this.trim=trimTerminalLogs;this.clear=clearTerminalLogs;", ctx);
  return { ctx, out, built, counts,
    ids: () => out.querySelectorAll(".as-log-entry").map((n) => n.dataset.id),
    notice: () => out.querySelector(".as-term-trim-notice"),
    fail(id) { failId = id; },
    async page(logs, opts = {}, full = false) {
      response = { ok: true, logs, cursor: "epoch:500", ...opts }; await ctx.sync(full);
    } };
}
test("a 500-entry page at limit 10 renders only its retained tail and advances the full cursor", async () => {
  const h = harness(); await h.page(entries(500));
  assert.equal(h.built.length, 10); assert.equal(h.counts.commits, 1);
  assert.deepEqual(h.ids(), entries(10, 490).map((e) => e.id));
  assert.deepEqual([...h.ctx.renderedLogIds], h.ids());
  assert.equal(h.ctx.lastSyncCursor, "epoch:500"); assert.match(h.notice().textContent, /10 条/);
});
test("batches below and exactly at the limit do not claim that history was trimmed", async () => {
  for (const count of [0, 1, 9, 10]) {
    const h = harness(); await h.page(entries(count));
    assert.equal(h.built.length, count); assert.equal(h.notice(), null);
  }
});
test("deduplication happens before applying the tail budget and retains the first value per ID", async () => {
  const h = harness(), logs = entries(12);
  await h.page([...logs, ...logs.map((e) => ({ ...e, command: "duplicate" })), ...logs.slice(-1)]);
  assert.deepEqual(h.ids(), entries(10, 2).map((e) => e.id));
  assert.equal(h.built.length, 10); assert.ok(h.built.every((e) => e.command !== "duplicate"));
});
test("existing rendered IDs do not consume new-entry budget", async () => {
  const h = harness(); await h.page(entries(10)); await h.page([...entries(10), ...entries(5, 10)]);
  assert.equal(h.built.length, 15); assert.deepEqual(h.ids(), entries(10, 5).map((e) => e.id));
  assert.deepEqual([...h.ctx.renderedLogIds], h.ids()); assert.ok(h.notice());
});
test("an oversized page replaces older entries without building its discarded prefix", async () => {
  const h = harness(); await h.page(entries(10)); await h.page(entries(500, 10));
  assert.equal(h.built.length, 20); assert.deepEqual(h.ids(), entries(10, 500).map((e) => e.id));
  assert.deepEqual([...h.ctx.renderedLogIds], h.ids());
  assert.equal(h.out.querySelectorAll(".as-term-trim-notice").length, 1);
});
test("a duplicate-only page performs no render, DOM commit, or scroll reads", async () => {
  const h = harness(); await h.page(entries(10)); const counts = { ...h.counts };
  await h.page(entries(10), { cursor: "epoch:501" });
  assert.equal(h.built.length, 10); assert.deepEqual(h.counts, counts); assert.equal(h.ctx.lastSyncCursor, "epoch:501");
});
test("backend reset clears old IDs/notice and reapplies the budget", async () => {
  const h = harness(); await h.page(entries(30)); await h.page(entries(12), { reset: true });
  assert.deepEqual(h.ids(), entries(10, 2).map((e) => e.id)); assert.equal(h.built.length, 20);
  assert.deepEqual([...h.ctx.renderedLogIds], h.ids()); assert.ok(h.notice());
  await h.page(entries(2), { reset: true }); assert.deepEqual(h.ids(), ["0", "1"]); assert.equal(h.notice(), null);
});
test("forced full refresh reapplies the budget even for previously retained IDs", async () => {
  const h = harness(); await h.page(entries(30)); await h.page(entries(30), {}, true);
  assert.equal(h.built.length, 20); assert.deepEqual(h.ids(), entries(10, 20).map((e) => e.id));
});
test("lowering the limit still trims existing entries and releases their dedup IDs", async () => {
  const h = harness(20); await h.page(entries(20)); h.ctx.maxTerminalLogs = 10; h.ctx.trim();
  assert.deepEqual(h.ids(), entries(10, 10).map((e) => e.id)); assert.deepEqual([...h.ctx.renderedLogIds], h.ids());
  assert.match(h.notice().textContent, /10 条/);
});
test("a retained-entry render failure leaves the cursor and all uncommitted IDs retryable", async () => {
  const h = harness(); h.fail("495"); await h.page(entries(500));
  assert.equal(h.ctx.lastSyncCursor, null); assert.equal(h.ctx.renderedLogIds.size, 0);
  assert.deepEqual(h.ids(), []); assert.equal(h.counts.commits, 0);
  h.fail(null); await h.page(entries(500)); assert.deepEqual(h.ids(), entries(10, 490).map((e) => e.id));
  assert.equal(h.ctx.lastSyncCursor, "epoch:500");
});
test("discarded entries never enter expensive rendering, even if their renderer would fail", async () => {
  const h = harness(); h.fail("0"); await h.page(entries(500));
  assert.equal(h.built.length, 10); assert.equal(h.ctx.lastSyncCursor, "epoch:500");
});
test("the maximum supported display limit still renders a whole 500-entry page", async () => {
  const h = harness(500); await h.page(entries(500));
  assert.equal(h.built.length, 500); assert.equal(h.ids().length, 500); assert.equal(h.notice(), null);
});
test("the default display budget renders 100 rather than all 500 backend entries", async () => {
  const h = harness(100); await h.page(entries(500));
  assert.equal(h.built.length, 100); assert.deepEqual(h.ids(), entries(100, 400).map((e) => e.id));
  assert.match(h.notice().textContent, /100 条/);
});
test("a failed incremental render preserves existing entries and retries without losing the prefix", async () => {
  const h = harness(); await h.page(entries(5), { cursor: "epoch:5" });
  h.fail("12"); await h.page(entries(10, 5));
  assert.deepEqual(h.ids(), entries(5).map((e) => e.id));
  assert.deepEqual([...h.ctx.renderedLogIds], h.ids()); assert.equal(h.ctx.lastSyncCursor, "epoch:5");
  h.fail(null); await h.page(entries(10, 5));
  assert.deepEqual(h.ids(), entries(10, 5).map((e) => e.id)); assert.equal(h.ctx.lastSyncCursor, "epoch:500");
});
