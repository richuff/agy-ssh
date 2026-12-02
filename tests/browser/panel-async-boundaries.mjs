// Full-panel delayed-response regression. Optional setup: tests/browser/README.md.
// node tests/browser/panel-async-boundaries.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser(), { browser } = runtime;
async function measure(source) {
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.calls = []; window.pending = [];
    window.fetch = async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : {};
      window.calls.push({ url, body, method: options.method });
      const response = { ok: true, path: body.path || "/work", items: [], logs: [], cursor: "stream:0" };
      if (window.holdPath && url.includes(window.holdPath)) return new Promise((resolve) => window.pending.push((value) => resolve({ json: async () => value })));
      return { json: async () => response };
    };
  });
  source = source.replace('  return "injected";', `
    window.raceTest={panel,out,dlg,sync:syncTerminalLogs,
      prepare(){filesOpen=false;current={name:"A",hostname:"a",user:"u"};servers=[current,{name:"B",hostname:"b",user:"u"}];
        serviceAvailable=true;lastFileServer="A";currentFileDir="/A";filePathInput.value="/A";if(!panel.open)panel.showModal();},
      switchServer(){current=servers[1];lastFileServer="B";currentFileDir="/B";filePathInput.value="/B";},
      start(kind){if(kind==="upload")return uploadFiles([new File(["x"],"file.txt")]);
        if(kind==="mkdir"){promptNewFolder();return saveDialog(new Map([["folder_name","folder"]]));}
        confirmDeleteRemoteItem("/A/file.txt","file.txt");return saveDialog(new Map());},
      cursor(){return lastSyncCursor;}
    };return "injected";`);
  await page.addScriptTag({ content: source });
  const refreshes = {};
  for (const kind of ["upload", "mkdir", "delete"]) {
    await page.evaluate((kind) => { const f=window.raceTest;f.prepare();window.calls=[];window.pending=[];
      window.holdPath=kind==="upload"?"/api/files/upload":kind==="mkdir"?"/api/files/mkdir":"/api/files/delete";
      window.operation=f.start(kind);
    }, kind);
    await page.waitForFunction(() => window.pending.length===1);
    await page.evaluate(async () => {window.raceTest.switchServer();window.pending.shift()({ok:true});await window.operation;});
    refreshes[kind] = await page.evaluate(() => window.calls.filter(c=>c.url.includes('/api/files/list')&&c.body.server==="B").map(c=>({server:c.body.server,path:c.body.path})));
    assert.equal(await page.evaluate(() => window.calls.find(c=>c.url.includes(window.holdPath)).body.server), "A");
    await page.evaluate(() => {window.holdPath=null;if(window.raceTest.dlg.open)window.raceTest.dlg.close();});
  }
  await page.evaluate(async () => {
    const f=window.raceTest;f.prepare();window.holdPath="/api/terminal/logs";window.pending=[];
    window.poll=f.sync(true);
  });
  await page.waitForFunction(() => window.pending.length===1);
  await page.evaluate(async () => {window.raceTest.panel.close();window.pending.shift()({ok:true,logs:[{id:"late",command:"echo late",stdout:"late"}],cursor:"stream:1"});await window.poll;});
  const closed = await page.evaluate(() => ({ rows:window.raceTest.out.querySelectorAll('.as-log-entry').length,cursor:window.raceTest.cursor() }));
  // The discarded page must be retried when the panel is visible/open again.
  await page.evaluate(() => {window.raceTest.panel.showModal();window.poll=window.raceTest.sync();});
  await page.waitForFunction(() => window.pending.length===1);
  await page.evaluate(async () => {window.pending.shift()({ok:true,logs:[{id:"late",command:"echo late",stdout:"late"}],cursor:"stream:1"});await window.poll;});
  assert.equal(await page.locator('.as-log-entry[data-id="late"]').count(),1);
  await page.evaluate(() => {window.poll=window.raceTest.sync();});
  await page.waitForFunction(() => window.pending.length===1);
  await page.evaluate(async () => {window.raceTest.panel.close();window.pending.shift()({ok:true,reset:true,logs:[],cursor:"reset:0"});await window.poll;});
  const closedReset = await page.evaluate(() => ({ rows:window.raceTest.out.querySelectorAll('.as-log-entry').length,cursor:window.raceTest.cursor() }));
  assert.deepEqual(errors,[]);await page.evaluate(()=>window.__agy_ssh_cleanup());await page.close();
  return {refreshes,closed,closedReset};
}
try {
  const baselineRef=process.argv[2]||"7d2fc38";
  const baseline=await measure(execFileSync("git",["show",`${baselineRef}:sidecars/ssh-panel/panel.js`],{encoding:"utf8"}));
  const current=await measure(fs.readFileSync("sidecars/ssh-panel/panel.js","utf8"));
  for(const kind of ["upload","mkdir","delete"]){assert.equal(baseline.refreshes[kind].length,1);assert.equal(baseline.refreshes[kind][0].server,"B");assert.deepEqual(current.refreshes[kind],[]);}
  assert.equal(baseline.closed.rows,1);assert.equal(baseline.closed.cursor,"stream:1");
  assert.equal(current.closed.rows,0);assert.equal(current.closed.cursor,null);
  assert.equal(current.closedReset.rows,1);assert.equal(current.closedReset.cursor,"stream:1");assert.equal(baseline.closedReset.rows,0);
  console.log(JSON.stringify({browser:browser.version(),baselineRef,baseline,current,
    checks:"Delayed upload/mkdir/delete keep their original target and skip wrong-server refresh. Closed-panel log/reset responses do not mutate rows/cursor, and reopening retries retained logs.",
    note:"Synthetic delayed fetch transport with complete panel DOM. This reproduces races and unnecessary directory requests, not real SSH latency, FPS or CPU performance."},null,2));
} finally {await runtime.close();}
