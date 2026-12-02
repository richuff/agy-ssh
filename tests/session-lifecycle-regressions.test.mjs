import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
function harness() {
  const state = { deferred: false, ignoreCancellation: false, started: 0 };
  class Session {
    constructor(id, server, cred) { Object.assign(this, { id, server: server.name, serverConfig: server, cred, state: "connecting" }); }
    async connect() {
      state.started++;
      if (state.deferred) await new Promise((resolve, reject) => { this.ready = resolve; this.cancel = reject; });
      this.state = "connected";
    }
    close() { this.state = "closed"; if (!state.ignoreCancellation) this.cancel?.(new Error("cancelled")); }
  }
  const ctx = vm.createContext({ randomUUID, PersistentSession: Session,
    ensureServers: () => [{ name: "A" }, { name: "B" }], connectionCredential: () => ({ credential: null }),
    readBody: async (req) => req.body, audit() {}, json: (_res, body, status = 200) => ({ body, status }) });
  vm.runInContext(section("class SessionManager {", "const sessionManager =") +
    "const sessionManager = new SessionManager(); this.manager = sessionManager;" +
    'this.route = async function(body,p="/api/connection/status") { const req={body},res={},method="POST"; ' +
    section('    if (p === "/api/sessions/start"', '    if (p === "/api/sessions/send"') +
    section('    if (p === "/api/connection/status"', '    /* ---- 执行命令') + "};", ctx);
  return { ctx, manager: ctx.manager, state };
}
for (const id of ["duplicate", "all", "ALL", null, 42, {}]) {
  test(`custom session ID ${JSON.stringify(id)} is rejected before connecting or reserving aliases`, async () => {
    const h = harness(); const original = await h.manager.createSession("A", { alias: "alpha" });
    const result = await h.ctx.route({ server: "B", alias: "beta", id }, "/api/sessions/start");
    assert.equal(result.status, 400); assert.equal(h.state.started, 1);
    assert.equal(h.manager.get("alpha"), original); assert.equal(h.manager.aliases.has("beta"), false);
    assert.equal(h.manager.sessions.size, 1);
  });
}
test("an existing generated ID cannot be used to replace a connected session", async () => {
  const h = harness(); const a = await h.manager.createSession("A", { alias: "alpha" });
  await assert.rejects(h.manager.createSession("B", { id: a.id, alias: "beta" }), { statusCode: 400, noFallback: true });
  assert.equal(h.manager.get("alpha"), a); assert.equal(a.state, "connected");
});
test("a generated ID collision is rejected before aliases or connections are allocated", async () => {
  const h = harness(); h.ctx.randomUUID = () => "11111111-1111-1111-1111-111111111111";
  const a = await h.manager.createSession("A");
  await assert.rejects(h.manager.createSession("B"), { statusCode: 409, noFallback: true });
  assert.equal(h.manager.get(a.id), a); assert.equal(h.state.started, 1); assert.equal(h.manager.aliases.size, 1);
});
for (const all of [false, true]) {
  for (const lateSuccess of [false, true]) {
    test(`disconnect ${all ? "all" : "A"} cancels connecting defaults (${lateSuccess ? "late success" : "rejection"})`, async () => {
      const h = harness(); const unrelated = await h.manager.getOrCreateSession("B");
      h.state.deferred = true; h.state.ignoreCancellation = lateSuccess;
      const pending = h.manager.getOrCreateSession("A");
      const rejected = assert.rejects(pending, { statusCode: 409, noFallback: true });
      const connecting = [...h.manager.inFlight][0];
      const result = await h.ctx.route({ action: "disconnect", ...(all ? {} : { server: "A" }) });
      assert.equal(result.body.ok, true); assert.equal(result.body.closed, all ? 2 : 1);
      if (lateSuccess) connecting.ready();
      await rejected;
      assert.equal(connecting.state, "closed"); assert.equal(h.manager.serverDefaults.has("A"), false);
      assert.equal(h.manager.pendingDefaults.size, 0); assert.equal(h.manager.inFlight.size, 0);
      assert.equal(h.manager.get(connecting.alias), undefined);
      assert.equal(unrelated.state, all ? "closed" : "connected");
      h.state.deferred = false;
      assert.equal((await h.manager.getOrCreateSession("A")).state, "connected");
    });
  }
}

test("generated IDs are reserved across in-flight connects before session registration", async () => {
  const h = harness(); h.ctx.randomUUID = () => "11111111-1111-1111-1111-111111111111";
  h.state.deferred = true;
  const pending = h.manager.createSession("A");
  const rejected = assert.rejects(pending, { statusCode: 409, noFallback: true });
  await assert.rejects(h.manager.createSession("B"), { statusCode: 409, noFallback: true });
  assert.equal(h.state.started, 1); assert.equal(h.manager.aliases.size, 1);
  await h.manager.close("all"); await rejected;
  assert.equal(h.manager.aliases.size, 0);
});
