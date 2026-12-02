import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import os from "node:os";
import * as fs from "node:fs";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const panel = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
function section(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a); return src.slice(a, b);
}
const pathHelpers = section(source, "function sftpRealpath(", "function sortFileItems(");
for (const tail of [" ", "\t"]) {
  test(`deletion preserves trailing ${JSON.stringify(tail)} and never unlinks its trimmed neighbor`, { skip: process.platform === "win32" }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-space-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const requested = path.join(dir, "victim" + tail), neighbor = path.join(dir, "victim");
    fs.writeFileSync(requested, "delete intended"); fs.writeFileSync(neighbor, "keep neighbor"); let ended = 0;
    const ctx = vm.createContext({ Buffer, path, setTimeout, clearTimeout,
      readBody: async () => ({ server: "A", path: requested }), audit() {},
      json: (_res, body, status = 200) => ({ body, status }),
      getSftpContext: async () => ({ session: {}, sftp: {
        realpath(p, cb) { fs.realpath.native(p === "." ? dir : p, cb); },
        lstat: fs.lstat, unlink: fs.unlink, rmdir: fs.rmdir, end() { ended++; },
      } }),
    });
    vm.runInContext(pathHelpers + 'this.route=async function(){const req={},res={},p="/api/files/delete",method="POST";' +
      section(source, '    if (p === "/api/files/delete"', '    if ((p === "/api/files/read"') + '};', ctx);
    const result = await ctx.route(); assert.equal(result.status, 200);
    assert.equal(fs.existsSync(requested), false); assert.equal(fs.readFileSync(neighbor, "utf8"), "keep neighbor"); assert.equal(ended, 1);
  });
}
for (const target of [" name", "name ", "\tname\t", " ", "~/dir "]) {
  test(`remote resolver preserves exact path ${JSON.stringify(target)}`, async () => {
    const ctx = vm.createContext({ path, Buffer, setTimeout, clearTimeout }); vm.runInContext(pathHelpers + "this.resolve=resolveRemotePath;", ctx);
    const result = await ctx.resolve({ realpath: (_p, cb) => cb(null, "/home/test") }, {}, target);
    assert.equal(result, target.startsWith("~/") ? "/home/test/" + target.slice(2) : target);
  });
}
test("download reads the exact whitespace-suffixed path rather than its neighbor", async () => {
  const ctx = vm.createContext({ path, readBody: async () => ({ server: "A", path: "/tmp/file " }),
    resolveRemotePath: async (_sftp, _session, p) => p,
    getSftpContext: async () => ({ session: {}, sftp: { end() {} } }), audit() {},
    readSftpFileBounded: async (_sftp, p) => Buffer.from(p), json: (_res, body) => body });
  vm.runInContext('this.route=async function(){const req={},res={},u={searchParams:new Map()},p="/api/files/read",method="POST";' +
    section(source, '    if ((p === "/api/files/read"', '    /* ---- SFTP 文件上传与下载') + '};', ctx);
  const result = await ctx.route(); assert.equal(result.path, "/tmp/file "); assert.equal(result.filename, "file ");
  assert.equal(Buffer.from(result.contentBase64, "base64").toString(), "/tmp/file ");
});
test("panel joins and navigates whitespace-bearing directory names exactly", () => {
  const ctx = vm.createContext({}); vm.runInContext(section(panel, "  function joinRemotePath(", "  function fileCredentialPayload(") +
    "this.join=joinRemotePath;this.parent=parentRemotePath;", ctx);
  assert.equal(ctx.join("/tmp/dir ", "file"), "/tmp/dir /file");
  assert.equal(ctx.parent("/tmp/dir /child "), "/tmp/dir ");
  assert.equal(ctx.join("/", " file "), "/ file ");
});
test("panel directory requests preserve path whitespace", async () => {
  let requested;
  const ctx = vm.createContext({ current: { name: "A" }, serviceAvailable: true, filesLoading: false,
    fileListEl: {}, fileSummaryEl: {}, filePagination: {}, filePathInput: {}, dropTargetDir: {}, currentFileDir: "~", currentServerCwd: "~",
    fileCredentialPayload: () => ({}), renderControls() {}, renderFileList() {}, esc: String,
    api: async (_url, opts) => { requested = opts.body.path; return { ok: true, path: requested, items: [] }; } });
  vm.runInContext(section(panel, "  let fileRequestGeneration", "  function renderFileList(") + "this.load=loadRemoteFiles;", ctx);
  await ctx.load("/tmp/dir "); assert.equal(requested, "/tmp/dir "); assert.equal(ctx.currentFileDir, "/tmp/dir ");
});

for (const operation of ["upload", "mkdir"]) {
  test(`${operation} preserves a whitespace-suffixed parent directory`, { skip: process.platform === "win32" }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-space-parent-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const parent = path.join(dir, "parent "), neighbor = path.join(dir, "parent");
    fs.mkdirSync(parent); fs.mkdirSync(neighbor); let ended = 0;
    const body = operation === "upload"
      ? { server: "A", remoteDir: parent, filename: " file ", contentBase64: Buffer.from("contents").toString("base64") }
      : { server: "A", path: parent, name: " child " };
    const ctx = vm.createContext({ Buffer, path, setTimeout, clearTimeout, readBody: async () => body,
      audit() {}, pushTerminalLog() {}, json: (_res, body, status = 200) => ({ body, status }),
      getSftpContext: async () => ({ srv: { name: "A" }, session: {}, sftp: {
        realpath: fs.realpath.native, mkdir: fs.mkdir, writeFile: fs.writeFile, end() { ended++; },
      } }),
    });
    const code = operation === "upload"
      ? section(source, '    if (p === "/api/files/upload"', '    if (p === "/api/files/mkdir"')
      : section(source, '    if (p === "/api/files/mkdir"', '    if (p === "/api/files/delete"');
    vm.runInContext(pathHelpers + `this.route=async function(){const req={},res={},p="/api/files/${operation}",method="POST";` + code + '};', ctx);
    const result = await ctx.route(); assert.equal(result.status, 200, result.body.error);
    assert.deepEqual(fs.readdirSync(parent), [operation === "upload" ? " file " : " child "]);
    assert.deepEqual(fs.readdirSync(neighbor), []); assert.equal(ended, 1);
  });
}
test("empty deletion paths remain rejected rather than defaulting to the working directory", async () => {
  const ctx = vm.createContext({ readBody: async () => ({ server: "A", path: "" }),
    json: (_res, body, status = 200) => ({ body, status }),
    getSftpContext() { assert.fail("empty deletion must not start SFTP"); } });
  vm.runInContext('this.route=async function(){const req={},res={},p="/api/files/delete",method="POST";' +
    section(source, '    if (p === "/api/files/delete"', '    if ((p === "/api/files/read"') + '};', ctx);
  assert.equal((await ctx.route()).status, 400);
});
