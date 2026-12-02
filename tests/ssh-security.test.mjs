import { trustStore } from "./helpers/trust-store.mjs";
import { readSource, sourceSection } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createHash, createHmac, randomUUID } from "node:crypto";

const source = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const panel = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));
const section = sourceSection;

// Exercise production helpers/classes/routes without starting the sidecar,
// touching the user's trust stores, or requiring a network SSH server.
function harness({ onConnect = () => {}, systemKeys = "", pins = {}, pathApi = path } = {}) {
  const { files, home, knownHostsFile, pinsFile } = trustStore(systemKeys, pins, pathApi);
  const servers = [{ name: "A", hostname: "old-host", port: 22 }];
  const fallbackHosts = [];
  const timers = new Map();
  const clients = [];
  let timerId = 0;
  class Client extends EventEmitter {
    constructor() { super(); clients.push(this); }
    connect(options) { onConnect(this, options); }
    end() {}
  }
  const ctx = vm.createContext({
    Buffer, Date, path: pathApi, createHash, createHmac, randomUUID,
    process: { env: {} }, ssh2: { Client },
    console: { warn() {}, error() {} },
    homedir: () => home, KNOWN_HOSTS_FILE: pinsFile,
    setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    existsSync: (file) => files.has(file),
    readFileSync: (file) => files.get(file),
    writeFileSync: (file, text) => files.set(file, text),
    readJson: (file, fallback) => files.has(file) ? JSON.parse(files.get(file)) : fallback,
    writeJson: (file, value) => files.set(file, JSON.stringify(value)),
    ensureServers: () => servers,
    connectionCredential: () => ({ credential: null }),
    readBody: async (req) => req.body,
    checkCommand: () => null,
    clampTimeout: () => 30000,
    audit() {}, pushHistory() {}, pushTerminalLog() {},
    json: (_res, body, status = 200) => ({ status, body }),
    execSSH: async (server) => {
      fallbackHosts.push(server.hostname);
      return { ok: true, code: 0, out: "fallback" };
    },
  });
  const code = section(source, "let knownHostsCache =", "function execSSHWithSsh2(")
    + section(source, "class PersistentSession {", "const sessionManager =")
    + "\nconst sessionManager = new SessionManager();\n"
    + "this.manager = sessionManager; this.match = matchKnownHostPattern;\n"
    + "this.route = async function(req, res, p, method) {\n"
    + section(source, '    if (p === "/api/connection/status"', "    /* ---- 执行命令")
    + section(source, '    if (p === "/api/exec" &&', "    /* ---- 批量执行命令")
    + section(source, '    if (p === "/api/known-hosts/remove"', '\n    return json(res, { error: "not found"')
    + "\n};";
  vm.runInContext(code, ctx);
  return {
    ...ctx, files, knownHostsFile, pinsFile, servers, fallbackHosts, timers, clients,
    exec: (body = {}) => ctx.route({ body: { server: "A", command: "true", ...body } }, {}, "/api/exec", "POST"),
    remove: (body) => ctx.route({ body }, {}, "/api/known-hosts/remove", "POST"),
  };
}

for (const cancel of ["edit", "delete", "all"]) {
  test(`in-flight ${cancel} rejects exec without falling back to old host`, async () => {
    let started;
    const ready = new Promise((resolve) => { started = resolve; });
    const h = harness({ onConnect: () => started() });
    const response = h.exec();
    await ready;
    if (cancel === "edit") h.servers[0] = { name: "A", hostname: "new-host", port: 22 };
    if (cancel === "delete") h.servers.length = 0;
    if (cancel === "all") await h.manager.close("all");
    else await h.manager.closeByServer("A");
    const result = await response;
    assert.equal(result.status, 409);
    assert.equal(result.body.ok, false);
    assert.equal(h.fallbackHosts.length, 0);
    assert.equal(h.manager.sessions.size, 0);
    assert.equal(h.manager.inFlight.size, 0);
    assert.equal(h.manager.pendingDefaults.size, 0);
    assert.equal(h.manager.aliases.size, 0);
    assert.equal(h.timers.size, 0);
  });
}

const oldKey = Buffer.from("trusted host public key");
const otherKey = Buffer.from("changed host public key");
const fingerprint = (key) => createHash("sha256").update(key).digest("base64");
for (const event of ["error", "close", "throw", "timeout"]) {
  test(`host-key rejection followed by ${event} cannot downgrade exec`, async () => {
    let started;
    const ready = new Promise((resolve) => { started = resolve; });
    const h = harness({
      pins: { "old-host:22": fingerprint(oldKey) },
      onConnect(client, options) {
        assert.equal(options.hostVerifier(otherKey), false);
        started();
        if (event === "error") client.emit("error", new Error("Host denied (verification failed)"));
        if (event === "close") client.emit("close");
        if (event === "throw") throw new Error("handshake failed");
      },
    });
    const response = h.exec();
    await ready;
    if (event === "timeout") [...h.timers.values()][0]();
    const result = await response;
    assert.equal(result.status, 403);
    assert.match(result.body.error, /Host key verification failed/);
    assert.equal(h.fallbackHosts.length, 0);
    assert.equal(h.timers.size, 0);
  });
}

test("ordinary connection errors retain the existing one-shot fallback", async () => {
  const h = harness({ onConnect: (client) => client.emit("error", new Error("connection refused")) });
  const result = await h.exec();
  assert.equal(result.status, 200);
  assert.deepEqual(h.fallbackHosts, ["old-host"]);
});

test("explicit mismatched session never falls back", async () => {
  const h = harness();
  h.manager.sessions.set("session-B", { server: "B" });
  const result = await h.exec({ session: "session-B" });
  assert.equal(result.status, 400);
  assert.equal(h.fallbackHosts.length, 0);
});

function hashed(target) {
  const salt = Buffer.alloc(20, 1);
  return `|1|${salt.toString("base64")}|${createHmac("sha1", salt).update(target).digest("base64")}`;
}
test("hashed and plaintext known_hosts matching isolates ports", () => {
  const h = harness();
  assert.equal(h.match(hashed("host"), "host", 22), true);
  assert.equal(h.match(hashed("host"), "host", 2222), false);
  assert.equal(h.match(hashed("[host]:2222"), "host", 2222), true);
  assert.equal(h.match("host", "host", 2222), false);
});

for (const port of [undefined, "", null, 0, -1, 65536, 22.5, "bad"]) {
  test(`trust-store deletion rejects invalid/missing port ${JSON.stringify(port)} without changes`, async () => {
    const h = harness({ pins: { "host:22": "pin" } });
    const before = [...h.files];
    const result = await h.remove({ host: "host", port });
    assert.equal(result.status, 400);
    assert.deepEqual([...h.files], before);
  });
}

for (const port of [22, 2222]) {
  test(`delete port ${port} from both stores, preserve other ports and back up system file`, async () => {
    const systemKeys = `# comment\n${hashed("host")} ssh-ed25519 key22\n${hashed("[host]:2222")} ssh-ed25519 key2222\n[host]:2222 ssh-ed25519 other2222\nother-host ssh-ed25519 unrelated\n`;
    const h = harness({ systemKeys, pins: { "host:22": "fp22", "host:2222": "fp2222", "other-host:22": "other" } });
    const result = await h.remove({ host: "host", port });
    assert.equal(result.status, 200);
    assert.equal(result.body.removedStore, 1);
    assert.equal(result.body.removedSys, port === 22 ? 1 : 2);
    const pins = JSON.parse(h.files.get(h.pinsFile));
    assert.equal(pins[`host:${port}`], undefined);
    assert.ok(pins[`host:${port === 22 ? 2222 : 22}`]);
    assert.equal(h.files.get(h.knownHostsFile + ".agy-ssh.bak"), systemKeys);
    assert.match(h.files.get(h.knownHostsFile), /other-host/);
    // Exercise the in-memory store too: the endpoint has already been removed.
    assert.equal((await h.remove({ host: "host", port })).body.removedStore, 0);
  });
}

for (const port of [undefined, 2222]) {
  test(`panel sends effective port ${port ?? 22} when resetting a host key`, async () => {
    let body;
    const ctx = {
      current: { name: "A", hostname: "host", port }, activity: "",
      connectionResults: new Map([["A", { hostKeyChanged: true }]]),
      request: async (_url, opts) => { body = opts.body; return {}; },
      renderControls() {}, renderServerStates() {}, log() {},
    };
    vm.runInNewContext(section(panel, "  async function updateHostKey()", "  async function refresh()") + "this.update = updateHostKey;", ctx);
    await ctx.update();
    assert.equal(body.host, "host");
    assert.equal(body.port, port ?? 22);
  });
}

test("host reset preserves unrelated aliases, pins, and comments on a shared system row", async () => {
  const h = harness({
    systemKeys: "  host,alias\tssh-ed25519 a2V5 original comment\n",
    pins: { "host:22": "host-pin", "alias:22": "alias-pin" },
  });
  const result = await h.remove({ host: "host", port: 22 });
  assert.equal(result.status, 200);
  assert.equal(result.body.removedSys, 1);
  assert.equal(h.files.get(h.knownHostsFile), "  alias\tssh-ed25519 a2V5 original comment\n");
  assert.equal(JSON.parse(h.files.get(h.pinsFile))["alias:22"], "alias-pin");
  assert.match(h.files.get(h.knownHostsFile + ".agy-ssh.bak"), /host,alias/);
});

for (const all of [false, true]) {
  test(`disconnect ${all ? "all" : "server"} cancels a real PersistentSession connect without exec fallback`, async () => {
    let started;
    const connecting = new Promise((resolve) => { started = resolve; });
    const h = harness({ onConnect: () => started() });
    const pending = h.exec();
    await connecting;
    const disconnected = await h.route({ body: { action: "disconnect", ...(all ? {} : { server: "A" }) } }, {}, "/api/connection/status", "POST");
    assert.equal(disconnected.body.closed, 1);
    const result = await pending;
    assert.equal(result.status, 409);
    assert.equal(result.body.ok, false);
    assert.equal(h.fallbackHosts.length, 0);
    assert.equal(h.manager.sessions.size, 0);
    assert.equal(h.manager.inFlight.size, 0);
    assert.equal(h.manager.pendingDefaults.size, 0);
    assert.equal(h.manager.aliases.size, 0);
  });
}

for (const [dialect, pathApi] of [["POSIX", path.posix], ["Win32", path.win32]]) {
  test(`host reset fixture uses consistent ${dialect} paths`, async () => {
    const h = harness({ pathApi, systemKeys: "host ssh-ed25519 key\n", pins: { "host:22": "pin" } });
    const result = await h.remove({ host: "host", port: 22 });
    assert.equal(result.body.removedSys, 1); assert.equal(result.body.removedStore, 1);
    assert.equal(h.files.get(h.knownHostsFile + ".agy-ssh.bak"), "host ssh-ed25519 key\n");
    assert.equal(h.files.get(h.knownHostsFile), "");
  });
}
