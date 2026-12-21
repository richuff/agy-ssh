#!/usr/bin/env node
/**
 * main.mjs — agy-ssh 面板注入器
 *
 * 1. 读 %APPDATA%\Antigravity\DevToolsActivePort 拿 CDP 端口
 * 2. WebSocket 连 browser 端点（Node 24 内置 WebSocket）
 * 3. Target.attachToTarget 附加主页面
 * 4. Runtime.evaluate 注入 panel.js
 * 5. 页面重载后自动重注入；优雅退出避免宿主启动死锁
 */
import http from "node:http";
import { createHash } from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PANEL_SCRIPT = path.join(__dirname, "panel.js");
const I18N_SCRIPT = path.join(__dirname, "i18n.js");

const LOG = (...a) => console.log("[agy-ssh]", ...a);

function devToolsPortFile() {
  const home = homedir();
  if (process.platform === "darwin")
    return path.join(home, "Library", "Application Support", "Antigravity", "DevToolsActivePort");
  if (process.platform === "win32")
    return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "Antigravity", "DevToolsActivePort");
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "Antigravity", "DevToolsActivePort");
}

function readPort() {
  const f = devToolsPortFile();
  if (!existsSync(f)) return null;
  try {
    const port = Number(readFileSync(f, "utf8").trim().split(/\r?\n/)[0]);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch { return null; }
}

function readApiConfig() {
  const portFile = path.join(__dirname, "port.json");
  if (existsSync(portFile)) {
    try {
      const data = JSON.parse(readFileSync(portFile, "utf8"));
      return {
        port: (Number.isInteger(data.port) && data.port > 0) ? data.port : (Number(process.env.AGY_SSH_PORT) || 18761),
        token: typeof data.token === "string" ? data.token : "",
      };
    } catch {}
  }
  return { port: Number(process.env.AGY_SSH_PORT) || 18761, token: "" };
}

function fetchJson(url, timeout = 4000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let response;
    let timer;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const req = http.get(url, (res) => {
      response = res;
      let body = "";
      let bytes = 0;
      res.setEncoding("utf8");
      res.on("error", finish);
      res.on("aborted", () => finish(new Error("DevTools response aborted")));
      res.on("close", () => {
        if (!res.complete) finish(new Error("DevTools response closed before completion"));
      });
      if (res.statusCode !== 200) {
        finish(new Error(`DevTools HTTP ${res.statusCode}`));
        res.destroy();
        return;
      }
      res.on("data", (chunk) => {
        if (settled) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 4 * 1024 * 1024) {
          finish(new Error("DevTools response exceeds 4 MiB"));
          res.destroy();
          req.destroy();
          return;
        }
        body += chunk;
      });
      res.on("end", () => {
        if (settled) return;
        try { finish(null, JSON.parse(body)); }
        catch (err) { finish(err); }
      });
    });
    req.on("error", finish);
    timer = setTimeout(() => {
      finish(new Error("DevTools request timeout"));
      response?.destroy();
      req.destroy();
    }, timeout);
  });
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.cancelConnect = null;
  }
  rejectPending(err) {
    for (const pending of this.pending.values()) pending.reject(err);
    this.pending.clear();
  }
  connect() {
    this.close();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.cancelConnect = null;
        if (err) reject(err);
        else resolve();
      };
      const terminate = (err) => {
        finish(err);
        if (this.ws !== ws) return;
        this.ws = null;
        this.rejectPending(err);
        try { ws.close(); } catch (_) {}
      };
      const timer = setTimeout(() => terminate(new Error("connect timeout")), 8000);
      this.cancelConnect = finish;
      ws.addEventListener("open", () => {
        if (this.ws !== ws) {
          try { ws.close(); } catch (_) {}
          return;
        }
        finish();
      });
      ws.addEventListener("error", (e) => terminate(new Error("ws error: " + (e?.message || "unknown"))));
      ws.addEventListener("close", () => terminate(new Error("cdp closed")));
      ws.addEventListener("message", (ev) => {
        if (this.ws !== ws) return;
        let msg;
        try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data)); }
        catch { return; }
        if (!msg || typeof msg !== "object") return;
        if (msg.id != null && this.pending.has(msg.id)) {
          const { resolve: rs, reject: rj } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rj(new Error(msg.error.message || JSON.stringify(msg.error)));
          else rs(msg.result);
        }
      });
    });
  }
  send(method, params = {}, sessionId) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error("ws not open"));
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("cdp timeout: " + method));
        }
      }, 20000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try { this.ws.send(JSON.stringify(payload)); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  close() {
    const ws = this.ws;
    this.ws = null;
    const err = new Error("cdp closed");
    this.cancelConnect?.(err);
    this.cancelConnect = null;
    this.rejectPending(err);
    try { ws?.close(); } catch (_) {}
  }
}

let cdp = null;
let sessionId = null;
let failures = 0;

async function ensureConnection(port) {
  if (cdp && cdp.ws && cdp.ws.readyState === 1 && sessionId) return;
  if (cdp) cdp.close();

  const ver = await fetchJson(`http://127.0.0.1:${port}/json/version`);
  cdp = new Cdp(ver.webSocketDebuggerUrl);
  await cdp.connect();

  const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find((t) => t.type === "page" && /antigravity/i.test(t.title || ""))
    || targets.find((t) => t.type === "page");
  if (!page) throw new Error("没有可用页面");

  const att = await cdp.send("Target.attachToTarget", { targetId: page.id, flatten: true });
  sessionId = att.sessionId;
  LOG("已附加页面:", (page.title || "").slice(0, 40));
}

let cachedScript = "";
let cachedVersion = "";
let cachedI18nVersion = "";
let lastScriptMtime = 0;
let lastI18nMtime = -1;

function buildInjectedScript(panelCode, i18nCode, i18nVersion) {
  if (!i18nCode) return panelCode;
  return (
    "(function(){try{window.__agy_ssh_i18n_dispose&&window.__agy_ssh_i18n_dispose();}catch(e){}})();\n" +
    "var __agySshR = " + panelCode + "\n;\n" +
    i18nCode + "\n;" +
    "window.__agy_ssh_i18n_ver = " + JSON.stringify(i18nVersion) + ";\n" +
    "__agySshR;"
  );
}

function loadScriptInfo() {
  try {
    const stat = statSync(PANEL_SCRIPT);
    const hasI18n = existsSync(I18N_SCRIPT);
    const i18nMtime = hasI18n ? statSync(I18N_SCRIPT).mtimeMs : 0;
    if (stat.mtimeMs !== lastScriptMtime || i18nMtime !== lastI18nMtime || !cachedScript) {
      const panelCode = readFileSync(PANEL_SCRIPT, "utf8").replace(/<\/script/gi, "<\\/script");
      const i18nCode = hasI18n ? readFileSync(I18N_SCRIPT, "utf8").replace(/<\/script/gi, "<\\/script") : "";
      const m = panelCode.match(/PANEL_VERSION\s*=\s*["']([^"']+)["']/);
      cachedVersion = m ? m[1] : "";
      cachedI18nVersion = i18nCode ? createHash("sha1").update(i18nCode).digest("hex").slice(0, 12) : "";
      cachedScript = buildInjectedScript(panelCode, i18nCode, cachedI18nVersion);
      lastScriptMtime = stat.mtimeMs;
      lastI18nMtime = i18nMtime;
    }
  } catch (e) {
    if (!cachedScript) cachedScript = readFileSync(PANEL_SCRIPT, "utf8").replace(/<\/script/gi, "<\\/script");
  }
  return { script: cachedScript, version: cachedVersion, i18nVersion: cachedI18nVersion };
}

async function tick() {
  let isHealthy = false;
  try {
    const port = readPort();
    if (!port) throw new Error("DevToolsActivePort 未就绪");
    await ensureConnection(port);

    const { script, version, i18nVersion = "" } = loadScriptInfo();
    const { port: apiPort, token: apiToken } = readApiConfig();

    // 1. 发送轻量探测探针 (~70 字节)，检查当前页面是否已注入且版本一致、端口/令牌一致且侧边栏入口依然存在
    if (version) {
      try {
        const i18nProbe = i18nVersion ? ` && window.__agy_ssh_i18n_ver === ${JSON.stringify(i18nVersion)}` : "";
        const probeExpr = `window.__agy_ssh_ver === "${version}"${i18nProbe} && window.__AGY_SSH_PORT__ === ${apiPort} && window.__AGY_SSH_TOKEN__ === ${JSON.stringify(apiToken)} && !!document.getElementById("__agy_ssh_item__")`;
        const probeRes = await cdp.send("Runtime.evaluate", {
          expression: probeExpr,
          returnByValue: true,
          awaitPromise: false,
        }, sessionId);
        if (probeRes?.result?.value === true) {
          isHealthy = true;
        }
      } catch (e) {
        // 如果探针失败（例如页面刷新导致 sessionId 失效），走重新连接/注入逻辑
      }
    }

    if (isHealthy) {
      failures = 0;
      // 页面正常运行且无版本更新，将巡检间隔放宽到 15 秒，避免无谓占用 V8 与 CDP 资源
      setTimeout(tick, 15000);
      return;
    }

    // 2. 未注入或版本不匹配，注入动态 API 端口与令牌并执行完整脚本
    const r = await cdp.send("Runtime.evaluate", {
      expression: `window.__AGY_SSH_PORT__ = ${apiPort}; window.__AGY_SSH_TOKEN__ = ${JSON.stringify(apiToken)};\n` + script,
      returnByValue: true,
      awaitPromise: false,
    }, sessionId);

    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      LOG("注入异常:", d.exception?.description || d.text);
      failures++;
    } else {
      if (r.result?.value && r.result.value !== "already-injected") {
        LOG("面板已注入:", r.result.value);
      }
      failures = 0;
    }
  } catch (e) {
    failures++;
    LOG("tick 失败:", e.message);
    if (cdp) cdp.close();
    cdp = null; sessionId = null;
  }

  const delay = failures > 0 ? Math.min(3000 + failures * 1000, 12000) : 4000;
  setTimeout(tick, delay);
}

let shuttingDown = false;
function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  LOG("收到 " + sig + "，退出");
  if (cdp) cdp.close();
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGHUP", () => shutdown("SIGHUP"));
process.on("disconnect", () => shutdown("disconnect"));

LOG("启动，DevToolsActivePort:", devToolsPortFile());
tick();
setInterval(() => {}, 1 << 30);
