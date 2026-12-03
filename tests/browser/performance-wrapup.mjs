// Consolidated closing comparison; optional Linux Chromium setup: tests/browser/README.md.
// node tests/browser/performance-wrapup.mjs [baseline-git-ref]
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { launchBrowser } from "./runtime.mjs";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const baselineRef = process.argv[2] || "48c3c5d";
const beforeServer = execFileSync("git", ["show", `${baselineRef}:sidecars/ssh-panel/server.mjs`], { encoding: "utf8" });
const afterServer = fs.readFileSync("sidecars/ssh-panel/server.mjs", "utf8");
let state = 123;
const items = Array.from({ length: 5000 }, (_, i) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return { name: `item${state % 2000}`, type: i % 7 ? "file" : "dir", size: i, id: i }; });
function measureSort(source) {
  const a = source.indexOf("function sortFileItems("), b = source.indexOf("async function listRemoteFiles(", a);
  assert.ok(a >= 0 && b > a); const helper = source.slice(a, b);
  let builds = 0, comparisons = 0;
  const ctx = vm.createContext({ countLegacy() { comparisons++; }, Intl: { Collator: class {
    constructor(locale, options) { builds++; const collator = new Intl.Collator(locale, options); this.compare = (a, b) => { comparisons++; return collator.compare(a, b); }; }
  } } });
  vm.runInContext('const original=String.prototype.localeCompare;String.prototype.localeCompare=function(...args){countLegacy();return original.apply(this,args);};' + helper + 'this.sort=sortFileItems;', ctx);
  // Use VM-created records/strings for the instrumented legacy localeCompare calls.
  ctx.records = JSON.stringify(items);
  const sorted = vm.runInContext('sort(JSON.parse(records))', ctx);
  const counters = { collatorBuilds: builds, nameComparisons: comparisons, legacyLocaleCompareCalls: builds ? 0 : comparisons };
  const raw = vm.createContext({}); vm.runInContext(helper + 'this.sort=sortFileItems;', raw);
  raw.sort([...items]); // Warm up; timings below exclude fixture construction, instrumentation and browser work.
  const samples = [];
  for (let i = 0; i < 7; i++) { const fixture = [...items]; const start = performance.now(); raw.sort(fixture); samples.push(+(performance.now() - start).toFixed(3)); }
  const medianMs = [...samples].sort((a, b) => a - b)[3];
  return { sorted: JSON.parse(JSON.stringify(sorted)), metrics: { ...counters, sortedHash: hash(JSON.stringify(sorted)), diagnosticSortMs: { samples, median: medianMs } } };
}
const baselineSort = measureSort(beforeServer), currentSort = measureSort(afterServer);
assert.deepEqual(currentSort.sorted, baselineSort.sorted); assert.equal(currentSort.metrics.collatorBuilds, 1);
assert.equal(currentSort.metrics.legacyLocaleCompareCalls, 0); assert.ok(baselineSort.metrics.legacyLocaleCompareCalls > 10000);
const runtime = await launchBrowser(), { browser } = runtime;
async function measurePanel(source, sorted) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("http://panel.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<html><head></head><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => { window.addressCalls = 0; window.fetch = async () => ({ json: async () => ({ ok: true, logs: [], cursor: "test:0", commands: [] }) }); });
  source = source.replace('    const hostname = server.hostname || server.name;', '    window.addressCalls++; const hostname = server.hostname || server.name;');
  source = source.replace('  return "injected";', `
    window.wrapTest={root,panel,input,srvList,search,renderControls,renderServers,fileNextBtn,fileListEl,
      prepare(items){servers=Array.from({length:200},(_,i)=>({name:"node-"+i,hostname:"host-"+i,user:"u",group:"work"}));
        current=servers[0];serviceAvailable=true;filesOpen=true;fileExplorer.hidden=false;filesResizer.hidden=false;
        panel.showModal();lastFileServer=current.name;currentFileDir="/work";fileItems=items;renderFileList();
        connectionResults.set(current.name,{state:"ok"});input.value="printf test";renderServers();renderControls();},
      change(online,busy,loading,keyChanged,offer,page,refreshing){serviceAvailable=online;activity=busy?"执行中…":"";filesLoading=loading;filePage=page;refreshBtn.disabled=refreshing;
        connectionResults.set(current.name,{state:keyChanged?"failed":"ok",hostKeyChanged:keyChanged});sessionCredentials.set(current.name,{offerSave:offer});renderControls();},
      snapshot(){return [...root.querySelectorAll("button,input,[data-status],[data-host-key],[data-credential-offer]")].filter(el=>!el.matches("[data-session-add]")).map(el=>({tag:el.tagName,disabled:el.disabled,hidden:el.hidden,state:el.dataset.state,text:el.matches("[data-status]")?el.textContent:undefined}));}
    };
    return "injected";`);
  await page.addScriptTag({ content: source });
  await page.evaluate((items) => window.wrapTest.prepare(items), sorted);
  const fileHash = hash(await page.locator('[data-file-list]').innerHTML());
  const metrics = await page.evaluate(() => {
    const f = window.wrapTest; f.input.focus(); f.input.setSelectionRange(2,6);
    const observer = new MutationObserver(()=>{}); observer.observe(f.root,{attributes:true,childList:true,subtree:true,characterData:true});
    let disabledAssignments = 0;
    const descriptors = [HTMLButtonElement,HTMLInputElement].map(type=>({type,descriptor:Object.getOwnPropertyDescriptor(type.prototype,"disabled")}));
    for(const {type,descriptor} of descriptors) Object.defineProperty(type.prototype,"disabled",{...descriptor,set(value){if(f.root.contains(this))disabledAssignments++;descriptor.set.call(this,value);}});
    for(let i=0;i<100;i++) f.renderControls();
    const mutations=observer.takeRecords().length;observer.disconnect();
    for(const {type,descriptor} of descriptors) Object.defineProperty(type.prototype,"disabled",descriptor);
    const focusPreserved=document.activeElement===f.input&&f.input.selectionStart===2&&f.input.selectionEnd===6;
    window.addressCalls=0;f.search.value="node-";for(let i=0;i<100;i++)f.renderServers();const nameSearchAddressCalls=window.addressCalls;
    window.addressCalls=0;f.search.value="work";for(let i=0;i<100;i++)f.renderServers();const groupSearchAddressCalls=window.addressCalls;
    return {disabledAssignments,mutations,focusPreserved,nameSearchAddressCalls,groupSearchAddressCalls};
  });
  const searchHash = hash(await page.locator('[data-srvlist]').innerHTML());
  const transitions = await page.evaluate(() => {
    const f=window.wrapTest, snapshots=[];
    for(const args of [[true,true,false,false,false,0,false],[false,false,true,true,true,1,false],[true,false,false,true,true,24,true],[true,false,false,false,true,1,false],[true,false,false,false,false,0,false]]) {
      f.change(...args);snapshots.push(f.snapshot());
    }
    return snapshots;
  });
  // The first/next page buttons still work through real keyboard activation.
  await page.locator('[data-file-next]').focus(); await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-file-page-status]').textContent(), '201–400 / 5000');
  assert.equal(await page.locator('[data-file-prev]').isDisabled(), false);
  await page.locator('[data-file-prev]').focus(); await page.keyboard.press('Enter');
  assert.equal(await page.locator('[data-file-page-status]').textContent(), '1–200 / 5000');
  assert.equal(await page.locator('[data-file-prev]').isDisabled(), true);
  assert.equal(hash(await page.locator('[data-file-list]').innerHTML()),fileHash);
  assert.deepEqual(errors,[]); await page.evaluate(()=>window.__agy_ssh_cleanup());await page.close();
  return {...metrics,fileHash,searchHash,transitionHash:hash(JSON.stringify(transitions))};
}
try {
  const baseline = await measurePanel(execFileSync("git",["show",`${baselineRef}:sidecars/ssh-panel/panel.js`],{encoding:"utf8"}), baselineSort.sorted);
  const current = await measurePanel(fs.readFileSync("sidecars/ssh-panel/panel.js","utf8"), currentSort.sorted);
  assert.equal(current.disabledAssignments,0);assert.equal(current.mutations,0);assert.equal(current.focusPreserved,true);
  assert.ok(baseline.disabledAssignments>1000);assert.ok(baseline.mutations>0);
  assert.equal(baseline.nameSearchAddressCalls,40000);assert.equal(current.nameSearchAddressCalls,20000);
  assert.equal(baseline.groupSearchAddressCalls,40000);assert.equal(current.groupSearchAddressCalls,20000);
  for(const key of ['fileHash','searchHash','transitionHash']) assert.equal(current[key],baseline[key]);
  console.log(JSON.stringify({browser:browser.version(),baselineRef,sort:{baseline:baselineSort.metrics,current:currentSort.metrics},panel:{baseline,current},
    checks:"5000-entry sort order/list DOM, 200-server search DOM, unchanged controls/focus/text selection, availability/activity/loading/security-offer transitions and real keyboard pagination passed.",
    note:"Synthetic local fixture/mocked panel API. Seven warmed Node sort samples are diagnostic, not an end-user speedup, CPU/battery or FPS claim. Sorting remains synchronous O(n log n); no production dependencies/API/cache/polling changes."},null,2));
} finally {await runtime.close();}
