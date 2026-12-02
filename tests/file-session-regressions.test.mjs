import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import os from "node:os";
import * as fs from "node:fs";
import { randomUUID, createHmac } from "node:crypto";

const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing production section: ${from}`);
  return source.slice(start, end);
}
const paths = section("function sftpRealpath(", "function sortFileItems(");
function context(extra = {}) {
  return vm.createContext({ Buffer, path, setTimeout, clearTimeout, ...extra });
}
function route(ctx, from, to) {
  vm.runInContext("this.route = async function(req,res,p,method) {" + section(from, to) + "}", ctx);
}
const json = (_res, body, status = 200) => ({ status, body });

for (const input of ["absolute", "home-relative"]) {
  test(`deleting ${input} symlink/../ path removes the intended file, not its lexical neighbor`,
    { skip: process.platform === "win32" }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-parent-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const home = path.join(dir, "home"), outside = path.join(dir, "outside");
    fs.mkdirSync(home); fs.mkdirSync(path.join(outside, "nested"), { recursive: true });
    fs.symlinkSync(path.join(outside, "nested"), path.join(home, "link"));
    const intended = path.join(outside, "victim"), neighbor = path.join(home, "victim");
    fs.writeFileSync(intended, "delete me"); fs.writeFileSync(neighbor, "keep me");
    const requested = input === "absolute" ? home + "/link/../victim" : "~/link/../victim";
    let ended = 0;
    const ctx = context({
      readBody: async () => ({ server: "A", path: requested }), json, audit() {},
      getSftpContext: async () => ({ session: {}, sftp: {
        realpath(p, cb) { fs.realpath.native(p === "." ? home : p, cb); },
        lstat: fs.lstat, unlink: fs.unlink, rmdir: fs.rmdir, end() { ended++; },
      } }),
    });
    vm.runInContext(paths, ctx);
    route(ctx, '    if (p === "/api/files/delete"', '    if ((p === "/api/files/read"');
    const result = await ctx.route({}, {}, "/api/files/delete", "POST");
    assert.equal(result.status, 200);
    assert.equal(result.body.path, intended);
    assert.equal(fs.existsSync(intended), false);
    assert.equal(fs.readFileSync(neighbor, "utf8"), "keep me");
    assert.equal(ended, 1);
  });
}
for (const mode of ["parent-error", "protected", "dot-leaf"]) {
  test(`deletion fails closed on ${mode} and closes SFTP`, async () => {
    let ended = 0;
    const ctx = context({
      readBody: async () => ({ server: "A", path: mode === "dot-leaf" ? "/alias/.." : "/alias/etc" }), json, audit() {},
      getSftpContext: async () => ({ session: {}, sftp: {
        realpath(p, cb) {
          if (p === ".") return cb(null, "/home/test");
          if (mode === "parent-error") return cb(new Error("realpath failed"));
          cb(null, "/");
        },
        lstat() { assert.fail("must reject before inspecting or deleting the target"); },
        end() { ended++; },
      } }),
    });
    vm.runInContext(paths, ctx);
    route(ctx, '    if (p === "/api/files/delete"', '    if ((p === "/api/files/read"');
    const result = await ctx.route({}, {}, "/api/files/delete", "POST");
    assert.equal(result.body.ok, false);
    assert.equal(result.status, mode === "parent-error" ? 500 : 400);
    assert.equal(ended, 1);
  });
}

for (const failure of [
  { noFallback: true, statusCode: 403 }, { noFallback: true, statusCode: 409 },
  { statusCode: 400 }, { explicitSession: true }, { explicitSessionId: true },
]) {
  test(`file listing cannot downgrade ${JSON.stringify(failure)}`, async () => {
    const error = Object.assign(new Error("request rejected"), failure);
    const ctx = context({
      ensureServers: () => [{ name: "A" }], normalizeCredBody: (b) => b,
      getSftpContext: async () => { throw error; },
      execSSH() { assert.fail("security failure must never execute a fallback command"); },
      connectionCredential() { assert.fail("security failure must propagate immediately"); },
    });
    vm.runInContext(section("async function listRemoteFiles(", "function cleanServer(") + "this.list = listRemoteFiles;", ctx);
    await assert.rejects(ctx.list("A", "~", {
      ...(failure.explicitSession ? { session: "session" } : {}),
      ...(failure.explicitSessionId ? { sessionId: "session" } : {}),
    }), (err) => err === error);
  });
}
test("ordinary SFTP subsystem failure still allows directory-list fallback", async () => {
  let fallback = 0;
  const ctx = context({
    ensureServers: () => [{ name: "A" }], normalizeCredBody: (b) => b,
    getSftpContext: async () => { throw new Error("subsystem unavailable"); },
    connectionCredential: () => ({ credential: null }), sessionManager: { serverDefaults: new Map() },
    shQuote: (s) => `'${s}'`, sortFileItems: (items) => items,
    execSSH: async () => { fallback++; return { ok: true, out: "/home/test\n" }; },
  });
  vm.runInContext(section("async function listRemoteFiles(", "function cleanServer(") + "this.list = listRemoteFiles;", ctx);
  assert.equal((await ctx.list("A", "~", {})).ok, true);
  assert.equal(fallback, 1);
});

function download({ length = 8, size = length, regular = true, mode = "ok", bytesPerRead = Infinity } = {}) {
  let closed = 0, readCalls = 0, opened;
  const stats = { size, isFile: () => regular };
  const sftp = {
    open(_p, _flags, cb) {
      opened = cb;
      if (mode === "open-stall") return;
      cb(mode === "open-error" ? new Error("open failed") : null, Buffer.from("handle"));
    },
    fstat(_h, cb) { cb(mode === "stat-error" ? new Error("stat failed") : null, stats); },
    read(_h, buffer, _offset, n, position, cb) {
      readCalls++;
      if (mode === "read-stall") return;
      if (mode === "read-error") return cb(new Error("read failed"));
      const count = Math.min(n, bytesPerRead, Math.max(0, length - position));
      buffer.fill(65, 0, count);
      cb(null, count);
    },
    close(_h, cb) { closed++; cb(null); },
  };
  const ctx = context();
  vm.runInContext(section("function readSftpFileBounded(", "function sortFileItems(") + "this.read = readSftpFileBounded;", ctx);
  return { ctx, sftp, closed: () => closed, reads: () => readCalls,
    deliverLateHandle: () => opened(null, Buffer.from("late-handle")) };
}
for (const length of [0, 7, 8]) {
  test(`bounded download accepts ${length} bytes up to the exact limit`, async () => {
    const h = download({ length });
    const result = await h.ctx.read(h.sftp, "/file", 8, 1000);
    assert.equal(result.length, length);
    assert.equal(h.closed(), 1);
  });
}
test("growing file cannot exceed the limit even when fstat reports zero bytes", async () => {
  const h = download({ length: 1000000, size: 0 });
  await assert.rejects(h.ctx.read(h.sftp, "/file", 8, 1000), (err) => err.statusCode === 413);
  assert.equal(h.reads(), 1);
  assert.equal(h.closed(), 1);
});
for (const options of [{ regular: false }, { size: 9 }]) {
  test(`bounded download rejects ${JSON.stringify(options)} before reading`, async () => {
    const h = download(options);
    await assert.rejects(h.ctx.read(h.sftp, "/file", 8, 1000));
    assert.equal(h.reads(), 0);
    assert.equal(h.closed(), 1);
  });
}
for (const mode of ["open-error", "stat-error", "read-error", "open-stall", "read-stall"]) {
  test(`bounded download cleans up ${mode}`, async () => {
    const h = download({ mode });
    await assert.rejects(h.ctx.read(h.sftp, "/file", 8, 10));
    if (mode === "open-stall") h.deliverLateHandle();
    assert.equal(h.closed(), mode === "open-error" ? 0 : 1);
  });
}
test("download route enforces the actual 10MiB bound and closes the subsystem", async () => {
  const h = download({ length: 10 * 1024 * 1024 + 1, size: 0 });
  let ended = 0;
  h.sftp.end = () => { ended++; };
  Object.assign(h.ctx, {
    readBody: async () => ({ server: "A", path: "/growing-file" }), json, audit() {},
    getSftpContext: async () => ({ session: {}, sftp: h.sftp }), resolveRemotePath: async () => "/growing-file",
  });
  route(h.ctx, '    if ((p === "/api/files/read"', '    /* ---- SFTP 文件上传与下载');
  const result = await h.ctx.route({}, {}, "/api/files/read", "POST");
  assert.equal(result.status, 413);
  assert.equal(result.body.contentBase64, undefined);
  assert.equal(h.closed(), 1);
  assert.equal(ended, 1);
});

function sessions() {
  const state = {
    deferred: false,
    servers: [{ name: "A", hostname: "host", credentialId: "role" }, { name: "Other", hostname: "other", credentialId: "other" }],
    creds: [
      { id: "role", name: "role", username: "old-user", password: "old-password", identityFile: "" },
      { id: "other", name: "other", username: "other-user", password: "other-password", identityFile: "" },
    ],
  };
  class Session {
    constructor(id, server, cred) { Object.assign(this, { id, server: server.name, serverConfig: server, cred, state: "connecting" }); }
    async connect() {
      if (state.deferred) await new Promise((_resolve, reject) => { this.cancel = reject; });
      this.state = "connected";
    }
    close() { this.state = "closed"; this.cancel?.(new Error("session closed")); }
  }
  const ctx = context({
    Date, randomUUID, PersistentSession: Session,
    ensureServers: () => state.servers, loadCreds: () => state.creds,
    saveCreds: (creds) => { state.creds = creds; }, encrypt: (s) => s,
    readBody: async (req) => req.body, json, audit() {},
  });
  vm.runInContext(section("function connectionCredential(", "/* ---------------- 一次性 SSH 执行")
    + section("class SessionManager {", "const sessionManager =")
    + "const sessionManager = new SessionManager(); this.manager = sessionManager;", ctx);
  route(ctx, '    if (p === "/api/credentials" && method === "POST")', '    /* ---- 历史');
  return { ctx, state, manager: ctx.manager, update: (body) => ctx.route({ body }, {}, "/api/credentials", "POST"),
    remove: () => ctx.route({ body: { id: "role" } }, {}, "/api/credentials", "DELETE") };
}
test("rename cancels old-name in-flight connection without losing established sessions", async () => {
  const h = sessions();
  const established = await h.manager.getOrCreateSession("A");
  h.state.deferred = true;
  const pending = h.manager.createSession("A");
  const rejected = assert.rejects(pending, (err) => err.noFallback && err.statusCode === 409);
  h.state.servers[0] = { ...h.state.servers[0], name: "B" };
  h.manager.renameServer("A", h.state.servers[0]);
  await rejected;
  assert.equal(established.server, "B");
  assert.equal(established.state, "connected");
  assert.equal(await h.manager.getOrCreateSession("B"), established);
  assert.equal(h.manager.inFlight.size, 0);
  assert.equal(h.manager.sessions.size, 1);
});
test("rename of a pending default cannot register the old default mapping", async () => {
  const h = sessions(); h.state.deferred = true;
  const pending = h.manager.getOrCreateSession("A");
  const rejected = assert.rejects(pending, (err) => err.noFallback);
  h.state.servers[0] = { ...h.state.servers[0], name: "B" };
  h.manager.renameServer("A", h.state.servers[0]);
  await rejected;
  assert.equal(h.manager.serverDefaults.size, 0);
  assert.equal(h.manager.pendingDefaults.size, 0);
  assert.equal(h.manager.aliases.size, 0);
});
for (const operation of ["update", "delete"]) {
  test(`credential ${operation} closes connected and in-flight sessions, preserving unrelated servers`, async () => {
    const h = sessions();
    const old = await h.manager.getOrCreateSession("A");
    const unrelated = await h.manager.getOrCreateSession("Other");
    h.state.deferred = true;
    const pending = h.manager.createSession("A");
    const rejected = assert.rejects(pending, (err) => err.noFallback && err.statusCode === 409);
    const result = operation === "update"
      ? await h.update({ id: "role", name: "role", username: "new-user", password: "new-password", identityFile: "new-key" })
      : await h.remove();
    assert.equal(result.status, 200);
    await rejected;
    assert.equal(old.state, "closed");
    assert.equal(h.manager.sessions.has(old.id), false);
    assert.equal(unrelated.state, "connected");
    assert.equal(h.manager.inFlight.size, 0);
    h.state.deferred = false;
    if (operation === "update") {
      const fresh = await h.manager.getOrCreateSession("A");
      assert.equal(fresh.cred.username, "new-user");
      assert.equal(fresh.cred.password, "new-password");
      assert.equal(fresh.cred.identityFile, "new-key");
    } else {
      await assert.rejects(h.manager.getOrCreateSession("A"), (err) => err.noFallback);
    }
  });
}
test("credential display-name-only edit leaves authenticated sessions connected", async () => {
  const h = sessions(), old = await h.manager.getOrCreateSession("A");
  await h.update({ id: "role", name: "renamed role" });
  assert.equal(old.state, "connected");
  assert.equal(await h.manager.getOrCreateSession("A"), old);
});

function trust() {
  const ctx = context({ createHmac });
  vm.runInContext(section("function matchKnownHostPattern(", "function createHostVerifier(")
    + "this.remove = removeKnownHostEndpoint;", ctx);
  return ctx.remove;
}
for (const field of ["A,B", "B,A", "A,B,A"]) {
  test(`reset A preserves B and key/comment text in ${field}`, () => {
    assert.equal(trust()(`  ${field}\tssh-ed25519 a2V5 comment`, "A", 22), "  B\tssh-ed25519 a2V5 comment");
  });
}
test("reset removes a sole alias, preserves unrelated ports and policy records", () => {
  const remove = trust();
  assert.equal(remove("A ssh-ed25519 key", "A", 22), null);
  for (const line of ["[A]:2222 ssh-ed25519 key", "*.example ssh-ed25519 key", "@revoked A ssh-ed25519 key", "# comment"]) {
    assert.equal(remove(line, "A", 22), line);
  }
});
test("reset handles hashed endpoint in a shared row without removing other aliases", () => {
  const salt = Buffer.alloc(20, 3);
  const hash = `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update("[A]:2222").digest("base64")}`;
  assert.equal(trust()(`${hash},B ssh-ed25519 key`, "A", 2222), "B ssh-ed25519 key");
});

test("file-list HTTP route preserves a security error's status", async () => {
  const ctx = context({
    readBody: async () => ({ server: "A", path: "~" }), json,
    listRemoteFiles: async () => { throw Object.assign(new Error("host key rejected"), { statusCode: 403, noFallback: true }); },
  });
  route(ctx, '    if ((p === "/api/files"', '    if (p === "/api/files/upload"');
  const result = await ctx.route({}, {}, "/api/files/list", "POST");
  assert.equal(result.status, 403);
  assert.equal(result.body.ok, false);
});

test("short SFTP reads do not retain a full request buffer for every byte", async () => {
  const h = download({ length: 32, bytesPerRead: 1 });
  h.ctx.Buffer = {
    alloc: Buffer.alloc, from: Buffer.from,
    concat(chunks, size) {
      const retained = [...new Set(chunks.map((chunk) => chunk.buffer))]
        .reduce((bytes, backing) => bytes + backing.byteLength, 0);
      assert.ok(retained <= 65536 + Buffer.poolSize, `retained ${retained} bytes for ${size} bytes of data`);
      return Buffer.concat(chunks, size);
    },
  };
  assert.equal((await h.ctx.read(h.sftp, "/file", 65536, 1000)).length, 32);
});

test("trailing slash cannot turn a file path into an unlink after parent resolution", async () => {
  const ctx = context({
    readBody: async () => ({ server: "A", path: "/tmp/file/" }), json, audit() {},
    getSftpContext: async () => ({ session: {}, sftp: {
      realpath(p, cb) { cb(null, p === "." ? "/home/test" : p); },
      lstat(_p, cb) { cb(null, { isDirectory: () => false }); },
      unlink() { assert.fail("must not delete a file requested with a directory suffix"); },
      rmdir() { assert.fail("not a directory"); }, end() {},
    } }),
  });
  vm.runInContext(paths, ctx);
  route(ctx, '    if (p === "/api/files/delete"', '    if ((p === "/api/files/read"');
  assert.equal((await ctx.route({}, {}, "/api/files/delete", "POST")).status, 400);
});

for (const pending of [false, true]) {
  test(`default session rejects a different authentication identity (${pending ? "connecting" : "connected"})`, async () => {
    const h = sessions();
    h.ctx.decrypt = (value) => value || "";
    h.state.servers[0].credentialId = "";
    h.state.deferred = pending;
    const first = h.manager.getOrCreateSession("A", { username: "root", password: "one" });
    const cancelled = pending ? assert.rejects(first, /取消/) : null;
    if (!pending) await first;
    await assert.rejects(h.manager.getOrCreateSession("A", { username: "limited", password: "two" }),
      (err) => err.statusCode === 409 && err.noFallback === true);
    if (pending) { await h.manager.closeByServer("A"); await cancelled; }
    else assert.equal((await h.manager.getOrCreateSession("A", { username: "root", password: "one" })).cred.username, "root");
  });
}
test("session reuse compares decrypted passwords and checks explicit-session authentication", async () => {
  const h = sessions();
  h.state.servers[0].credentialId = "";
  let nonce = 0;
  h.ctx.encrypt = (value) => `${++nonce}:${value}`;
  h.ctx.decrypt = (value) => value?.split(":").slice(1).join(":") || "";
  const opts = { username: "root", password: "secret" };
  const s = await h.manager.getOrCreateSession("A", opts);
  assert.equal(await h.manager.getOrCreateSession("A", opts), s);
  await assert.rejects(h.manager.getOrCreateSession("A", { ...opts, password: "changed" }), { statusCode: 409 });
  await assert.rejects(h.manager.getOrCreateSession("A", { session: s.id, username: "limited" }), { statusCode: 409 });
  assert.equal(await h.manager.getOrCreateSession("A", { session: s.id }), s);
});

test("credential role and key-path changes cannot silently reuse the default session", async () => {
  const h = sessions();
  const s = await h.manager.getOrCreateSession("A");
  h.state.creds.push({ ...h.state.creds[0], id: "duplicate-role" });
  await assert.rejects(h.manager.getOrCreateSession("A", { credentialId: "duplicate-role" }), { statusCode: 409 });
  h.state.creds[0] = { ...h.state.creds[0], identityFile: "/different-key" };
  await assert.rejects(h.manager.getOrCreateSession("A"), { statusCode: 409 });
  assert.equal(h.manager.sessions.get(s.id), s);
});
