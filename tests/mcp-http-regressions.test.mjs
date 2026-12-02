import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import http from "node:http";
const mcp = readSource(new URL("../mcp-server.mjs", import.meta.url));
function section(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return src.slice(a, b);
}
for (const mode of ["unicode", "abort", "stall", "trickle", "oversize", "invalid-json"]) {
  test(`MCP HTTP response handles ${mode}`, async (t) => {
    const backend = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      if (mode === "unicode") {
        const bytes = Buffer.from(JSON.stringify({ ok: true, stdout: "中文😀" }));
        const i = bytes.indexOf(Buffer.from("中")) + 1;
        res.write(bytes.subarray(0, i)); setTimeout(() => res.end(bytes.subarray(i)), 10);
      } else if (mode === "abort") { res.write('{"ok":'); setTimeout(() => res.destroy(), 10); }
      else if (mode === "stall") { res.write("{"); }
      else if (mode === "trickle") {
        res.write("{"); const timer = setInterval(() => res.write(" "), 5); res.on("close", () => clearInterval(timer));
      } else if (mode === "oversize") { res.end("x".repeat(33 * 1024 * 1024)); }
      else res.end("not JSON");
    });
    await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
    t.after(() => { backend.closeAllConnections(); backend.close(); });
    const ctx = vm.createContext({ http, Buffer, setTimeout, clearTimeout,
      getApiConfig: () => ({ port: backend.address().port, token: "" }) });
    vm.runInContext(section(mcp, "function apiRequest(", "// 读取工具模式") + "this.api = apiRequest;", ctx);
    if (mode === "unicode") assert.equal((await ctx.api("GET", "/")).stdout, "中文😀");
    else if (mode === "invalid-json") assert.equal((await ctx.api("GET", "/")).ok, false);
    else await assert.rejects(ctx.api("GET", "/", null, ["stall", "trickle"].includes(mode) ? 60 : 3000),
      /断开|未完成|失败|超时|32 MiB/);
  });
}

test("MCP HTTP connection refusal rejects instead of leaking its deadline timer", async () => {
  const backend = http.createServer();
  await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
  const port = backend.address().port;
  await new Promise((resolve) => backend.close(resolve));
  let activeTimers = 0;
  const ctx = vm.createContext({ http, Buffer, getApiConfig: () => ({ port, token: "" }),
    setTimeout(fn, ms) { activeTimers++; return setTimeout(fn, ms); },
    clearTimeout(timer) { if (timer) activeTimers--; clearTimeout(timer); } });
  vm.runInContext(section(mcp, "function apiRequest(", "// 读取工具模式") + "this.api = apiRequest;", ctx);
  await assert.rejects(ctx.api("GET", "/"), /无法连接/);
  assert.equal(activeTimers, 0);
});
