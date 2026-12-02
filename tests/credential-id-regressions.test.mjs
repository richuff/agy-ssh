import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import http from "node:http";
const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(from, to) { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a); return source.slice(a, b); }
const plain = (value) => JSON.parse(JSON.stringify(value));
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agy-cred-id-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "credentials.json"); fs.writeFileSync(file, "[]");
  let nextId = 0; const effects = [], clock = { now: 1000 };
  const ctx = vm.createContext({ ...fs, structuredClone, CREDS_FILE: file, SERVERS_FILE: path.join(directory, "servers.json"),
    Date: class extends Date { static now() { return clock.now; } }, randomUUID: () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`,
    encrypt: (value) => `encrypted:${value}`, decrypt: (value) => value,
    sessionManager: { async closeByCredential(id) { effects.push({ action: "close", id }); } }, audit: (entry) => effects.push(entry),
    readBody: async (req) => req.body, json: (_res, body, status = 200) => ({ body, status }) });
  vm.runInContext(section("function readJson(", "/* ---------------- 首次") +
    'this.route=async function(body,method="POST"){const p="/api/credentials",req={body},res={};try {' +
    section('    if (p === "/api/credentials" && method === "GET")', "    /* ---- 历史") +
    '}catch(e){return json(res,{ok:false,error:e.message},500);}};this.read=loadCreds;this.save=saveCreds;', ctx);
  return { ctx, clock, effects, file, disk: () => JSON.parse(fs.readFileSync(file, "utf8")),
    create: (name, extra = {}) => ctx.route({ name, username: name, password: `${name}-secret`, ...extra }) };
}
test("two creations in the same millisecond preserve both credentials instead of overwriting the first", async (t) => {
  const h = fixture(t); const first = await h.create("alice"), second = await h.create("bob");
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  const stored = h.disk(); assert.equal(stored.length, 2); assert.notEqual(stored[0].id, stored[1].id);
  assert.equal(stored[0].username, "alice"); assert.equal(stored[0].password, "encrypted:alice-secret");
  assert.equal(stored[1].username, "bob"); assert.equal(stored[1].password, "encrypted:bob-secret");
  assert.equal(h.effects.filter((effect) => effect.action === "close").length, 0);
});
test("100 concurrent same-clock creates have unique IDs, persist every account and close no sessions", async (t) => {
  const h = fixture(t), results = await Promise.all(Array.from({ length: 100 }, (_, i) => h.create(`user-${i}`)));
  assert.ok(results.every((result) => result.status === 200)); const stored = h.disk();
  assert.equal(stored.length, 100); assert.equal(new Set(stored.map((item) => item.id)).size, 100);
  assert.deepEqual(stored.map((item) => item.username), Array.from({ length: 100 }, (_, i) => `user-${i}`));
  assert.equal(h.effects.filter((effect) => effect.action === "close").length, 0);
});
test("wall-clock rollback cannot turn a create into an edit", async (t) => {
  const h = fixture(t); await h.create("first"); h.clock.now = 2000; await h.create("second"); h.clock.now = 1000; await h.create("third");
  assert.deepEqual(h.disk().map((item) => item.name), ["first", "second", "third"]);
});
test("a legacy timestamp ID and linked credential remain untouched by an ID-less create", async (t) => {
  const h = fixture(t), legacy = { id: (1000).toString(36), name: "linked", username: "old", password: "original", identityFile: "key" };
  h.ctx.save([legacy]); await h.create("new"); const stored = h.disk();
  assert.equal(stored.length, 2); assert.deepEqual(stored[0], legacy); assert.equal(h.effects.some((effect) => effect.action === "close"), false);
});
test("editing an explicit legacy ID still updates in place and invalidates its sessions", async (t) => {
  const h = fixture(t); h.ctx.save([{ id: "legacy", name: "old", username: "old", password: "encrypted:kept", identityFile: "key" }]);
  const result = await h.ctx.route({ id: "legacy", name: "renamed", username: "new" });
  assert.equal(result.status, 200); assert.deepEqual(h.disk(), [{ id: "legacy", name: "renamed", username: "new", password: "encrypted:kept", identityFile: "key" }]);
  assert.deepEqual(h.effects.filter((effect) => effect.action === "close"), [{ action: "close", id: "legacy" }]);
});
test("explicit creation IDs and name-only edits retain the existing upsert/no-disconnect behavior", async (t) => {
  const h = fixture(t); await h.create("initial", { id: "custom-id" });
  await h.ctx.route({ id: "custom-id", name: "new label" });
  assert.equal(h.disk().length, 1); assert.equal(h.disk()[0].name, "new label"); assert.equal(h.disk()[0].username, "initial");
  assert.equal(h.effects.some((effect) => effect.action === "close"), false);
});
test("an accidental generated-ID collision is rejected without replacing data or invalidating sessions", async (t) => {
  const h = fixture(t); h.ctx.randomUUID = () => "collision";
  await h.create("original"); const before = h.disk(); h.effects.length = 0;
  const result = await h.create("replacement");
  assert.equal(result.status, 409); assert.equal(result.body.ok, false); assert.deepEqual(h.disk(), before);
  assert.deepEqual(plain(h.ctx.read()), before); assert.deepEqual(h.effects, []);
});
test("collision rejection can be retried with fresh entropy without losing the original", async (t) => {
  const h = fixture(t); h.ctx.randomUUID = () => "collision"; await h.create("original");
  assert.equal((await h.create("retry-me")).status, 409); h.ctx.randomUUID = () => "fresh";
  assert.equal((await h.create("retry-me")).status, 200); assert.deepEqual(h.disk().map((entry) => entry.username), ["original", "retry-me"]);
});
test("POST and GET responses expose metadata, never the encrypted or plaintext password", async (t) => {
  const h = fixture(t); const created = await h.create("alice"), listed = await h.ctx.route({}, "GET");
  for (const result of [created, listed]) {
    assert.equal(result.status, 200); assert.equal(result.body.credentials[0].hasPassword, true);
    assert.doesNotMatch(JSON.stringify(result.body), /alice-secret|encrypted:|"password":/);
  }
});
test("missing name rejects ID-less creation without persistence or audit effects", async (t) => {
  const h = fixture(t); const result = await h.ctx.route({ username: "user", password: "secret" });
  assert.equal(result.status, 400); assert.deepEqual(h.disk(), []); assert.deepEqual(h.effects, []);
});
test("delete still addresses one generated credential without touching another", async (t) => {
  const h = fixture(t); await h.create("one"); await h.create("two"); const [one, two] = h.disk();
  await h.ctx.route({ id: one.id }, "DELETE"); assert.deepEqual(h.disk(), [two]);
});
test("real TCP HTTP concurrent creates return separate IDs usable by list/edit/delete", async (t) => {
  const h = fixture(t), server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const result = await h.ctx.route(body, req.method);
    res.writeHead(result.status, { "Content-Type": "application/json" }); res.end(JSON.stringify(result.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/credentials`;
  const send = async (body, method = "POST") => { const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); assert.equal(response.status, 200); return response.json(); };
  const created = await Promise.all(Array.from({ length: 20 }, (_, i) => send({ name: `account-${i}`, username: `user-${i}`, password: `secret-${i}` })));
  assert.ok(created.every((result) => result.ok)); let listed = await (await fetch(url)).json(); assert.equal(listed.credentials.length, 20);
  const first = listed.credentials[0], last = listed.credentials.at(-1); assert.notEqual(first.id, last.id);
  await send({ id: first.id, name: "updated", username: "updated" }); await send({ id: last.id }, "DELETE");
  listed = await (await fetch(url)).json(); assert.equal(listed.credentials.length, 19);
  assert.equal(listed.credentials.find((entry) => entry.id === first.id).username, "updated"); assert.ok(!listed.credentials.some((entry) => entry.id === last.id));
  assert.doesNotMatch(JSON.stringify(listed), /secret-|encrypted:|"password":/);
});
