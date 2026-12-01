import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const panelSource = fs.readFileSync(new URL("../sidecars/ssh-panel/panel.js", import.meta.url), "utf8");
const serverSource = fs.readFileSync(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url), "utf8");
function section(source, from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
function sorter(locale) {
  let builds = 0, comparisons = 0;
  const ctx = vm.createContext({ Intl: { Collator: class {
    constructor(_, options) { builds++; const collator = new Intl.Collator(locale, options); this.compare = (a, b) => { comparisons++; return collator.compare(a, b); }; }
  } } });
  vm.runInContext(section(serverSource, "function sortFileItems(", "async function listRemoteFiles(") + "this.sort=sortFileItems;", ctx);
  return { sort: (items) => ctx.sort(items), builds: () => builds, comparisons: () => comparisons };
}
const names = ["file10", "file2", "File02", "FILE2", "café", "cafe\u0301", "Cafe", "Ångström", "ångström", "Ä", "Z", "Ö", "中", "中文2", "中文10", "İ", "I", "ı", "i", ".hidden", " a ", "a'\"<&>", "💾", "", "__proto__"];
for (const locale of [undefined, "en", "sv", "de", "tr", "zh"]) {
  test(`directory sorting matches localeCompare order and stable ties (${locale || "system default"})`, () => {
    const items = names.flatMap((name, index) => [{ name, type: "file", id: `f${index}` }, { name, type: "dir", id: `d${index}` }]);
    const original = JSON.stringify(items), expected = [...items].sort((a, b) => {
      if (a.type === "dir" && b.type !== "dir") return -1;
      if (a.type !== "dir" && b.type === "dir") return 1;
      return a.name.localeCompare(b.name, locale, { numeric: true, sensitivity: "base" });
    });
    const h = sorter(locale), actual = [...items]; assert.equal(h.sort(actual), actual);
    assert.deepEqual(actual, expected); assert.equal(JSON.stringify(items), original); assert.equal(h.builds(), 1); assert.ok(h.comparisons() > 0);
  });
}
test("empty/single-item listings need no collator and return the same array", () => {
  const h = sorter(), empty = [], single = [{ name: "file", type: "file" }];
  assert.equal(h.sort(empty), empty); assert.equal(h.sort(single), single); assert.equal(h.builds(), 0);
});
test("5000-item listings initialize one collator per sort and preserve deterministic reference order", () => {
  const h = sorter(); let state = 123;
  const items = Array.from({ length: 5000 }, (_, i) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return { name: `node${state % 2000}`, type: i % 7 ? "file" : "dir", id: i }; });
  const expected = [...items].sort((a, b) => (a.type === "dir") !== (b.type === "dir") ? (a.type === "dir" ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  assert.deepEqual(h.sort([...items]), expected); assert.equal(h.builds(), 1);
  assert.deepEqual(h.sort([...items]), expected); assert.equal(h.builds(), 2);
});
function controls() {
  const nodes = new Map(); let writes = 0;
  function node() {
    const values = { disabled: false, hidden: false, textContent: "", value: "" }, n = { dataset: new Proxy({}, { set(obj, key, value) { writes++; obj[key] = value; return true; } }) };
    for (const key of Object.keys(values)) Object.defineProperty(n, key, { get: () => values[key], set(value) { writes++; values[key] = value; } });
    return n;
  }
  const $ = (name) => { if (!nodes.has(name)) nodes.set(name, node()); return nodes.get(name); };
  const ctx = vm.createContext({ $, current: { name: "A" }, serviceAvailable: true, activity: "", filesLoading: false,
    connectionResults: new Map(), sessionCredentials: new Map(), stateLabels: { testing: "测试连接中…", ok: "连接正常", failed: "连接失败" },
    filePage: 0, FILE_PAGE_SIZE: 200, filePageItems: Array(500) });
  const names = ["input", "runBtn", "refreshBtn", "editBtn", "testConnBtn", "addBtn", "saveCredentialBtn", "useOnceBtn", "fileUploadBtn", "fileMkdirBtn", "fileSyncCwdBtn", "fileRefreshBtn", "fileUpBtn", "filePathInput", "filePrevBtn", "fileNextBtn"];
  for (const name of names) ctx[name] = $(name);
  vm.runInContext(section(panelSource, "  function renderCommandControls(", "  /* ---- Remote File Browser") + section(panelSource, "  function updateFilePageControls(", "  function changeFilePage("), ctx);
  return { ctx, $, writes: () => writes, reset() { writes = 0; }, render() { ctx.renderControls(); } };
}
test("100 unchanged full-control refreshes do not mutate attributes, properties or status text", () => {
  const h = controls(); h.ctx.input.value = "pwd"; h.render(); h.reset();
  for (let i = 0; i < 100; i++) h.render(); assert.equal(h.writes(), 0);
});
test("100 unchanged pagination refreshes do not rewrite disabled properties", () => {
  const h = controls(); h.ctx.updateFilePageControls(); h.reset();
  for (let i = 0; i < 100; i++) h.ctx.updateFilePageControls(); assert.equal(h.writes(), 0);
});
test("controls retain expected values across 256 mixed availability/activity/result/loading/page states", () => {
  const h = controls(), c = h.ctx;
  for (let i = 0; i < 256; i++) {
    c.serviceAvailable = !!(i & 1); c.current = i & 2 ? { name: "A" } : null; c.activity = i & 4 ? "执行中…" : "";
    c.refreshBtn.disabled = !!(i & 8); c.filesLoading = !!(i & 16); c.input.value = i & 32 ? "pwd" : " \t";
    const state = [undefined, "testing", "ok", "failed"][(i >> 6) % 4];
    const result = { state, hostKeyChanged: state === "failed" }; c.connectionResults.set("A", result); c.sessionCredentials.set("A", { offerSave: !!(i & 8) });
    c.filePage = i % 3; h.render();
    const selected = !!c.current, busy = !!c.activity, canConnect = c.serviceAvailable && selected && !busy;
    const canManage = c.serviceAvailable && !busy && !c.refreshBtn.disabled, browse = c.serviceAvailable && selected;
    assert.equal(c.input.disabled, !canConnect); assert.equal(c.runBtn.disabled, !canConnect || !c.input.value.trim());
    assert.equal(c.editBtn.disabled, !canManage || !selected); assert.equal(c.addBtn.disabled, !canManage);
    assert.equal(c.testConnBtn.disabled, !canConnect); assert.equal(h.$("[data-creds]").disabled, !canManage);
    assert.equal(h.$("[data-host-key]").hidden, !selected || !result.hostKeyChanged);
    assert.equal(h.$("[data-credential-offer]").hidden, !(selected && (i & 8) && state === "ok"));
    assert.equal(h.$("[data-update-key]").disabled, !canConnect); assert.equal(c.saveCredentialBtn.disabled, !canManage); assert.equal(c.useOnceBtn.disabled, !canManage);
    assert.equal(h.$("[data-status]").dataset.state, busy ? "" : selected ? state || "" : "");
    assert.equal(h.$("[data-status]").textContent, c.activity || (selected ? c.stateLabels[state] : "") || "");
    for (const name of ["fileUploadBtn", "fileMkdirBtn", "fileSyncCwdBtn", "filePathInput"]) assert.equal(c[name].disabled, !browse);
    assert.equal(c.fileRefreshBtn.disabled, !browse || c.filesLoading); assert.equal(c.fileUpBtn.disabled, !browse || c.filesLoading);
    assert.equal(c.filePrevBtn.disabled, !browse || c.filesLoading || c.filePage === 0);
    assert.equal(c.fileNextBtn.disabled, !browse || c.filesLoading || c.filePage === 2);
    h.reset(); h.render(); assert.equal(h.writes(), 0, `unchanged state ${i}`);
  }
});
test("guards correct external DOM changes rather than relying on a cached model snapshot", () => {
  const h = controls(); h.ctx.input.value = "pwd"; h.render();
  h.ctx.fileUploadBtn.disabled = true; h.$("[data-status]").textContent = "stale"; h.ctx.filePrevBtn.disabled = false; h.render();
  assert.equal(h.ctx.fileUploadBtn.disabled, false); assert.equal(h.$("[data-status]").textContent, ""); assert.equal(h.ctx.filePrevBtn.disabled, true);
});
test("nullable optional connection button remains supported", () => {
  const h = controls(); h.ctx.testConnBtn = null; assert.doesNotThrow(() => h.render());
});
function searchHarness() {
  let calls = 0; const nodes = new Map(); let html = "";
  const ctx = vm.createContext({ servers: [], credentials: [], sessionCredentials: new Map(), serviceAvailable: true, search: { value: "" },
    $: (key) => { if (!nodes.has(key)) nodes.set(key, { textContent: "", hidden: false }); return nodes.get(key); },
    esc: (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"), srvList: { set innerHTML(value) { html = value; } } });
  vm.runInContext(section(panelSource, "  function serverAddress(", "  function isGitHubServer(") +
    'const originalAddress=serverAddress;serverAddress=(...args)=>{countAddress();return originalAddress(...args);};' +
    section(panelSource, "  let lastServerListHtml", "  function renderServerStates("), Object.assign(ctx, { countAddress: () => calls++ }));
  return { ctx, calls: () => calls, html: () => html };
}
test("name-matching search formats addresses only for rendered rows, not the filter", () => {
  const h = searchHarness(); h.ctx.servers = Array.from({ length: 200 }, (_, i) => ({ name: `node-${i}`, hostname: `host-${i}` }));
  h.ctx.search.value = " NODE- "; h.ctx.renderServers(); assert.equal(h.calls(), 200); assert.equal((h.html().match(/class="as-server"/g) || []).length, 200);
});
test("group-matching search short-circuits before address formatting", () => {
  const h = searchHarness(); h.ctx.servers = [{ name: "A", hostname: "host", group: "Work" }]; h.ctx.search.value = "work"; h.ctx.renderServers(); assert.equal(h.calls(), 1);
});
test("address-only and no-match search keep original OR-match behavior", () => {
  const h = searchHarness(); h.ctx.servers = [{ name: "A", hostname: "host", user: "alice" }]; h.ctx.search.value = "alice@host"; h.ctx.renderServers(); assert.match(h.html(), /data-name="A"/); assert.equal(h.calls(), 2);
  h.ctx.search.value = "missing"; h.ctx.renderServers(); assert.match(h.html(), /没有匹配/); assert.equal(h.calls(), 3);
});
