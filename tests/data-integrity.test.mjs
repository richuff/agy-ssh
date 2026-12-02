import { trustStore } from "./helpers/trust-store.mjs";
import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import os from "node:os";
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, existsSync, lstat, unlink, rmdir, realpath } from "node:fs";
import { EventEmitter } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { createHash, createHmac, randomUUID } from "node:crypto";

const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const mcpPath = new URL("../mcp-server.mjs", import.meta.url);
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing production section: ${from}`);
  return source.slice(start, end);
}
const quiet = { warn() {}, error() {} };
function verifier(systemKeys, pins = {}, pathApi = path) {
  const { files, home, knownHostsFile, pinsFile } = trustStore(systemKeys, pins, pathApi);
  const ctx = vm.createContext({
    Buffer, path: pathApi, createHash, createHmac, console: quiet,
    homedir: () => home, KNOWN_HOSTS_FILE: pinsFile,
    existsSync: (file) => files.has(file), readFileSync: (file) => files.get(file),
    readJson: (file, fallback) => files.has(file) ? JSON.parse(files.get(file)) : fallback,
    writeJson: (file, value) => files.set(file, JSON.stringify(value)),
  });
  vm.runInContext(section("let knownHostsCache =", "function execSSHWithSsh2(")
    + "this.verify = createHostVerifier; this.match = matchKnownHostPattern;", ctx);
  return { ...ctx, files, knownHostsFile, pinsFile };
}
const key = Buffer.from("host public key");
const keyBase64 = key.toString("base64");
const pin = createHash("sha256").update(key).digest("base64");
function hashed(host) {
  const salt = Buffer.alloc(20, 2);
  return `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update(host).digest("base64")}`;
}
for (const pattern of ["host", "*", "*.example", hashed("host")]) {
  for (const cached of [false, true]) {
    test(`revoked ${pattern} overrides ${cached ? "private pin" : "TOFU"} and ordinary trust`, () => {
      const host = pattern === "*.example" ? "host.example" : "host";
      const h = verifier(`host ssh-ed25519 ${keyBase64}\n@revoked ${pattern} ssh-ed25519 ${keyBase64}\n`,
        cached ? { [`${host}:22`]: pin } : {});
      const before = h.files.get(h.pinsFile);
      assert.equal(h.verify(host, 22)(key), false);
      assert.equal(h.files.get(h.pinsFile), before);
    });
  }
}
test("a newly added revocation overrides an already-loaded cache", () => {
  const h = verifier("");
  const verify = h.verify("host", 22);
  assert.equal(verify(key), true);
  h.files.set(h.knownHostsFile, `@revoked host ssh-ed25519 ${keyBase64}\n`);
  assert.equal(verify(key), false);
});
test("revocations respect host, key, port, and negated patterns", () => {
  assert.equal(verifier(`@revoked other-host ssh-ed25519 ${keyBase64}\n`).verify("host")(key), true);
  assert.equal(verifier(`@revoked host ssh-ed25519 b3RoZXI=\n`).verify("host")(key), true);
  assert.equal(verifier(`@revoked host ssh-ed25519 ${keyBase64}\n`).verify("host", 2222)(key), true);
  assert.equal(verifier(`@revoked *,!host ssh-ed25519 ${keyBase64}\n`).verify("host")(key), true);
  assert.equal(verifier(`@revoked [host]:2222 ssh-ed25519 ${keyBase64}\n`).verify("host", 2222)(key), false);
});

// Real POSIX shell processes behind a minimal ssh2 transport shim. This exercises
// the production shell wrapper, stream listeners, queue, and completion parser.
const hasShell = process.platform !== "win32" && spawnSync("sh", ["-c", "exit 0"]).status === 0;
async function shellSession(t, { splitBytes = false, stderrDelay = 0 } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agy-中文-"));
  const children = [];
  const pendingTimers = new Set();
  class Client extends EventEmitter {
    connect() { queueMicrotask(() => this.emit("ready")); }
    shell(_pty, cb) {
      const child = this.child = spawn("sh", [], { cwd: dir, stdio: "pipe" });
      children.push(child);
      const stream = this.stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      stream.write = (data) => child.stdin.write(data);
      stream.end = () => child.stdin.end();
      stream.close = () => child.kill();
      child.stdin.on("error", () => {});
      const deliver = (target, data) => {
        if (splitBytes) for (const byte of data) target.emit("data", Buffer.from([byte]));
        else target.emit("data", data);
      };
      child.stdout.on("data", (data) => deliver(stream, data));
      child.stderr.on("data", (data) => {
        if (!stderrDelay) return deliver(stream.stderr, data);
        const timer = setTimeout(() => { pendingTimers.delete(timer); deliver(stream.stderr, data); }, stderrDelay);
        pendingTimers.add(timer);
      });
      child.on("close", () => { stream.emit("close"); this.emit("close"); });
      cb(null, stream);
    }
    end() { this.child?.kill(); }
  }
  const ctx = vm.createContext({
    Buffer, StringDecoder, Date, randomUUID, setTimeout, clearTimeout,
    process: { env: {} }, ssh2: { Client }, createHostVerifier: () => () => true,
  });
  vm.runInContext(section("const MAX_STREAM_BUF_CHARS =", "function audit(")
    + section("class PersistentSession {", "class SessionManager {")
    + "this.Session = PersistentSession;", ctx);
  const session = new ctx.Session("test", { name: "host" }, null, "test");
  t.after(async () => {
    session.close();
    const exits = children.map((child) => child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve() : new Promise((resolve) => child.once("close", resolve)));
    for (const child of children) child.kill();
    await Promise.all(exits);
    for (const timer of pendingTimers) clearTimeout(timer);
    rmSync(dir, { recursive: true, force: true });
  });
  await session.connect();
  return { session, dir };
}
const shellOptions = { skip: !hasShell, timeout: 10000 };
test("persistent stdout/stderr and initialization cwd decode UTF-8 split at every byte", shellOptions, async (t) => {
  const { session, dir } = await shellSession(t, { splitBytes: true });
  assert.equal(session.cwd, dir);
  const result = await session.run("printf '中文😀'; printf '错误🚫' >&2", 2000);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "中文😀");
  assert.equal(result.stderr, "错误🚫");
});
test("stderr delayed beyond 50ms stays with its original queued command", shellOptions, async (t) => {
  const { session } = await shellSession(t, { stderrDelay: 140 });
  const [first, second] = await Promise.all([
    session.run("printf first; printf failure >&2", 2000),
    session.run("printf second; printf next-error >&2", 2000),
  ]);
  assert.equal(first.stdout, "first");
  assert.equal(first.stderr, "failure");
  assert.equal(second.stdout, "second");
  assert.equal(second.stderr, "next-error");
});
test("persistent stderr redirection does not suppress control markers or lose shell state", shellOptions, async (t) => {
  const { session } = await shellSession(t);
  const first = await session.run("export KEPT=state; exec 2>/dev/null; printf ignored >&2; printf first", 2000);
  assert.equal(first.code, 0);
  assert.equal(first.stderr, "");
  assert.equal((await session.run("printf '%s' \"$KEPT\"", 2000)).stdout, "state");
});
test("persistent stdout redirection cannot redirect control markers into user files", shellOptions, async (t) => {
  const { session, dir } = await shellSession(t);
  const result = await session.run("exec > redirected.txt; printf saved; printf err >&2", 2000);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "err");
  assert.equal(readFileSync(path.join(dir, "redirected.txt"), "utf8"), "saved");
});
test("closing a reserved descriptor times out and reconnects before the next command", shellOptions, async (t) => {
  const { session } = await shellSession(t);
  const [first, second] = await Promise.all([
    session.run("exec 9>&-; printf first", 100), session.run("printf recovered", 2000),
  ]);
  assert.equal(first.code, -1);
  assert.equal(second.code, 0);
  assert.equal(second.stdout, "recovered");
});
test("one-shot ssh2 decodes split UTF-8 on both streams", async () => {
  class Client extends EventEmitter {
    connect() { this.emit("ready"); }
    exec(_command, cb) {
      const stream = new EventEmitter();
      stream.stderr = new EventEmitter();
      stream.stderr.setEncoding = () => stream.stderr;
      cb(null, stream);
      for (const byte of Buffer.from("中文😀")) stream.emit("data", Buffer.from([byte]));
      for (const byte of Buffer.from("错误🚫")) stream.stderr.emit("data", Buffer.from([byte]));
      stream.emit("close", 0);
    }
    end() {}
  }
  const ctx = vm.createContext({
    Buffer, StringDecoder, setTimeout, clearTimeout, ssh2: { Client }, createHostVerifier: () => () => true,
  });
  vm.runInContext(section("const MAX_STREAM_BUF_CHARS =", "function audit(")
    + section("function execSSHWithSsh2(", "function execSSHSpawn(")
    + "this.exec = execSSHWithSsh2;", ctx);
  const result = await ctx.exec({}, "ignored", 2000);
  assert.equal(result.out, "中文😀");
  assert.equal(result.err, "错误🚫");
});

async function mcp(t) {
  const child = spawn(process.execPath, [fileURLToPath(mcpPath)], { stdio: "pipe" });
  let output = "", stderr = "";
  const messages = [];
  const waiters = [];
  child.stderr.on("data", (d) => { stderr += d; });
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    output += chunk;
    while (output.includes("\n")) {
      const nl = output.indexOf("\n");
      messages.push(JSON.parse(output.slice(0, nl)));
      output = output.slice(nl + 1);
      waiters.splice(0).forEach((resolve) => resolve());
    }
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = new Promise((resolve) => child.once("close", resolve));
      child.kill(); await exit;
    }
  });
  return {
    child,
    async results(count) {
      while (messages.length < count) await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`MCP response timeout: ${JSON.stringify(messages)} ${stderr}`)), 2000);
        waiters.push(() => { clearTimeout(timer); resolve(); });
      });
      return messages;
    },
  };
}
function frame(message) {
  const body = Buffer.from(JSON.stringify(message));
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
}
const ping = (id) => ({ jsonrpc: "2.0", id, method: "ping", params: { label: "中文😀" } });
test("MCP Content-Length frames use UTF-8 byte lengths and preserve following frames", { timeout: 5000 }, async (t) => {
  const h = await mcp(t);
  h.child.stdin.write(Buffer.concat([frame(ping(1)), frame(ping(2))]));
  assert.deepEqual((await h.results(2)).map((m) => m.id), [1, 2]);
});
test("MCP accepts fragmented headers, multibyte bodies, and mixed newline messages", { timeout: 5000 }, async (t) => {
  const h = await mcp(t);
  const bytes = frame(ping(1));
  for (let i = 0; i < bytes.length; i += 3) {
    h.child.stdin.write(bytes.subarray(i, i + 3));
    await new Promise((resolve) => setImmediate(resolve));
  }
  h.child.stdin.write(JSON.stringify(ping(2)) + "\n" + JSON.stringify(ping(3)) + "\n");
  assert.deepEqual((await h.results(3)).map((m) => m.id), [1, 2, 3]);
});

for (const target of ["file", "directory", "missing", "regular-file", "regular-directory"]) {
  const isLink = !target.startsWith("regular-");
  test(`file deletion handles ${isLink ? "symlink to " : ""}${target} without deleting link targets`,
    { skip: process.platform === "win32" }, async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "agy-delete-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const destination = path.join(dir, "destination");
    if (target.includes("directory")) mkdirSync(destination);
    else if (target !== "missing") writeFileSync(destination, "keep me");
    const selected = isLink ? path.join(dir, "link") : destination;
    if (isLink) symlinkSync(destination, selected);
    const calls = [];
    // Use actual local filesystem semantics behind the SFTP method interface.
    const sftp = {
      end() {},
      realpath(remote, cb) { realpath.native(remote === "." ? dir : remote, cb); },
      lstat(remote, cb) { calls.push("lstat"); lstat(remote, cb); },
      stat() { assert.fail("stat follows the symlink"); },
      unlink(remote, cb) { calls.push("unlink"); unlink(remote, cb); },
      rmdir(remote, cb) { calls.push("rmdir"); rmdir(remote, cb); },
    };
    const ctx = vm.createContext({
      path, readBody: async () => ({ server: "host", path: selected }),
      getSftpContext: async () => ({ session: {}, sftp }),
      sftpRealpath: async () => dir, resolveRemotePath: async () => selected,
      audit() {}, json: (_res, body, status = 200) => ({ status, body }),
    });
    vm.runInContext(section("function sftpRealpathStrict(", "async function resolveDeletionTarget(")
      + section("async function resolveDeletionTarget(", "function readSftpFileBounded(")
      + "this.route = async function(req,res,p,method) {"
      + section('    if (p === "/api/files/delete"', '    if ((p === "/api/files/read"') + "}", ctx);
    const result = await ctx.route({}, {}, "/api/files/delete", "POST");
    assert.equal(result.status, 200);
    assert.equal(result.body.ok, true);
    assert.deepEqual(calls, ["lstat", target === "regular-directory" ? "rmdir" : "unlink"]);
    if (isLink && target !== "missing") assert.equal(existsSync(destination), true);
    assert.equal(existsSync(selected), false);
  });
}

test("directory fallback does not change the persistent terminal working directory", shellOptions, async (t) => {
  const { session, dir } = await shellSession(t);
  const target = path.join(dir, "browse-only"); mkdirSync(target); writeFileSync(path.join(target, "listed-file"), "data");
  const ctx = vm.createContext({ ensureServers: () => [{ name: "host" }], normalizeCredBody: (b) => b,
    getSftpContext: async () => { throw new Error("SFTP unavailable"); }, connectionCredential: () => ({ credential: null }),
    sessionManager: { serverDefaults: new Map([["host", "test"]]), get: () => session },
    shQuote: (s) => "'" + s.replace(/'/g, "'\\''") + "'", sortFileItems: (items) => items });
  vm.runInContext(section("async function listRemoteFiles(", "function cleanServer(") + "this.list=listRemoteFiles;", ctx);
  const result = await ctx.list("host", target);
  assert.equal(result.path, target); assert.equal(result.items.some((i) => i.name === "listed-file"), true);
  assert.equal((await session.run("pwd", 2000)).stdout, dir);
  assert.equal(session.cwd, dir);
});

for (const [dialect, pathApi] of [["POSIX", path.posix], ["Win32", path.win32]]) {
  test(`revocation fixture reads and enforces ${dialect} known_hosts paths`, () => {
    const h = verifier(`@revoked host ssh-ed25519 ${keyBase64}\n`, { "host:22": pin }, pathApi);
    const before = h.files.get(h.pinsFile);
    assert.equal(h.verify("host", 22)(key), false); assert.equal(h.files.get(h.pinsFile), before);
  });
}
