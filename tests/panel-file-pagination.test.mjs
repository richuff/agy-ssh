import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const source = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
const start = source.indexOf("  let fileRequestGeneration"), end = source.indexOf("  function readFileAsBase64", start);
assert.ok(start >= 0 && end > start);
const items = (n) => Array.from({ length: n }, (_, i) => ({ name: `file-${i}`, type: "file", size: i }));
function harness() {
  const pending = [], counts = { formats: 0, icons: 0, writes: 0 };
  let html = "";
  const fileListEl = { scrollTop: 0, get innerHTML() { return html; }, set innerHTML(value) { counts.writes++; html = value; } };
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true, filesLoading: false, currentFileDir: "/work", currentServerCwd: "~",
    lastFileServer: "A", fileItems: [], filePageItems: [], filePage: 0, FILE_PAGE_SIZE: 200,
    fileListEl, fileSummaryEl: {}, filePagination: { hidden: true }, filePageStatus: {}, filePrevBtn: {}, fileNextBtn: {}, filePathInput: {}, dropTargetDir: {},
    esc: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    icon(name) { counts.icons++; return `<svg data-icon="${name}"></svg>`; },
    formatBytes(n) { counts.formats++; return `${n} B`; }, joinRemotePath: (dir, name) => `${dir.replace(/\/$/, "")}/${name}`,
    fileCredentialPayload: () => ({}), renderControls() { ctx.updateFilePageControls(); },
    api: (_url, opts) => new Promise((resolve) => pending.push({ path: opts.body?.path, resolve })) });
  vm.runInContext(source.slice(start, end), ctx);
  return { ctx, pending, counts, rows: () => [...html.matchAll(/data-item-name="([^"]*)"/g)].map((m) => m[1]),
    html: () => html, render(list, dir = "/work") { ctx.fileItems = list; ctx.currentFileDir = dir; ctx.renderFileList(); } };
}
test("a 5000-entry directory formats and renders only its first 200 entries", () => {
  const h = harness(); h.render(items(5000));
  assert.equal(h.rows().length, 200); assert.equal(h.counts.formats, 200); assert.equal(h.counts.icons, 601);
  assert.deepEqual(h.rows(), items(200).map((i) => i.name));
  assert.equal(h.ctx.fileSummaryEl.textContent, "0 个文件夹, 5000 个文件");
  assert.equal(h.ctx.filePageStatus.textContent, "1–200 / 5000"); assert.equal(h.ctx.filePagination.hidden, false);
  assert.equal(h.ctx.filePrevBtn.disabled, true); assert.equal(h.ctx.fileNextBtn.disabled, false);
});
test("small directories keep all rows and hide unnecessary paging controls", () => {
  for (const n of [0, 1, 199, 200]) {
    const h = harness(); h.render(items(n));
    assert.equal(h.rows().length, n); assert.equal(h.ctx.filePagination.hidden, true);
    assert.equal(h.ctx.fileNextBtn.disabled, true); assert.equal(h.ctx.filePrevBtn.disabled, true);
  }
});
test("page boundaries neither omit nor repeat entries, and page turns never fetch", () => {
  const h = harness(); h.render(items(451)); const seen = [...h.rows()];
  for (let i = 0; i < 2; i++) { h.ctx.changeFilePage(1); seen.push(...h.rows()); }
  assert.deepEqual(seen, items(451).map((i) => i.name)); assert.equal(h.pending.length, 0);
  assert.equal(h.ctx.filePageStatus.textContent, "401–451 / 451");
  assert.equal(h.ctx.fileNextBtn.disabled, true); assert.equal(h.ctx.filePrevBtn.disabled, false);
  h.ctx.changeFilePage(-1); assert.deepEqual(h.rows(), items(400).slice(200).map((i) => i.name));
});
test("page requests are clamped to valid directory boundaries", () => {
  const h = harness(); h.render(items(201)); h.ctx.changeFilePage(-1); assert.equal(h.ctx.filePage, 0);
  h.ctx.renderFilePage(1000); assert.equal(h.ctx.filePage, 1); assert.deepEqual(h.rows(), ["file-200"]);
  h.ctx.renderFilePage(-10); assert.equal(h.ctx.filePage, 0);
});
test("null and dot entries do not consume page slots or inflate the summary", () => {
  const h = harness(); h.render([null, { name: "." }, ...items(200), { name: ".." }, { name: "last", type: "directory" }]);
  assert.equal(h.rows().length, 200); assert.equal(h.ctx.fileSummaryEl.textContent, "1 个文件夹, 200 个文件");
  h.ctx.changeFilePage(1); assert.deepEqual(h.rows(), ["last"]);
});
test("directory totals count the complete listing and recognize all existing directory forms", () => {
  const h = harness(); h.render([...items(200), { name: "d1", type: "dir" }, { name: "d2", type: "directory" }, { name: "d3", isDirectory: true }]);
  assert.equal(h.ctx.fileSummaryEl.textContent, "3 个文件夹, 200 个文件");
  h.ctx.changeFilePage(1); assert.equal(h.counts.formats, 200);
  assert.equal((h.html().match(/data-type="dir"/g) || []).length, 4); // includes parent
});
test("the parent row remains available on every page but is omitted at filesystem root", () => {
  const h = harness(); h.render(items(201)); h.ctx.changeFilePage(1); assert.match(h.html(), /data-nav-parent="true"/);
  h.render(items(201), "/"); h.ctx.changeFilePage(1); assert.doesNotMatch(h.html(), /data-nav-parent/);
});
test("an empty root still shows the empty-directory hint with no pages", () => {
  const h = harness(); h.render([], "/"); assert.match(h.html(), /当前目录为空/);
  assert.equal(h.ctx.filePageStatus.textContent, "0 / 0"); assert.equal(h.ctx.filePagination.hidden, true);
});
test("a fresh listing resets the page and scroll even when the directory has shrunk", () => {
  const h = harness(); h.render(items(500)); h.ctx.changeFilePage(2); h.ctx.fileListEl.scrollTop = 300;
  h.render(items(2)); assert.equal(h.ctx.filePage, 0); assert.equal(h.ctx.fileListEl.scrollTop, 0);
  assert.deepEqual(h.rows(), ["file-0", "file-1"]); assert.equal(h.ctx.filePagination.hidden, true);
});
test("literal paths and escaped action attributes are preserved on later pages", () => {
  const h = harness(); h.render([...items(200), { name: ' file<&" ', path: '/exact/ file<&" ', size: 3 }]);
  h.ctx.changeFilePage(1);
  assert.match(h.html(), /data-file-download="\/exact\/ file&lt;&amp;&quot; "/);
  assert.match(h.html(), /data-file-delete="\/exact\/ file&lt;&amp;&quot; "/);
  assert.match(h.html(), /data-file-dlname=" file&lt;&amp;&quot; "/);
  assert.equal(h.rows().length, 1);
});
test("page changes are blocked while loading, offline, unselected, or controls are hidden", () => {
  for (const block of [(c) => { c.filesLoading = true; }, (c) => { c.serviceAvailable = false; },
    (c) => { c.current = null; }, (c) => { c.filePagination.hidden = true; }]) {
    const h = harness(); h.render(items(500)); block(h.ctx); const writes = h.counts.writes;
    h.ctx.changeFilePage(1); assert.equal(h.ctx.filePage, 0); assert.equal(h.counts.writes, writes);
  }
});
test("page buttons disable during load and recover with the correct boundary state", () => {
  const h = harness(); h.render(items(500)); h.ctx.changeFilePage(1);
  h.ctx.filesLoading = true; h.ctx.updateFilePageControls();
  assert.equal(h.ctx.filePrevBtn.disabled, true); assert.equal(h.ctx.fileNextBtn.disabled, true);
  h.ctx.filesLoading = false; h.ctx.updateFilePageControls();
  assert.equal(h.ctx.filePrevBtn.disabled, false); assert.equal(h.ctx.fileNextBtn.disabled, false);
});
test("loading or failing a new listing hides pagination so old pages cannot replace the status", async () => {
  const h = harness(); h.render(items(500)); const request = h.ctx.loadRemoteFiles("/new");
  assert.equal(h.ctx.filePagination.hidden, true); h.ctx.changeFilePage(1); assert.equal(h.ctx.filePage, 0);
  h.pending[0].resolve({ ok: false, error: "permission denied" }); await request;
  assert.match(h.html(), /permission denied/); const html = h.html(); h.ctx.changeFilePage(1); assert.equal(h.html(), html);
});
test("out-of-order responses cannot reset the latest directory or its page", async () => {
  const h = harness(); const old = h.ctx.loadRemoteFiles("/old"), latest = h.ctx.loadRemoteFiles("/new");
  h.pending[1].resolve({ ok: true, path: "/new", items: items(450) }); await latest;
  h.ctx.changeFilePage(1); assert.equal(h.ctx.filePage, 1);
  h.pending[0].resolve({ ok: true, path: "/old", items: items(1) }); await old;
  assert.equal(h.ctx.currentFileDir, "/new"); assert.equal(h.ctx.filePage, 1); assert.equal(h.rows().length, 200);
});
test("server changes hide the old pager until the new listing is ready", async () => {
  const h = harness(); h.render(items(500)); h.ctx.current = { name: "B" }; const request = h.ctx.loadRemoteFiles("/B");
  assert.equal(h.ctx.filePagination.hidden, true);
  h.pending[0].resolve({ ok: true, path: "/B", items: items(201) }); await request;
  assert.equal(h.ctx.filePage, 0); assert.equal(h.ctx.filePagination.hidden, false); assert.equal(h.ctx.lastFileServer, "B");
});
test("no-server loads replace the listing with its status and leave the pager hidden", async () => {
  const h = harness(); h.render(items(500)); h.ctx.current = null; await h.ctx.loadRemoteFiles("~");
  assert.match(h.html(), /未选择服务器/); assert.equal(h.ctx.filePagination.hidden, true); assert.equal(h.pending.length, 0);
});
