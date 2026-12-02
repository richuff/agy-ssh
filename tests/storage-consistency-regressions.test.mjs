import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
const plain = (value) => JSON.parse(JSON.stringify(value));
function harness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-storage-"));
  t.after(() => { fs.chmodSync(dir, 0o700); fs.rmSync(dir, { recursive: true, force: true }); });
  const serversFile = path.join(dir, "servers.json"), credsFile = path.join(dir, "credentials.json");
  const servers = [{ name: "A", hostname: "host", port: 22, user: "user", identityFile: "", group: "group", credentialId: "role" }];
  const creds = [{ id: "role", name: "Role", username: "old", password: "old-password", identityFile: "" }];
  fs.writeFileSync(serversFile, JSON.stringify(servers)); fs.writeFileSync(credsFile, JSON.stringify(creds));
  const state = { fail: () => false, sideEffects: [] };
  const ctx = vm.createContext({ ...fs, randomUUID, structuredClone,
    SERVERS_FILE: serversFile, CREDS_FILE: credsFile,
    renameSync(from, to) {
      if (state.fail(to)) throw Object.assign(new Error("injected disk write failure"), { code: "ENOSPC" });
      fs.renameSync(from, to);
    },
    encrypt: (s) => s, decrypt: (s) => s, readBody: async (req) => req.body,
    importSSHConfig: () => [{ name: "Imported", hostname: "imported" }],
    audit: () => state.sideEffects.push("audit"),
    sessionManager: { closeByServer: () => state.sideEffects.push("close-server"),
      closeByCredential: () => state.sideEffects.push("close-credential"), renameServer: () => state.sideEffects.push("rename") },
    json: (_res, body, status = 200) => ({ body, status }),
  });
  vm.runInContext(section("function readJson(", "/* ---------------- 首次") +
    section("function ensureServers(", "/* ---------------- 安全") +
    section("function cleanServer(", "const API_TOKEN =") +
    'this.route=async function(body,p,method){const req={body},res={};try{' +
    section('    if (p === "/api/servers" && method === "GET")', '    /* ---- 历史') +
    '}catch(e){return json(res,{ok:false,error:e.message},500);}};' +
    'this.readServers=loadServers;this.readCreds=loadCreds;this.saveServers=saveServers;this.saveCreds=saveCreds;', ctx);
  ctx.readServers(); ctx.readCreds();
  const disk = () => ({ servers: JSON.parse(fs.readFileSync(serversFile)), creds: JSON.parse(fs.readFileSync(credsFile)) });
  const cache = () => plain({ servers: ctx.readServers(), creds: ctx.readCreds() });
  return { ctx, dir, serversFile, credsFile, state, disk, cache };
}
for (const [route, method, body] of [
  ["/api/servers", "POST", { name: "B", hostname: "new" }],
  ["/api/servers", "PUT", { name: "A", hostname: "new" }],
  ["/api/servers", "DELETE", { name: "A" }],
  ["/api/servers/import-ssh", "POST", {}],
  ["/api/credentials", "POST", { id: "new", name: "New", username: "new" }],
  ["/api/credentials", "POST", { id: "role", name: "Role", username: "new", password: "new-password" }],
  ["/api/credentials", "DELETE", { id: "role" }],
]) {
  test(`failed ${method} ${route} does not publish changes or invalidate sessions (${body.id || body.name || "import"})`, async (t) => {
    const h = harness(t), before = h.disk(); h.state.fail = () => true;
    const result = await h.ctx.route(body, route, method);
    assert.equal(result.status, 500); assert.deepEqual(h.disk(), before); assert.deepEqual(h.cache(), before);
    assert.deepEqual(h.state.sideEffects, []); assert.equal(fs.readdirSync(h.dir).some((f) => f.endsWith(".tmp")), false);
  });
}
test("read and save snapshots do not expose nested cache references", (t) => {
  const h = harness(t);
  for (const [read, save] of [[h.ctx.readServers, h.ctx.saveServers], [h.ctx.readCreds, h.ctx.saveCreds]]) {
    const value = read(); value[0].nested = { values: ["keep"] }; save(value);
    value[0].nested.values.push("mutate-input");
    const returned = read(); returned[0].nested.values.push("mutate-output");
    assert.deepEqual(plain(read()[0].nested.values), ["keep"]);
  }
  assert.deepEqual(h.cache(), h.disk());
});
for (const store of ["servers", "creds"]) {
  test(`failed direct ${store} save preserves the last committed cache`, (t) => {
    const h = harness(t), before = h.disk(); h.state.fail = () => true;
    assert.throws(() => (store === "servers" ? h.ctx.saveServers : h.ctx.saveCreds)([{ name: "new" }]));
    assert.deepEqual(h.cache(), before); assert.deepEqual(h.disk(), before);
  });
}
const saveLogin = { server: "A", hostname: "host", port: 22, username: "new", password: "secret", id: "ssh-" + "a".repeat(32) };
for (const reused of [false, true]) {
  test(`failed server binding preserves both stores (${reused ? "reuse credential" : "new credential rollback"})`, async (t) => {
    const h = harness(t);
    const servers = h.ctx.readServers(); delete servers[0].credentialId; h.ctx.saveServers(servers);
    if (reused) h.ctx.saveCreds([...h.ctx.readCreds(), { id: "existing", username: "new", password: "secret" }]);
    const before = h.disk(); h.state.fail = (file) => file === h.serversFile;
    const result = await h.ctx.route(saveLogin, "/api/servers/credential", "POST");
    assert.equal(result.status, 500); assert.deepEqual(h.cache(), before); assert.deepEqual(h.disk(), before);
  });
}
test("real EACCES during credential update leaves disk and cache unchanged", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, async (t) => {
  const h = harness(t), before = h.disk(); fs.chmodSync(h.dir, 0o500);
  const result = await h.ctx.route({ id: "role", name: "Role", username: "new" }, "/api/credentials", "POST");
  assert.equal(result.status, 500); assert.match(result.body.error, /EACCES/);
  assert.deepEqual(h.disk(), before); assert.deepEqual(h.cache(), before); assert.deepEqual(h.state.sideEffects, []);
});
test("successful credential update publishes before invalidating sessions", async (t) => {
  const h = harness(t);
  h.ctx.sessionManager.closeByCredential = () => {
    assert.equal(h.ctx.readCreds()[0].username, "new"); assert.deepEqual(h.cache(), h.disk());
    h.state.sideEffects.push("close-credential");
  };
  const result = await h.ctx.route({ id: "role", name: "Role", username: "new" }, "/api/credentials", "POST");
  assert.equal(result.status, 200); assert.deepEqual(h.cache(), h.disk());
  assert.deepEqual(h.state.sideEffects, ["close-credential", "audit"]);
});

test("failed initial credential write never attempts to bind the server", async (t) => {
  const h = harness(t); const servers = h.ctx.readServers(); delete servers[0].credentialId; h.ctx.saveServers(servers);
  const before = h.disk(); h.state.fail = (file) => file === h.credsFile;
  const result = await h.ctx.route(saveLogin, "/api/servers/credential", "POST");
  assert.equal(result.status, 500); assert.deepEqual(h.cache(), before); assert.deepEqual(h.disk(), before);
});
test("failed rollback reports recovery failure and keeps both caches consistent with disk", async (t) => {
  const h = harness(t); const servers = h.ctx.readServers(); delete servers[0].credentialId; h.ctx.saveServers(servers);
  let credsWrites = 0;
  h.state.fail = (file) => file === h.serversFile || (file === h.credsFile && ++credsWrites > 1);
  const result = await h.ctx.route(saveLogin, "/api/servers/credential", "POST");
  assert.equal(result.status, 500); assert.match(result.body.error, /回滚也失败/);
  assert.deepEqual(h.cache(), h.disk()); assert.equal(h.ctx.readServers()[0].credentialId, undefined);
  assert.equal(h.ctx.readCreds().some((c) => c.id === saveLogin.id), true);
  assert.deepEqual(h.state.sideEffects, []);
});
test("successful two-file save publishes the role and server binding", async (t) => {
  const h = harness(t); const servers = h.ctx.readServers(); delete servers[0].credentialId; h.ctx.saveServers(servers);
  const result = await h.ctx.route(saveLogin, "/api/servers/credential", "POST");
  assert.equal(result.status, 200); assert.deepEqual(h.cache(), h.disk());
  assert.equal(h.ctx.readServers()[0].credentialId, saveLogin.id);
  assert.equal(h.ctx.readCreds().find((c) => c.id === saveLogin.id).username, "new");
});
test("successful server edit publishes committed configuration before closing old sessions", async (t) => {
  const h = harness(t);
  h.ctx.sessionManager.closeByServer = () => {
    assert.equal(h.ctx.readServers()[0].hostname, "changed"); assert.deepEqual(h.cache(), h.disk());
    h.state.sideEffects.push("close-server");
  };
  const result = await h.ctx.route({ name: "A", hostname: "changed" }, "/api/servers", "PUT");
  assert.equal(result.status, 200); assert.deepEqual(h.state.sideEffects, ["close-server", "audit"]);
});
