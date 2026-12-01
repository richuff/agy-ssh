import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Isolate each case in a subprocess: an unhandled HTTP listener rejection must
// fail this test, not terminate the test runner. Use the production HTTP boundary
// and JSON responder, with config/session dependencies stubbed to avoid user data.
function runCase(targets, failure = "", authenticated = false) {
  const script = `
    const fs=require('node:fs'),vm=require('node:vm'),http=require('node:http'),net=require('node:net');
    const src=fs.readFileSync('sidecars/ssh-panel/server.mjs','utf8');
    let start=src.indexOf('async function handleHttpRequest(');
    if(start<0) start=src.indexOf('const server = http.createServer(');
    const end=src.indexOf('const PORT =',start);
    const jsonStart=src.indexOf('function json(res,'),jsonEnd=src.indexOf('function readBody(',jsonStart);
    const ctx={http,URL,Buffer,API_TOKEN:'test-token',console:{error(){}},process:{uptime:()=>1},
      ensureServers:()=>[],loadCreds:()=>[],sessionManager:{list:()=>[]}};
    vm.runInNewContext(src.slice(jsonStart,jsonEnd)+'this.respond=json;',ctx);
    let fail=${JSON.stringify(failure)};
    ctx.json=(res,body,status)=>{
      if(fail){const mode=fail;fail='';if(mode==='after-headers')res.writeHead(200);throw new Error('injected responder failure');}
      return ctx.respond(res,body,status);
    };
    vm.runInNewContext(src.slice(start,end)+'this.server=server;',ctx);
    const send=(target)=>new Promise((resolve,reject)=>{
      let text='';const socket=net.connect(ctx.server.address().port,'127.0.0.1',()=>{
        socket.write(target+' HTTP/1.1\\r\\nHost: localhost\\r\\n'+${JSON.stringify(authenticated ? 'X-Agy-Ssh-Token: test-token\r\n' : '')}+'Connection: close\\r\\n\\r\\n');
      });
      socket.setTimeout(1000,()=>socket.destroy(new Error('socket timeout')));
      socket.on('data',chunk=>text+=chunk);socket.on('end',()=>resolve(text));socket.on('error',reject);
    });
    ctx.server.listen(0,'127.0.0.1',async()=>{
      try{const results=[];for(const target of ${JSON.stringify(targets)})results.push(await send(target));console.log(JSON.stringify(results));}
      catch(e){console.error(e);process.exitCode=2;}
      finally{ctx.server.closeAllConnections();ctx.server.close();}
    });
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}
for (const target of ["GET http://[", "GET http://%", "GET http://localhost:bad/"]) {
  test(`malformed request target ${target} returns JSON 400 and does not kill backend`, () => {
    const [bad, healthy] = runCase([target, "GET /api/status"]);
    assert.match(bad, /^HTTP\/1\.1 400 /); assert.match(bad, /application\/json/); assert.match(bad, /"ok":false/);
    assert.match(healthy, /^HTTP\/1\.1 200 /); assert.match(healthy, /"ok":true/);
  });
}
test("a rejected pre-route response gets an outer JSON 500 and later requests still work", () => {
  const [bad, healthy] = runCase(["GET /api/servers", "GET /api/status"], "before-headers");
  assert.match(bad, /^HTTP\/1\.1 500 /); assert.match(bad, /"ok":false/);
  assert.match(healthy, /^HTTP\/1\.1 200 /);
});
test("responder failure after headers destroys only that response, not the process", () => {
  const [, healthy] = runCase(["GET /api/servers", "GET /api/status"], "after-headers");
  assert.match(healthy, /^HTTP\/1\.1 200 /);
});
test("valid unauthorized and unknown routes preserve HTTP 401 behavior", () => {
  for (const response of runCase(["GET /api/servers", "GET /unknown"])) assert.match(response, /^HTTP\/1\.1 401 /);
});
test("CORS preflight remains available without a token", () => {
  assert.match(runCase(["OPTIONS /api/servers"])[0], /^HTTP\/1\.1 204 /);
});

test("authenticated routes still return 200 and 404 after HTTP boundary hardening", () => {
  const [listed, missing] = runCase(["GET /api/servers", "GET /unknown"], "", true);
  assert.match(listed, /^HTTP\/1\.1 200 /);
  assert.match(missing, /^HTTP\/1\.1 404 /);
});
