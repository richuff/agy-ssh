import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { randomUUID, createHash, createHmac } from "node:crypto";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b);
}
function harness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-read-fail-"));
  t.after(() => { fs.chmodSync(dir, 0o700); fs.rmSync(dir, { recursive: true, force: true }); });
  const files = { servers: path.join(dir, "servers.json"), creds: path.join(dir, "creds.json"), pins: path.join(dir, "pins.json") };
  const state = { failPins: false, imported: 0 };
  const ctx = vm.createContext({ ...fs, Buffer, path, structuredClone, randomUUID, createHash, createHmac,
    console: { error() {}, warn() {} }, homedir: () => dir,
    SERVERS_FILE: files.servers, CREDS_FILE: files.creds, KNOWN_HOSTS_FILE: files.pins,
    readBody: async (req) => req.body, json: (_res, body, status = 200) => ({ body, status }),
    renameSync(from, to) {
      if (to === files.pins && state.failPins) throw Object.assign(new Error("pin persistence failed"), { code: "EACCES" });
      fs.renameSync(from, to);
    },
    importSSHConfig: () => { state.imported++; return [{ name: "imported", hostname: "host" }]; }, audit() {},
  });
  vm.runInContext(section("function readJson(", "/* ---------------- 首次") +
    section("function ensureServers(", "/* ---------------- 安全") +
    section("let knownHostsCache =", "function execSSHWithSsh2(") +
    'this.servers=ensureServers;this.creds=loadCreds;this.verify=createHostVerifier;this.read=readJson;' +
    'this.reset=async function(host){const req={body:{host,port:22}},res={},p="/api/known-hosts/remove",method="POST";' +
    section('    if (p === "/api/known-hosts/remove"', '\n    return json(res, { error: "not found"') + '};', ctx);
  return { ctx, files, state, dir };
}
for (const raw of ['{"broken":', 'null', '{}', '[null]', '["bad"]']) {
  test(`invalid server configuration ${raw} is not imported over`, (t) => {
    const h = harness(t); fs.writeFileSync(h.files.servers, raw);
    assert.throws(() => h.ctx.servers()); assert.equal(h.state.imported, 0);
    assert.equal(fs.readFileSync(h.files.servers, "utf8"), raw);
  });
  test(`invalid credential configuration ${raw} is not treated as an empty role list`, (t) => {
    const h = harness(t); fs.writeFileSync(h.files.creds, raw);
    assert.throws(() => h.ctx.creds()); assert.equal(fs.readFileSync(h.files.creds, "utf8"), raw);
  });
}
for (const raw of ['{"broken":', 'null', '[]', '{"host:22":123}']) {
  test(`invalid private trust store ${raw} rejects handshake without rewriting it`, (t) => {
    const h = harness(t); fs.writeFileSync(h.files.pins, raw);
    assert.equal(h.ctx.verify("host")(Buffer.from("new-host-key")), false);
    assert.equal(fs.readFileSync(h.files.pins, "utf8"), raw);
  });
}
test("failed first pin write cannot grant trust from an uncommitted cache on retry", (t) => {
  const h = harness(t), key = Buffer.from("new-host-key"); h.state.failPins = true;
  assert.equal(h.ctx.verify("host")(key), false); assert.equal(h.ctx.verify("host")(key), false);
  assert.equal(fs.existsSync(h.files.pins), false);
  h.state.failPins = false; assert.equal(h.ctx.verify("host")(key), true);
  assert.equal(JSON.parse(fs.readFileSync(h.files.pins))["host:22"], createHash("sha256").update(key).digest("base64"));
});
test("missing files retain first-run defaults, import and TOFU", (t) => {
  const h = harness(t); assert.deepEqual(JSON.parse(JSON.stringify(h.ctx.creds())), []);
  assert.equal(h.ctx.servers()[0].name, "imported"); assert.equal(h.state.imported, 1);
  assert.equal(h.ctx.verify("host")(Buffer.from("first-key")), true);
});
test("repairing invalid config permits retry without restarting the process", (t) => {
  const h = harness(t); fs.writeFileSync(h.files.servers, "broken"); assert.throws(() => h.ctx.servers());
  fs.writeFileSync(h.files.servers, '[{"name":"fixed"}]'); assert.equal(h.ctx.servers()[0].name, "fixed");
});
test("real unreadable JSON files are errors, not absent files", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, (t) => {
  const h = harness(t); fs.writeFileSync(h.files.creds, "[]"); fs.chmodSync(h.files.creds, 0);
  assert.throws(() => h.ctx.creds());
  fs.chmodSync(h.files.creds, 0o600); assert.equal(h.ctx.creds().length, 0);
});

test("failed private pin reset does not remove committed trust from the cache", async (t) => {
  const h = harness(t), oldKey = Buffer.from("old-key"), newKey = Buffer.from("new-key");
  const raw = JSON.stringify({ "host:22": createHash("sha256").update(oldKey).digest("base64") });
  fs.writeFileSync(h.files.pins, raw); assert.equal(h.ctx.verify("host")(oldKey), true);
  h.state.failPins = true; await assert.rejects(h.ctx.reset("host"), /pin persistence failed/);
  h.state.failPins = false; assert.equal(h.ctx.verify("host")(newKey), false);
  assert.equal(fs.readFileSync(h.files.pins, "utf8"), raw);
});
test("repairing a corrupt private trust file permits a new verification attempt", (t) => {
  const h = harness(t), key = Buffer.from("known-key"); fs.writeFileSync(h.files.pins, "broken");
  assert.equal(h.ctx.verify("host")(key), false);
  fs.writeFileSync(h.files.pins, JSON.stringify({ "host:22": createHash("sha256").update(key).digest("base64") }));
  assert.equal(h.ctx.verify("host")(key), true);
});
test("corrupt history cannot throw from post-command logging or overwrite the file", (t) => {
  const h = harness(t), file = path.join(h.dir, "history.json"); fs.writeFileSync(file, "broken-history");
  let timers = 0;
  h.ctx.HISTORY_FILE = file; h.ctx.setTimeout = () => { timers++; };
  vm.runInContext(section("let historyCache = null;", "function connectionCredential(") +
    "this.history=readHistory;this.logHistory=pushHistory;", h.ctx);
  assert.throws(() => h.ctx.history());
  assert.doesNotThrow(() => h.ctx.logHistory({ command: "already-completed" }));
  assert.equal(timers, 0); assert.equal(fs.readFileSync(file, "utf8"), "broken-history");
});

test("a dangling server-config symlink is not replaced by first-run import", { skip: process.platform === "win32" }, (t) => {
  const h = harness(t); fs.symlinkSync(path.join(h.dir, "missing-target"), h.files.servers);
  assert.throws(() => h.ctx.servers()); assert.equal(h.state.imported, 0);
  assert.equal(fs.lstatSync(h.files.servers).isSymbolicLink(), true);
});
