import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b);
}
for (const operation of ["list", "upload", "mkdir"]) {
  for (const failure of ["resolve", "realpath", "sync-call", "callback", "success", "cleanup-error"]) {
    test(`${operation} SFTP is released exactly once after ${failure}`, async () => {
      let ended = 0, fallbacks = 0;
      const problem = () => Object.assign(new Error("operation failure"), { statusCode: 403, noFallback: true });
      const sftp = { end() { ended++; if (failure === "cleanup-error") throw new Error("cleanup failure"); } };
      sftp[operation === "list" ? "readdir" : operation === "upload" ? "writeFile" : "mkdir"] = (...args) => {
        if (failure === "sync-call") throw problem();
        const cb = args.at(-1);
        cb(failure === "callback" ? problem() : null, operation === "list" ? [] : undefined);
      };
      const ctx = vm.createContext({ Buffer, path,
        ensureServers: () => [{ name: "A" }], normalizeCredBody: (b) => b,
        getSftpContext: async () => ({ srv: { name: "A" }, session: {}, sftp }),
        resolveRemotePath: async () => { if (failure === "resolve") throw problem(); return "/target"; },
        sftpRealpath: async () => { if (failure === "realpath") throw problem(); return "/target"; },
        sortFileItems: (items) => items, audit() {}, pushTerminalLog() {},
        readBody: async () => ({ server: "A", filename: "file", name: "dir", path: "/target", contentBase64: "" }),
        json: (_res, body, status = 200) => ({ body, status }),
        execSSH: () => { fallbacks++; assert.fail("security failures must not fall back"); },
      });
      if (operation === "list") {
        vm.runInContext(section("async function listRemoteFiles(", "function cleanServer(") + "this.list=listRemoteFiles;", ctx);
        if (["success", "cleanup-error"].includes(failure)) assert.equal((await ctx.list("A", "/target")).ok, true);
        else await assert.rejects(ctx.list("A", "/target"), /operation failure/);
        assert.equal(fallbacks, 0);
      } else {
        const code = operation === "upload"
          ? section('    if (p === "/api/files/upload"', '    if (p === "/api/files/mkdir"')
          : section('    if (p === "/api/files/mkdir"', '    if (p === "/api/files/delete"');
        vm.runInContext(`this.route=async function(){const req={},res={},p="/api/files/${operation}",method="POST";` + code + '};', ctx);
        const result = await ctx.route(); assert.equal(result.body.ok, ["success", "cleanup-error"].includes(failure));
      }
      assert.equal(ended, 1);
    });
  }
}
test("list closes its SFTP channel before starting ordinary shell fallback", async () => {
  let ended = 0;
  const ctx = vm.createContext({ ensureServers: () => [{ name: "A" }], normalizeCredBody: (b) => b,
    getSftpContext: async () => ({ session: {}, sftp: { end() { ended++; } } }),
    resolveRemotePath: async () => { throw new Error("ordinary failure"); },
    connectionCredential: () => ({ credential: null }), sessionManager: { serverDefaults: new Map(), get() {} },
    shQuote: (s) => "'" + s + "'", sortFileItems: (items) => items,
    execSSH: async () => { assert.equal(ended, 1); return { ok: true, out: "/target\n" }; } });
  vm.runInContext(section("async function listRemoteFiles(", "function cleanServer(") + "this.list=listRemoteFiles;", ctx);
  assert.equal((await ctx.list("A", "/target")).ok, true); assert.equal(ended, 1);
});
function acquisition(open) {
  const timers = new Map(); let timerId = 0;
  const ctx = vm.createContext({ normalizeCredBody: (b) => b, ensureServers: () => [{ name: "A" }],
    sessionManager: { getOrCreateSession: async () => ({ ensureReady: async () => {}, client: { sftp: open } }) },
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); } });
  vm.runInContext(section("async function getSftpContext(", "function sftpRealpath(") + "this.get=getSftpContext;", ctx);
  return { ctx, timers };
}
test("synchronous SFTP open failure clears its acquisition deadline", async () => {
  const h = acquisition(() => { throw new Error("open failure"); });
  await assert.rejects(h.ctx.get("A"), /open failure/); assert.equal(h.timers.size, 0);
});
test("SFTP open error with a handle releases that handle", async () => {
  let ended = 0;
  const h = acquisition((cb) => cb(new Error("open failure"), { end() { ended++; } }));
  await assert.rejects(h.ctx.get("A"), /open failure/); assert.equal(ended, 1); assert.equal(h.timers.size, 0);
});
test("late SFTP open success after timeout is closed, not leaked", async () => {
  let callback, ended = 0, opened;
  const started = new Promise((resolve) => { opened = resolve; });
  const h = acquisition((cb) => { callback = cb; opened(); }), promise = h.ctx.get("A");
  const rejected = assert.rejects(promise, /超时/); await started;
  for (const [id, fn] of h.timers) { h.timers.delete(id); fn(); }
  await rejected; callback(null, { end() { ended++; } }); assert.equal(ended, 1);
});

test("successful SFTP acquisition clears its deadline and leaves ownership to the caller", async () => {
  let ended = 0;
  const handle = { end() { ended++; } }, h = acquisition((cb) => cb(null, handle));
  const context = await h.ctx.get("A");
  assert.equal(context.sftp, handle); assert.equal(h.timers.size, 0); assert.equal(ended, 0);
  context.sftp.end(); assert.equal(ended, 1);
});
test("callback SFTP open failure without a handle still clears its deadline", async () => {
  const h = acquisition((cb) => cb(new Error("open rejected")));
  await assert.rejects(h.ctx.get("A"), /open rejected/); assert.equal(h.timers.size, 0);
});
