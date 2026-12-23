import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { readSource } from "./helpers/source.mjs";

const serverSrc = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
const panelSrc = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));

function slice(src, from, to) {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `Missing slice bounds: ${from} .. ${to}`);
  return src.slice(a, b);
}

test("GET /api/ssh/keys returns only private key filenames sorted with id_ed25519 first", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ssh-keys-test-"));
  const sshDir = path.join(tmpHome, ".ssh");
  fs.mkdirSync(sshDir, { recursive: true });
  for (const name of [
    "config",
    "known_hosts",
    "known_hosts.old",
    "authorized_keys",
    "id_rsa",
    "id_rsa.pub",
    "id_ed25519",
    "id_ed25519.pub",
    "custom_deploy",
    "custom_deploy.pub",
    "notes.txt",
    "backup.pem.bak",
  ]) {
    fs.writeFileSync(path.join(sshDir, name), "fixture");
  }
  fs.mkdirSync(path.join(sshDir, "id_dir"));

  try {
    const handlerSlice = slice(serverSrc, 'if (p === "/api/ssh/keys" && method === "GET")', '/* ---- 凭据 CRUD ---- */');
    let result = null;
    const ctx = vm.createContext({
      p: "/api/ssh/keys",
      method: "GET",
      res: {},
      path,
      homedir: () => tmpHome,
      existsSync: fs.existsSync,
      readdirSync: fs.readdirSync,
      lstatSync: fs.lstatSync,
      json: (_res, obj) => { result = obj; },
    });
    vm.runInContext(`(() => {\n${handlerSlice}\n})();`, ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      ok: true,
      keys: ["~/.ssh/id_ed25519", "~/.ssh/id_rsa", "~/.ssh/custom_deploy"],
    });
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("server dialog exposes password, key, and system SSH auth modes with local key picker", () => {
  const dlg = slice(panelSrc, "function showServerDialog(", "function showCredentialDialog(");
  assert.ok(dlg.includes('data-auth-mode="password"'));
  assert.ok(dlg.includes('data-auth-mode="key"'));
  assert.ok(dlg.includes('data-auth-mode="system"'));
  assert.ok(dlg.includes('name="identityFile"'));
  assert.ok(dlg.includes("data-local-key-pills"));
  assert.ok(dlg.includes("data-key-choice"));
  assert.ok(dlg.includes('identityFile !== (server.identityFile || "")'));
  assert.ok(dlg.includes("wireRadioGroupKeys"));
});

test("credential dialog supports creating and editing both password and SSH key credentials", () => {
  const dlg = slice(panelSrc, "function showCredentialDialog(", "function showCredentials(");
  assert.ok(dlg.includes('data-cred-type="password"'));
  assert.ok(dlg.includes('data-cred-type="key"'));
  assert.ok(dlg.includes('name="identityFile"'));
  assert.ok(dlg.includes("data-cred-key-pills"));
  assert.ok(dlg.includes("body.password = \"\""));
});

test("execSSHSpawn expands Windows and POSIX home prefixes for -i identity files", () => {
  assert.ok(serverSrc.includes('identity.replace(/^~[\\\\/]/, homedir() + path.sep)'));
});
