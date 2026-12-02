import { readSource } from "./helpers/source.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
const server = readSource(new URL("../sidecars/ssh-panel/server.mjs", import.meta.url));
function section(src, from, to) {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a);
  return src.slice(a, b);
}
for (const direction of ["upload", "download"]) {
  for (const failure of ["invalid-path", "sync", "callback", "success"]) {
    test(`SFTP ${direction}: ${failure} validates paths and releases subsystem`, async () => {
      let opened = 0, ended = 0;
      const sftp = { end() { ended++; } };
      sftp[direction === "upload" ? "fastPut" : "fastGet"] = (_a, _b, cb) => {
        if (failure === "sync") throw new Error("sync failure");
        cb(failure === "callback" ? new Error("callback failure") : null);
      };
      const ctx = vm.createContext({ readBody: async () => ({ server: "A", localPath: failure === "invalid-path" ? {} : "/local", remotePath: "/remote" }),
        getSftpContext: async () => { opened++; return { sftp }; }, audit() {},
        json: (_res, body, status = 200) => ({ body, status }) });
      vm.runInContext('this.route = async function(req,res) { const p = "/api/sftp/' + direction + '", method = "POST"; try {' +
        section(server, '    if (p === "/api/sftp/upload"', '    /* ---- known_hosts') +
        '} catch(e) { return json(res,{ok:false,error:e.message},500); } };', ctx);
      const result = await ctx.route({}, {});
      assert.equal(result.status, failure === "invalid-path" ? 400 : failure === "success" ? 200 : 500);
      assert.equal(opened, failure === "invalid-path" ? 0 : 1); assert.equal(ended, opened);
    });
  }
}
