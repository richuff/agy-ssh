// Full injected panel checks for session tabs and bounded file previews.
// Mocked API, not a real Antigravity/SSH end-to-end run.
import assert from "node:assert/strict";
import fs from "node:fs";
import { launchBrowser } from "./runtime.mjs";
const runtime = await launchBrowser();
try {
  const page = await runtime.browser.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("http://panel.test/**", route => route.fulfill({ contentType: "text/html", body: '<html><body><nav data-testid="sidebar-navigation-items"><a href="/customizations">Customizations</a></nav></body></html>' }));
  await page.goto("http://panel.test/");
  await page.evaluate(() => {
    window.calls = []; window.pending = []; window.sessions = [{ id: "a1", server: "A", cwd: "/one" }, { id: "a2", server: "A", cwd: "/two" }];
    window.createdUrls = []; window.revokedUrls = [];
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); window.createdUrls.push(url); return url; };
    URL.revokeObjectURL = url => { window.revokedUrls.push(url); return revoke(url); };
    window.fetch = async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : {}; window.calls.push({ url, body });
      if (window.hold && url.includes(window.hold)) return new Promise(resolve => window.pending.push(value => resolve({ json: async () => value })));
      if (url.includes("/sessions/start")) return { json: async () => ({ ok: false, error: "host key rejected" }) };
      if (url.includes("/files/read")) return { json: async () => ({ ok: true, contentBase64: window.previewData || "" }) };
      return { json: async () => ({ ok: true, sessions: window.sessions, logs: [], commands: [] }) };
    };
  });
  const source = fs.readFileSync("sidecars/ssh-panel/panel.js", "utf8").replace('  return "injected";', `
    window.featureTest = { panel, dlg, out, preview:previewRemoteFile, sync:syncTerminalLogs, run:runCommand,
      start:startNewSession, other(){openDialog("other dialog", "<p>keep me</p>", null);},
      prepare(){current={name:"A",hostname:"a",user:"u"};servers=[current,{name:"B",hostname:"b"}];
        filesOpen=false;fileItems=[];serviceAvailable=true;activity="";activeSessions=window.sessions;activeSessionId="a1";
        if(!panel.open)panel.showModal();renderSessionTabs();renderControls();},
      select(id){activeSessionId=id;},switchServer(){current=servers[1];activeSessionId="b";renderCurrent();},
      state(){return {activeSessionId,lastSyncCursor};}
    }; return "injected";`);
  await page.addScriptTag({ content: source });
  await page.evaluate(() => window.featureTest.prepare());
  assert.equal(await page.locator(".as-session-tab").count(), 2);
  await page.locator(".as-session-tab").nth(1).click();
  assert.equal((await page.evaluate(() => window.featureTest.state())).activeSessionId, "a2");
  await page.evaluate(async () => { window.calls=[]; await window.featureTest.run("pwd"); });
  const command = await page.evaluate(() => window.calls.find(c => c.url.endsWith("/api/exec")));
  assert.equal(command.body.session, "a2");
  await page.evaluate(async () => { window.featureTest.select(""); window.sessions=[]; window.calls=[]; await window.featureTest.run("touch must-not-run"); });
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => /\/api\/(exec|sessions\/send)$/.test(c.url))), []);
  // Preview races: another dialog and another server must not be overwritten.
  await page.evaluate(() => { window.featureTest.prepare(); window.hold="/files/read"; window.task=window.featureTest.preview("/a.txt","a.txt"); });
  await page.waitForFunction(() => window.pending.length===1);
  await page.evaluate(async () => {window.featureTest.other();window.pending.shift()({ok:true,contentBase64:btoa("late")});await window.task;});
  assert.equal(await page.locator("[data-dlg-title]").textContent(), "other dialog");
  await page.evaluate(() => {window.featureTest.dlg.close();});
  await page.waitForFunction(() => !window.featureTest.dlg.open);
  await page.evaluate(() => {window.task=window.featureTest.preview("/a.txt","a.txt");});
  await page.waitForFunction(() => window.pending.length===1);
  await page.evaluate(async () => {window.featureTest.switchServer();window.pending.shift()({ok:true,contentBase64:btoa("A data")});await window.task;});
  assert.equal(await page.evaluate(() => window.featureTest.dlg.open), false);
  // New code/CLI highlighting must preserve literal markup as text.
  await page.evaluate(async () => {window.featureTest.prepare();window.hold=null;window.previewData=btoa('const x = "<img onerror=alert(1)>";');await window.featureTest.preview("/f.js","f.js");});
  assert.equal(await page.locator(".as-code-src img").count(), 0);
  assert.ok((await page.locator(".as-code-src").textContent()).includes("<img onerror=alert(1)>"));
  assert.ok(await page.locator(".as-code-src .as-hl-kw").count() > 0);
  assert.equal(await page.locator('[data-dlg-actions]').isHidden(), true);
  assert.equal(await page.locator('[data-dlg-head-actions] button').count(), 3);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.copiedText = text; } } }));
  await page.locator('[data-dlg-head-actions] button[aria-label="复制内容"]').click();
  assert.equal(await page.evaluate(() => window.copiedText), 'const x = "<img onerror=alert(1)>";');
  await page.evaluate(async () => {window.previewData=btoa("x\n".repeat(20000));await window.featureTest.preview("/lines.txt","lines.txt");});
  assert.equal(await page.locator(".as-code-line").count(), 3000);
  assert.ok((await page.locator(".as-preview-notice").textContent()).includes("仅显示前"));
  // Each blob URL must be released on replacement, close, and panel disposal.
  await page.evaluate(async () => {window.previewData="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";await window.featureTest.preview("/one.png","one.png");});
  await page.evaluate(() => window.featureTest.other());
  assert.equal(await page.evaluate(() => window.revokedUrls.length), 1);
  await page.evaluate(async () => {await window.featureTest.preview("/two.png","two.png");});
  await page.locator('[data-dlg-head-actions] button[aria-label="关闭"]').click();
  await page.waitForFunction(() => window.revokedUrls.length===2);
  await page.evaluate(async () => {await window.featureTest.preview("/three.png","three.png");window.__agy_ssh_cleanup();});
  assert.deepEqual(await page.evaluate(() => window.revokedUrls), await page.evaluate(() => window.createdUrls));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: runtime.browser.version(), checks: "Real DOM session-tab selection, explicit-session command, failed-start containment, preview server/dialog races, escaped syntax text, 3000-line cap, and object URL replacement/close/disposal passed.", note: "Mock API; not real SSH or Antigravity E2E." }, null, 2));
  await page.close();
} finally { await runtime.close(); }
