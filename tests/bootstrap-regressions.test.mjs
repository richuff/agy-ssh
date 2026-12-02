import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
const bootstrap = readSource(new URL("../sidecars/ssh-panel/bootstrap.mjs", import.meta.url));
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function fixture(t, { stubborn = false, childExit = false, missingExecutable = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-supervisor-"));
  fs.writeFileSync(path.join(dir, "bootstrap.mjs"), missingExecutable
    ? bootstrap.replace('console.log("[agy-ssh] bootstrap 启动");', 'Object.defineProperty(process,"execPath",{value:"/definitely-missing-agy-node"});\nconsole.log("[agy-ssh] bootstrap 启动");')
    : bootstrap);
  for (const name of ["server", "main"]) {
    fs.writeFileSync(path.join(dir, name + ".mjs"), `
      process.on('SIGTERM',()=>{${stubborn ? "" : `setTimeout(()=>{console.log('STOPPED ${name}');process.exit(0);},400);`}});
      console.log('READY ${name} '+process.pid);
      ${childExit && name === "main" ? "setTimeout(()=>process.exit(2),500);" : ""}
      setInterval(()=>{},1000);
    `);
  }
  const child = spawn(process.execPath, [path.join(dir, "bootstrap.mjs")], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve, reject) => { child.once("exit", (code, signal) => resolve({ code, signal })); child.once("error", reject); });
  t.after(async () => {
    for (const match of output.matchAll(/READY \w+ (\d+)/g)) { try { process.kill(Number(match[1]), "SIGKILL"); } catch {} }
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  if (!missingExecutable) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error("startup timed out: " + output)); }, 5000);
      const check = () => { if (output.includes("READY server") && output.includes("READY main")) { cleanup(); resolve(); } };
      const cleanup = () => { clearTimeout(timer); child.stdout.removeListener("data", check); };
      child.stdout.on("data", check); check();
    });
  }
  return { child, exited, output: () => output, pids: () => [...output.matchAll(/READY \w+ (\d+)/g)].map((m) => Number(m[1])) };
}
const posix = { skip: process.platform === "win32", timeout: 10000 };
for (const stubborn of [false, true]) {
  test(`bootstrap waits for ${stubborn ? "SIGTERM-ignoring" : "slow graceful"} children to exit`, posix, async (t) => {
    const h = await fixture(t, { stubborn }); h.child.kill("SIGTERM");
    const result = await h.exited;
    assert.equal(result.code, 0, h.output());
    assert.equal(h.pids().length, 2);
    if (!stubborn) {
      assert.match(h.output(), /STOPPED server/);
      assert.match(h.output(), /STOPPED main/);
    }
    for (const pid of h.pids()) assert.equal(alive(pid), false, `child ${pid} survived bootstrap shutdown`);
  });
}
test("one child exiting triggers cleanup of its SIGTERM-ignoring sibling", posix, async (t) => {
  const h = await fixture(t, { stubborn: true, childExit: true }); await h.exited;
  for (const pid of h.pids()) assert.equal(alive(pid), false, `sibling ${pid} survived restart`);
});
test("spawn failure is handled without an unhandled child-process error", { timeout: 10000 }, async (t) => {
  const h = await fixture(t, { missingExecutable: true }); const result = await h.exited;
  assert.equal(result.code, 0, h.output()); assert.doesNotMatch(h.output(), /Unhandled 'error' event/);
  assert.match(h.output(), /ENOENT/);
});

test("repeated shutdown signals do not skip waiting for graceful child exits", posix, async (t) => {
  const h = await fixture(t); h.child.kill("SIGTERM");
  // The parent remains alive while its deliberately slow children are stopping.
  await new Promise((resolve) => setTimeout(resolve, 50)); h.child.kill("SIGTERM");
  const result = await h.exited; assert.equal(result.code, 0);
  assert.match(h.output(), /STOPPED server/); assert.match(h.output(), /STOPPED main/);
  for (const pid of h.pids()) assert.equal(alive(pid), false);
});
