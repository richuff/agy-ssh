// Optional complete-panel Chromium comparison. Setup: tests/browser/README.md.
// node tests/browser/panel-credential-index.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
const { browser } = runtime;
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function measure(source) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.calls = [];
    window.fetch = async (url, options = {}) => {
      window.calls.push({ url, body: options.body ? JSON.parse(options.body) : {} });
      return { json: async () => ({ ok: true, logs: [], cursor: "test:0", commands: [] }) };
    };
  });
  source = source.replace('  return "injected";', `
    window.credentialTest={srvList,search,renderServers,renderServerStates,renderCurrent,
      prepare(){window.credentialIdReads=0;
        credentials=Array.from({length:200},(_,i)=>({get id(){window.credentialIdReads++;return "cred-"+i;},username:"user-"+i}));
        servers=Array.from({length:200},(_,i)=>({name:"node-"+i,hostname:"host-"+i,credentialId:"cred-"+i,user:"fallback",group:i%2?"work":"默认"}));
        current=servers[0];filesOpen=false;serviceAvailable=true;panel.showModal();renderServers();renderCurrent();},
      editUser(value){credentials.find(c=>c.id==="cred-199").username=value;renderServers();renderCurrent();},
      replaceUser(){credentials=[{id:"cred-199",username:"reloaded"}];renderServers();renderCurrent();},
      duplicateUser(){credentials.unshift({id:"cred-199",username:"first"});renderServers();renderCurrent();},
      sessionUser(value){if(value===null)sessionCredentials.delete("node-199");else sessionCredentials.set("node-199",{username:value});renderServers();renderCurrent();},
      allSessions(){servers.forEach(s=>sessionCredentials.set(s.name,{username:"temporary"}));},
      clearCredentials(){credentials=[];sessionCredentials.clear();renderServers();renderCurrent();}
    };
    return "injected";`);
  await page.addScriptTag({ content: source });
  const counts = await page.evaluate(() => {
    const f=window.credentialTest;f.prepare();
    const original=Object.getOwnPropertyDescriptor(Element.prototype,"innerHTML");let writes=0;
    Object.defineProperty(f.srvList,"innerHTML",{get(){return original.get.call(this);},set(value){writes++;original.set.call(this,value);}});
    const row=f.srvList.querySelector('[data-name="node-199"]');row.focus();
    window.credentialIdReads=0;
    for(let i=0;i<100;i++) f.renderServers();
    const plainReads=window.credentialIdReads, plainHtml=f.srvList.innerHTML;
    const focusPreserved=document.activeElement===row;
    window.credentialIdReads=0;f.search.value="user-";
    for(let i=0;i<100;i++) f.renderServers();
    const searchReads=window.credentialIdReads, searchHtml=f.srvList.innerHTML;
    f.search.value="";f.allSessions();window.credentialIdReads=0;f.renderServers();
    const sessionReads=window.credentialIdReads;
    return {plainReads,searchReads,sessionReads,unchangedListWrites:writes,focusPreserved,plainHtml,searchHtml};
  });
  const snapshots = [hash(counts.plainHtml), hash(counts.searchHtml)]; delete counts.plainHtml; delete counts.searchHtml;
  // Exercise real search events; its normalized username match must see edits immediately.
  await page.evaluate(() => { window.credentialTest.clearCredentials(); window.credentialTest.replaceUser(); });
  await page.locator('[data-search]').fill('reloaded@host-199');
  await page.waitForFunction(() => window.credentialTest.srvList.querySelectorAll('[data-name]').length === 1);
  assert.equal(await page.locator('[data-name]').getAttribute('data-name'), 'node-199');
  snapshots.push(hash(await page.locator('[data-srvlist]').innerHTML()));
  // Real row selection/connection test still uses the selected server.
  await page.locator('[data-name="node-199"]').click();
  await page.waitForFunction(() => document.querySelector('[data-name="node-199"] .as-server-state').dataset.state === 'ok');
  assert.equal(await page.locator('[data-address]').textContent(), 'reloaded@host-199:22');
  assert.equal(await page.evaluate(() => window.calls.find(c=>c.url.endsWith('/api/test')).body.server), 'node-199');
  await page.locator('[data-search]').fill('');
  await page.waitForFunction(() => window.credentialTest.srvList.querySelectorAll('[data-name]').length === 200);
  await page.evaluate(() => window.credentialTest.editUser('<img src=x onerror="bad">'));
  assert.equal(await page.locator('[data-address]').textContent(), '<img src=x onerror="bad">@host-199:22');
  assert.equal(await page.locator('[data-name="node-199"] img').count(), 0);
  snapshots.push(hash(await page.locator('[data-srvlist]').innerHTML()));
  await page.evaluate(() => window.credentialTest.duplicateUser());
  assert.equal(await page.locator('[data-address]').textContent(), 'first@host-199:22');
  await page.evaluate(() => window.credentialTest.sessionUser('temporary'));
  assert.equal(await page.locator('[data-address]').textContent(), 'temporary@host-199:22');
  await page.evaluate(() => window.credentialTest.sessionUser(null));
  assert.equal(await page.locator('[data-address]').textContent(), 'first@host-199:22');
  await page.evaluate(() => window.credentialTest.clearCredentials());
  assert.equal(await page.locator('[data-address]').textContent(), 'fallback@host-199:22');
  snapshots.push(hash(await page.locator('[data-srvlist]').innerHTML()));
  await page.evaluate(() => window.__agy_ssh_cleanup()); assert.deepEqual(errors, []);
  await page.close(); return { ...counts, snapshots };
}
try {
  const baselineRef=process.argv[2]||"cab6f31";
  const baseline=await measure(execFileSync("git",["show",`${baselineRef}:sidecars/ssh-panel/panel.js`],{encoding:"utf8"}));
  const current=await measure(fs.readFileSync("sidecars/ssh-panel/panel.js","utf8"));
  assert.equal(baseline.plainReads,2010000);assert.equal(current.plainReads,20000);
  assert.equal(baseline.searchReads,4020000);assert.equal(current.searchReads,20000);
  assert.equal(current.sessionReads,0);assert.equal(baseline.sessionReads,0);
  assert.equal(current.unchangedListWrites,1); // Only the later all-session addresses change the list.
  assert.equal(current.focusPreserved,true);assert.deepEqual(current.snapshots,baseline.snapshots);
  console.log(JSON.stringify({browser:browser.version(),baselineRef,baseline,current,
    checks:"Exact list DOM hashes, unchanged-node focus, real username search events, row selection/connection request, changed/reloaded/duplicate credentials, session override/removal, fallback and literal markup passed.",
    note:"Synthetic 200-server/200-credential fixture with mocked API. Credential-ID getter counts, not elapsed time, memory, CPU or FPS. Each render may allocate a temporary O(credentials) Map; no cross-render/API cache."},null,2));
} finally { await runtime.close(); }
