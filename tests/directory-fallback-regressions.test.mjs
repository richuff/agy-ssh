import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const hasShell = process.platform !== "win32" && spawnSync("sh", ["-c", "exit 0"]).status === 0;
function section(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b);
}
function fixture(t, { target = "missing", bsdLs = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-list-fallback-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "current-only"), "keep");
  fs.mkdirSync(path.join(dir, "requested")); fs.writeFileSync(path.join(dir, "requested", "target-only"), "target");
  fs.writeFileSync(path.join(dir, "not-a-directory"), "file");
  let command;
  const run = (cmd) => {
    command = cmd;
    const shim = bsdLs ? 'ls() { case "$*" in *--time-style=*) return 2;; esac; command ls "$@"; }; ' : "";
    const result = spawnSync("sh", ["-c", shim + cmd], { cwd: dir, encoding: "utf8" });
    return { ok: result.status === 0, out: result.stdout, err: result.stderr };
  };
  const ctx = vm.createContext({ ensureServers: () => [{ name: "A" }], normalizeCredBody: (b) => b,
    getSftpContext: async () => { throw new Error("SFTP unavailable"); }, connectionCredential: () => ({ credential: null }),
    sessionManager: { serverDefaults: new Map(), get() {} },
    execSSH: async (_srv, cmd) => run(cmd), shQuote: (s) => "'" + s.replace(/'/g, "'\\''") + "'", sortFileItems: (items) => items,
  });
  vm.runInContext(section("async function listRemoteFiles(", "function cleanServer(") + "this.list=listRemoteFiles;", ctx);
  return { ctx, dir, target: path.join(dir, target), command: () => command };
}
for (const target of ["missing", "not-a-directory"]) {
  test(`failed cd to ${target} cannot return an unrelated current-directory listing`, { skip: !hasShell }, async (t) => {
    const h = fixture(t, { target });
    await assert.rejects(h.ctx.list("A", h.target), /directory|目录|cd:/i);
  });
}
test("normal fallback reports the requested directory and its files", { skip: !hasShell }, async (t) => {
  const h = fixture(t, { target: "requested" }), result = await h.ctx.list("A", h.target);
  assert.equal(result.path, h.target); assert.equal(result.items.some((i) => i.name === "target-only"), true);
  assert.equal(result.items.some((i) => i.name === "current-only"), false);
});
test("ls option retry remains inside the requested directory", { skip: !hasShell }, async (t) => {
  const h = fixture(t, { target: "requested", bsdLs: true }), result = await h.ctx.list("A", h.target);
  assert.equal(result.path, h.target); assert.equal(result.items.some((i) => i.name === "target-only"), true);
});

test("relative directory names beginning with a dash cannot become cd options", { skip: !hasShell }, async (t) => {
  const h = fixture(t); fs.mkdirSync(path.join(h.dir, "-P")); fs.writeFileSync(path.join(h.dir, "-P", "dash-target"), "data");
  const result = await h.ctx.list("A", "-P");
  assert.equal(result.path, path.join(h.dir, "-P")); assert.equal(result.items.some((i) => i.name === "dash-target"), true);
});

test("fallback subshell preserves quoted and whitespace-suffixed directory paths", { skip: !hasShell }, async (t) => {
  const h = fixture(t); const target = path.join(h.dir, "a ' quoted dir ");
  fs.mkdirSync(target); fs.writeFileSync(path.join(target, "listed"), "data");
  const result = await h.ctx.list("A", target);
  assert.equal(result.path, target); assert.equal(result.items.some((i) => i.name === "listed"), true);
});
