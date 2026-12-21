import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readSource, sourceSection } from "./helpers/source.mjs";

const i18nSource = readSource(new URL("../sidecars/ssh-panel/i18n.js", import.meta.url));
const mainSource = readSource(new URL("../sidecars/ssh-panel/main.mjs", import.meta.url));
const panelSource = readSource(new URL("../sidecars/ssh-panel/panel.js", import.meta.url));

/** Minimal DOM + MutationObserver test harness for i18n.js without external deps. */
function createMiniDom(initialStorage = {}) {
  const storage = new Map(Object.entries(initialStorage));
  const observers = [];

  function notifyObservers(record) {
    for (const obs of observers) {
      if (!obs.active) continue;
      let cur = record.target;
      let inside = false;
      while (cur) {
        if (cur === obs.target) { inside = true; break; }
        cur = cur.parentNode;
      }
      if (!inside) continue;
      if (record.type === "attributes" && obs.options.attributeFilter && !obs.options.attributeFilter.includes(record.attributeName)) continue;
      obs.records.push(record);
    }
  }

  function flushObservers() {
    for (const obs of observers) {
      if (!obs.active || !obs.records.length) continue;
      const batch = obs.records.splice(0);
      obs.callback(batch, obs);
    }
  }

  class MiniNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
      this.childNodes = [];
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
  }

  class MiniText extends MiniNode {
    constructor(value) {
      super(3);
      this._value = String(value);
    }
    get nodeValue() { return this._value; }
    set nodeValue(v) {
      const next = String(v);
      if (this._value === next) return;
      this._value = next;
      notifyObservers({ type: "characterData", target: this });
    }
    get textContent() { return this._value; }
    set textContent(v) { this.nodeValue = v; }
  }

  function matchesSelector(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    return sel.split(",").some((raw) => {
      const s = raw.trim();
      if (!s) return false;
      // Handle descendant pair like ".as-cred-identity strong"
      const parts = s.split(/\s+/);
      if (parts.length > 1) {
        if (!matchesSimple(el, parts[parts.length - 1])) return false;
        let p = el.parentElement;
        while (p) {
          if (matchesSimple(p, parts[0])) return true;
          p = p.parentElement;
        }
        return false;
      }
      return matchesSimple(el, s);
    });
  }

  function matchesSimple(el, simple) {
    if (simple === "*") return true;
    const tokens = simple.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g) || [];
    for (const tok of tokens) {
      if (tok.startsWith(".")) {
        if (!el.classList.contains(tok.slice(1))) return false;
      } else if (tok.startsWith("#")) {
        if (el.id !== tok.slice(1)) return false;
      } else if (tok.startsWith("[")) {
        const inner = tok.slice(1, -1);
        const eq = inner.indexOf("=");
        if (eq < 0) {
          if (!el.hasAttribute(inner)) return false;
        } else {
          const k = inner.slice(0, eq);
          const v = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
          if (el.getAttribute(k) !== v) return false;
        }
      } else {
        if (el.tagName.toLowerCase() !== tok.toLowerCase()) return false;
      }
    }
    return tokens.length > 0;
  }

  function parseHtmlInto(parent, html) {
    parent.childNodes = [];
    const stack = [parent];
    const tokenRe = /<(\/)?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
    const voidTags = new Set(["input", "br", "hr", "img", "circle", "path", "rect"]);
    let m;
    while ((m = tokenRe.exec(html)) !== null) {
      const cur = stack[stack.length - 1];
      if (m[4] !== undefined) {
        const text = m[4].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
        const tn = new MiniText(text);
        tn.parentNode = cur;
        cur.childNodes.push(tn);
      } else if (m[1]) {
        if (stack.length > 1) stack.pop();
      } else {
        const tag = m[2].toLowerCase();
        const attrText = m[3] || "";
        const selfClose = /\/\s*$/.test(attrText) || voidTags.has(tag);
        const el = new MiniElement(tag);
        const attrRe = /([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrText)) !== null) {
          if (am[1] === "/") continue;
          const rawVal = am[2] ?? am[3] ?? am[4] ?? "";
          const val = rawVal.replace(/&#10;/g, "\n").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
          el._attrs.set(am[1], val);
        }
        el.parentNode = cur;
        cur.childNodes.push(el);
        if (!selfClose) stack.push(el);
      }
    }
  }

  class MiniElement extends MiniNode {
    constructor(tagName) {
      super(1);
      this.tagName = tagName.toUpperCase();
      this._attrs = new Map();
      this._listeners = new Map();
      this.focused = false;
      this.classList = {
        contains: (c) => this._classes().includes(c),
        add: (c) => {
          const set = new Set(this._classes());
          set.add(c);
          this._attrs.set("class", [...set].join(" "));
        },
        remove: (c) => {
          const next = this._classes().filter((x) => x !== c);
          this._attrs.set("class", next.join(" "));
        },
        toggle: (c, force) => {
          const has = this.classList.contains(c);
          const want = force === undefined ? !has : !!force;
          if (want) this.classList.add(c);
          else this.classList.remove(c);
          return want;
        },
      };
      this.dataset = new Proxy({}, {
        get: (_t, prop) => this._attrs.get("data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())),
        set: (_t, prop, val) => {
          this.setAttribute("data-" + String(prop).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), String(val));
          return true;
        },
      });
    }
    _classes() {
      return (this._attrs.get("class") || "").split(/\s+/).filter(Boolean);
    }
    get id() { return this._attrs.get("id") || ""; }
    set id(v) { this.setAttribute("id", v); }
    get className() { return this._attrs.get("class") || ""; }
    set className(v) { this.setAttribute("class", v); }
    get hidden() { return this._attrs.has("hidden"); }
    set hidden(v) {
      if (v) this._attrs.set("hidden", "");
      else this._attrs.delete("hidden");
    }
    get title() { return this.getAttribute("title") || ""; }
    set title(v) { this.setAttribute("title", v); }
    getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
    hasAttribute(name) { return this._attrs.has(name); }
    setAttribute(name, val) {
      const s = String(val);
      if (this._attrs.get(name) === s) return;
      this._attrs.set(name, s);
      notifyObservers({ type: "attributes", target: this, attributeName: name });
    }
    removeAttribute(name) {
      if (!this._attrs.has(name)) return;
      this._attrs.delete(name);
      notifyObservers({ type: "attributes", target: this, attributeName: name });
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      const s = String(v);
      this.childNodes = [];
      if (s) {
        const tn = new MiniText(s);
        tn.parentNode = this;
        this.childNodes.push(tn);
        notifyObservers({ type: "childList", target: this, addedNodes: [tn] });
      } else {
        notifyObservers({ type: "childList", target: this, addedNodes: [] });
      }
    }
    set innerHTML(html) {
      parseHtmlInto(this, String(html));
      notifyObservers({ type: "childList", target: this, addedNodes: [...this.childNodes] });
    }
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      notifyObservers({ type: "childList", target: this, addedNodes: [child] });
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      const idx = this.childNodes.indexOf(ref);
      if (idx < 0) return this.appendChild(child);
      child.parentNode = this;
      this.childNodes.splice(idx, 0, child);
      notifyObservers({ type: "childList", target: this, addedNodes: [child] });
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 1) {
            if (matchesSelector(c, sel)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${!!capture}`;
      if (!this._listeners.has(key)) this._listeners.set(key, []);
      this._listeners.get(key).push(fn);
    }
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${!!capture}`;
      const list = this._listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      const chain = [];
      let cur = this;
      while (cur) { chain.push(cur); cur = cur.parentElement; }
      event.target = this;
      event.defaultPrevented = false;
      event.stopped = false;
      event.preventDefault = () => { event.defaultPrevented = true; };
      event.stopPropagation = () => { event.stopped = true; };
      for (let i = chain.length - 1; i >= 0 && !event.stopped; i--) {
        const list = chain[i]._listeners.get(`${event.type}:true`) || [];
        for (const fn of [...list]) fn(event);
      }
      for (let i = 0; i < chain.length && !event.stopped; i++) {
        const list = chain[i]._listeners.get(`${event.type}:false`) || [];
        for (const fn of [...list]) fn(event);
      }
      return !event.defaultPrevented;
    }
    click() { this.dispatchEvent({ type: "click" }); }
    focus() { this.focused = true; }
  }

  class MiniMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.active = false;
      this.target = null;
      this.options = {};
      this.records = [];
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options || {};
      this.active = true;
    }
    disconnect() {
      this.active = false;
      this.records = [];
    }
    takeRecords() {
      return this.records.splice(0);
    }
  }

  const head = new MiniElement("head");
  const body = new MiniElement("body");
  const document = {
    head,
    body,
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => {
      const inHead = head.querySelector(`#${id}`);
      if (inHead) return inHead;
      return body.querySelector(`#${id}`);
    },
    createTreeWalker(root, filter) {
      const nodes = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (filter === 4 && c.nodeType === 3) nodes.push(c);
          walk(c);
        }
      };
      walk(root);
      let idx = 0;
      return { nextNode: () => (idx < nodes.length ? nodes[idx++] : null) };
    },
  };

  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
    removeItem: (k) => { storage.delete(k); },
  };

  const root = new MiniElement("div");
  root.id = "__agy_ssh_root__";
  root.innerHTML = `
    <dialog class="as-panel" data-panel>
      <header class="as-top">
        <div class="as-top-left">
          <button class="as-btn as-quiet as-icon-button" type="button" data-toggle-sidebar aria-label="折叠或展开服务器列表" title="折叠 / 展开左侧服务器列表"></button>
          <h2 id="agy-ssh-title"><span class="as-brand-icon"></span>SSH 终端管理器</h2>
          <div class="as-active-pill" data-active-pill>
            <span class="as-server-state" data-active-dot title="连接正常"></span>
            <strong class="as-workspace-name" data-host>未选择主机</strong>
            <span class="as-address" data-address>root@prod:22</span>
          </div>
          <span class="as-service" data-api>本地服务不可用</span>
        </div>
        <div class="as-top-right">
          <div class="as-action-group" data-server-actions>
            <button class="as-btn as-quiet" type="button" data-test-conn title="测试当前服务器 SSH 连接">测试连接</button>
            <button class="as-btn as-quiet" type="button" data-edit title="编辑当前服务器配置">编辑</button>
            <button class="as-btn as-quiet" type="button" data-creds title="管理已保存的账号密码与密钥凭据">凭据</button>
          </div>
          <div class="as-action-group">
            <button class="as-btn as-quiet" type="button" data-toggle-files title="打开 / 关闭远程文件管理器">文件面板</button>
            <button class="as-btn as-quiet as-icon-button" type="button" data-toggle-dock title="切换文件面板停靠位置（右侧边栏 / 底部边栏）"></button>
          </div>
          <button class="as-btn as-quiet as-icon-button" type="button" data-close aria-label="关闭 SSH 管理" title="关闭面板"></button>
        </div>
      </header>
      <div class="as-body">
        <section class="as-sidebar">
          <header class="as-sidebar-head">
            <h3>服务器 <span class="as-count">2</span></h3>
            <button type="button" data-add-srv title="添加新服务器">新建</button>
          </header>
          <input type="search" data-search aria-label="按名称、地址或分组搜索服务器" placeholder="搜索主机…">
          <div class="as-servers" data-srvlist>
            <p class="as-group">默认</p>
            <p class="as-group">生产环境</p>
            <button class="as-server" type="button">
              <span class="as-server-state" title="连接失败" aria-label="连接失败"></span>
              <span class="as-server-name" title="测试连接服务器">测试连接服务器</span>
              <span class="as-server-address" title="root@10.0.0.1:22">root@10.0.0.1:22</span>
            </button>
          </div>
        </section>
        <section class="as-workspace">
          <strong data-console-title>测试连接服务器 终端</strong>
          <span class="as-term-cwd-badge" data-cwd-badge title="点击在文件管理器中打开此目录">/data/目录</span>
          <span class="as-term-limit" data-term-limit title="消息保留上限 100 条，点击可修改">上限 100</span>
          <button type="button" data-clear-term title="清空终端屏幕">清屏</button>
          <div class="as-session-tabs" data-session-tabs>
            <button class="as-session-tab" title="测试机 · dev&#10;目录: /var/log&#10;状态: connected">
              <span class="as-session-label">测试机 · 未建立会话</span>
              <span class="as-session-close" title="关闭此会话">✕</span>
            </button>
          </div>
          <div class="as-output" data-out>
            <div class="as-term-welcome">
              <div class="as-term-welcome-title">✦ 已连接到 <strong class="as-p-user">root@prod</strong> (持久化会话就绪)</div>
              <div class="as-term-welcome-desc">全域同步已启用：Antigravity（MCP 工具）及面板执行的所有命令与远程文件操作均实时同步。</div>
            </div>
            <div class="as-log-entry">
              <span class="as-log-cmd">echo 测试连接</span>
              <span class="as-badge-mcp" title="Antigravity MCP 执行">🤖 MCP</span>
              <div class="as-log-stdout">用户的中文输出：连接正常，不需要翻译</div>
            </div>
            <div class="as-log-entry">
              <span class="as-log-cmd">[SFTP 上传] app.log -&gt; /tmp/app.log (42 bytes)</span>
              <div class="as-log-stdout">文件上传成功: /tmp/app.log (42 字节)</div>
              <div class="as-log-stderr">命令被安全策略拒绝: rm -rf /</div>
            </div>
          </div>
          <input data-input aria-label="SSH 命令" placeholder="输入远程命令并按回车执行…">
          <aside class="as-files-pane" aria-label="远程文件管理器">
            <div class="as-file-list" data-file-list>
              <div class="as-file-row" data-nav-parent="true" title="返回上级目录">
                <span class="as-file-name">..</span>
                <span class="as-file-meta">上级目录</span>
              </div>
              <div class="as-file-row" title="编辑说明.txt · -rw-r--r--">
                <span class="as-file-name">编辑说明.txt</span>
                <span class="as-file-meta">目录</span>
                <span class="as-file-actions">
                  <button type="button" data-file-download="/tmp/编辑说明.txt" title="下载 编辑说明.txt"></button>
                  <button type="button" data-file-delete="/tmp/编辑说明.txt" title="删除 编辑说明.txt"></button>
                </span>
              </div>
            </div>
            <span data-file-summary>1 个文件夹, 3 个文件</span>
          </aside>
          <div class="as-upload-toast" data-upload-toast></div>
        </section>
      </div>
    </dialog>
    <dialog class="as-dialog" data-dlg>
      <h2 data-dlg-title>编辑服务器</h2>
      <div data-dlg-body>
        <div class="as-code-view"><span class="as-code-src">const msg = "连接失败";</span></div>
      </div>
      <button type="button" data-dlg-cancel>取消</button>
      <button type="button" data-dlg-ok>保存</button>
    </dialog>`;
  body.appendChild(root);

  const ctx = vm.createContext({
    window: null,
    document,
    localStorage,
    MutationObserver: MiniMutationObserver,
    NodeFilter: { SHOW_TEXT: 4 },
    WeakMap, WeakSet, Map, Set, RegExp, Object, String, Number, Array, Error,
  });
  ctx.window = ctx;
  return { ctx, document, root, storage, flushObservers, MiniElement };
}

test("defaults to English when localStorage['agy-ssh:lang'] is unset and mounts settings gear popover", () => {
  const { ctx, root, document } = createMiniDom();
  const ret = vm.runInContext(i18nSource, ctx);
  assert.equal(ret, "i18n en");
  assert.equal(ctx.window.__agy_ssh_i18n.lang(), "en");

  // Topbar & controls translated
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH Manager");
  assert.equal(root.querySelector("[data-host]").textContent, "No host selected");
  assert.equal(root.querySelector("[data-test-conn]").textContent, "Test");
  assert.equal(root.querySelector("[data-edit]").textContent, "Edit");
  assert.equal(root.querySelector("[data-creds]").textContent, "Credentials");
  assert.equal(root.querySelector("[data-toggle-files]").textContent, "Files");
  assert.equal(root.querySelector("[data-close]").getAttribute("title"), "Close panel");
  assert.equal(root.querySelector("[data-close]").getAttribute("aria-label"), "Close SSH Manager");
  assert.equal(root.querySelector("[data-search]").getAttribute("placeholder"), "Search hosts…");
  assert.equal(root.querySelector("[data-input]").getAttribute("placeholder"), "Enter a remote command and press Enter…");
  assert.equal(root.querySelector("[data-term-limit]").textContent, "Limit 100");
  assert.equal(root.querySelector("[data-term-limit]").getAttribute("title"), "Retains up to 100 messages. Click to change");
  assert.equal(root.querySelector("[data-file-summary]").textContent, "1 folder, 3 files");
  assert.equal(root.querySelector(".as-term-welcome-title").textContent, "✦ Connected to root@prod (persistent session ready)");
  assert.equal(root.querySelector(".as-badge-mcp").getAttribute("title"), "Executed by Antigravity MCP");
  assert.equal(root.querySelector("[data-dlg-title]").textContent, "Edit Server");
  assert.equal(root.querySelector("[data-dlg-cancel]").textContent, "Cancel");
  assert.equal(root.querySelector("[data-dlg-ok]").textContent, "Save");

  // Settings gear button sits directly before [data-close] with segmented EN | 中文 toggle
  const topRight = root.querySelector(".as-top-right");
  const wrap = root.querySelector("[data-agy-ssh-i18n-ui]");
  const closeBtn = root.querySelector("[data-close]");
  assert.ok(wrap);
  assert.equal(topRight.childNodes.indexOf(wrap), topRight.childNodes.indexOf(closeBtn) - 1);
  assert.ok(document.getElementById("__agy_ssh_i18n_style__"));
  const gear = root.querySelector("[data-agy-ssh-settings-btn]");
  const pop = root.querySelector("[data-agy-ssh-settings-pop]");
  assert.equal(gear.getAttribute("title"), "Settings");
  assert.equal(pop.hidden, true);
  assert.equal(pop.querySelector(".as-i18n-pop-head").textContent, "Settings");
  assert.equal(pop.querySelector(".as-i18n-label").textContent, "Language");
  assert.equal(pop.querySelector('[data-lang="en"]').textContent, "EN");
  assert.equal(pop.querySelector('[data-lang="zh"]').textContent, "中文");
  assert.equal(pop.querySelector('[data-lang="en"]').classList.contains("on"), true);
  assert.equal(pop.querySelector('[data-lang="zh"]').classList.contains("on"), false);
});

test("protects user and remote data while translating UI chrome and system log markers", () => {
  const { ctx, root } = createMiniDom();
  vm.runInContext(i18nSource, ctx);

  // Default group translates, custom Chinese group stays intact
  const groups = root.querySelectorAll(".as-group");
  assert.equal(groups[0].textContent, "Default");
  assert.equal(groups[1].textContent, "生产环境");

  // Chinese server names, file names, preview code, and arbitrary stdout stay intact
  assert.equal(root.querySelector(".as-server-name").textContent, "测试连接服务器");
  assert.equal(root.querySelector(".as-server-name").getAttribute("title"), "测试连接服务器");
  assert.equal(root.querySelector("[data-console-title]").textContent, "测试连接服务器 Terminal");
  assert.equal(root.querySelector("[data-cwd-badge]").textContent, "/data/目录");
  assert.equal(root.querySelector("[data-cwd-badge]").getAttribute("title"), "Click to open this directory in file explorer");
  assert.equal(root.querySelector(".as-session-label").textContent, "测试机 · No active session");

  const fileRows = root.querySelectorAll(".as-file-row");
  assert.equal(fileRows[0].getAttribute("title"), "Parent directory");
  assert.equal(fileRows[1].getAttribute("title"), "编辑说明.txt · -rw-r--r--");
  assert.equal(fileRows[1].querySelector(".as-file-name").textContent, "编辑说明.txt");
  assert.equal(fileRows[1].querySelector(".as-file-meta").textContent, "Folder");
  assert.equal(root.querySelector("[data-file-download]").getAttribute("title"), "Download 编辑说明.txt");
  assert.equal(root.querySelector("[data-file-delete]").getAttribute("title"), "Delete 编辑说明.txt");

  // Remote command & arbitrary Chinese stdout untouched; code preview untouched
  const entries = root.querySelectorAll(".as-log-entry");
  assert.equal(entries[0].querySelector(".as-log-cmd").textContent, "echo 测试连接");
  assert.equal(entries[0].querySelector(".as-log-stdout").textContent, "用户的中文输出：连接正常，不需要翻译");
  assert.equal(root.querySelector(".as-code-src").textContent, 'const msg = "连接失败";');

  // Session tab title translates labels while keeping server/alias/cwd verbatim
  const sessionTab = root.querySelector(".as-session-tab");
  assert.equal(sessionTab.getAttribute("title"), "测试机 · dev\nDirectory: /var/log\nStatus: connected");
  assert.equal(root.querySelector(".as-session-close").getAttribute("title"), "Close session");

  // Structured system log lines translate cleanly
  assert.equal(entries[1].querySelector(".as-log-cmd").textContent, "[SFTP Upload] app.log -> /tmp/app.log (42 bytes)");
  assert.equal(entries[1].querySelector(".as-log-stdout").textContent, "File uploaded: /tmp/app.log (42 bytes)");
  assert.equal(entries[1].querySelector(".as-log-stderr").textContent, "Command blocked by security policy: rm -rf /");
});

test("settings popover opens, toggles EN <-> 中文 live without reload, persists localStorage, and handles Escape/outside click", () => {
  const { ctx, root, storage, flushObservers } = createMiniDom();
  vm.runInContext(i18nSource, ctx);

  const panel = root.querySelector("[data-panel]");
  const gear = root.querySelector("[data-agy-ssh-settings-btn]");
  const pop = root.querySelector("[data-agy-ssh-settings-pop]");
  const zhBtn = pop.querySelector('[data-lang="zh"]');
  const enBtn = pop.querySelector('[data-lang="en"]');

  // Open popover
  gear.click();
  assert.equal(pop.hidden, false);
  assert.equal(gear.getAttribute("aria-expanded"), "true");

  // Switch to Chinese live
  zhBtn.click();
  assert.equal(storage.get("agy-ssh:lang"), "zh");
  assert.equal(ctx.window.__agy_ssh_i18n.lang(), "zh");
  assert.equal(zhBtn.classList.contains("on"), true);
  assert.equal(enBtn.classList.contains("on"), false);
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH 终端管理器");
  assert.equal(root.querySelector("[data-host]").textContent, "未选择主机");
  assert.equal(root.querySelector("[data-test-conn]").textContent, "测试连接");
  assert.equal(root.querySelector("[data-search]").getAttribute("placeholder"), "搜索主机…");
  assert.equal(root.querySelector("[data-file-summary]").textContent, "1 个文件夹, 3 个文件");
  assert.equal(pop.querySelector(".as-i18n-pop-head").textContent, "设置");
  assert.equal(pop.querySelector(".as-i18n-label").textContent, "语言");

  // Mutate attribute to empty while in zh mode; ensure no ghost tooltip resurrects later
  const activeDot = root.querySelector("[data-active-dot]");
  activeDot.title = "";
  flushObservers();

  // Switch back to English live
  enBtn.click();
  assert.equal(storage.get("agy-ssh:lang"), "en");
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH Manager");
  assert.equal(root.querySelector("[data-test-conn]").textContent, "Test");
  assert.equal(activeDot.title, "");

  // Dynamic toast added while in English translates via MutationObserver and restores in Chinese
  const toast = root.querySelector("[data-upload-toast]");
  toast.textContent = "上传 报告.pdf 失败: 在线下载超时 (30s)";
  flushObservers();
  assert.equal(toast.textContent, "Failed to upload 报告.pdf: Download timed out (30s)");

  // Preview filename dialog title stays untouched even if Chinese
  const dlgTitle = root.querySelector("[data-dlg-title]");
  dlgTitle.textContent = "配置说明.md";
  flushObservers();
  assert.equal(dlgTitle.textContent, "配置说明.md");

  // Escape closes popover without letting panel close
  const escEv = { type: "keydown", key: "Escape" };
  panel.dispatchEvent(escEv);
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(pop.hidden, true);
  assert.equal(gear.focused, true);

  // Reopen & click outside closes popover
  gear.click();
  assert.equal(pop.hidden, false);
  root.querySelector("#agy-ssh-title").click();
  assert.equal(pop.hidden, true);
});

test("honors persisted 'zh' language at startup and cleans up completely on dispose", () => {
  const { ctx, root, document } = createMiniDom({ "agy-ssh:lang": "zh" });
  const ret = vm.runInContext(i18nSource, ctx);
  assert.equal(ret, "i18n zh");
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH 终端管理器");
  assert.equal(root.querySelector('[data-lang="zh"]').classList.contains("on"), true);

  // Switch to EN then dispose -> restores Chinese and removes style + settings widget
  ctx.window.__agy_ssh_i18n.setLang("en");
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH Manager");
  ctx.window.__agy_ssh_i18n_dispose();
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH 终端管理器");
  assert.equal(root.querySelector("[data-agy-ssh-i18n-ui]"), null);
  assert.equal(document.getElementById("__agy_ssh_i18n_style__"), null);
  assert.equal(ctx.window.__agy_ssh_i18n, undefined);
});

test("main.mjs buildInjectedScript combines panel.js and i18n.js cleanly and preserves panel return value", () => {
  const buildFnSource = sourceSection(mainSource, "function buildInjectedScript(", "function loadScriptInfo(");
  const ctx = vm.createContext({ JSON });
  vm.runInContext(buildFnSource + "\nthis.build = buildInjectedScript;", ctx);
  const combined = ctx.build(panelSource, i18nSource, "abc123def456");

  // Verify combined script parses cleanly as JS (no syntax errors across boundary)
  assert.doesNotThrow(() => new vm.Script(combined));

  // Verify mock panel + real i18n returns panel's completion value and stamps __agy_ssh_i18n_ver
  const { ctx: domCtx, root } = createMiniDom();
  const mockPanel = '(() => { window.__agy_ssh_ver = "v-test"; return "injected"; })();';
  const combinedMock = ctx.build(mockPanel, i18nSource, "abc123def456");
  const result = vm.runInContext(combinedMock, domCtx);
  assert.equal(result, "injected");
  assert.equal(domCtx.window.__agy_ssh_ver, "v-test");
  assert.equal(domCtx.window.__agy_ssh_i18n_ver, "abc123def456");
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH Manager");
});

test("real panel.js root.innerHTML leaves zero untranslated Chinese in English mode and restores cleanly in Chinese", () => {
  const tplSection = sourceSection(panelSource, "  root.innerHTML = `", "`;\n  document.body.appendChild(root);");
  const tplExpr = tplSection.slice("  root.innerHTML = ".length) + "`";
  const html = vm.runInNewContext(tplExpr, {
    icon: () => "",
    sidebarCollapsed: false,
    filesDock: "right",
    filesOpen: true,
    maxTerminalLogs: 100,
  });

  const { ctx, root } = createMiniDom();
  root.innerHTML = html;
  vm.runInContext(i18nSource, ctx);

  const collectChinese = () => {
    const leaks = [];
    const walk = (n) => {
      if (n.nodeType === 3) {
        if (/[\u4e00-\u9fa5]/.test(n.nodeValue) && !n.parentElement?.closest("[data-notr]")) {
          leaks.push(`text: ${JSON.stringify(n.nodeValue.trim())}`);
        }
        return;
      }
      if (n.nodeType === 1) {
        if (!n.closest("[data-notr]")) {
          for (const attr of ["title", "placeholder", "aria-label"]) {
            const v = n.getAttribute(attr);
            if (v && /[\u4e00-\u9fa5]/.test(v)) leaks.push(`${attr}: ${JSON.stringify(v)}`);
          }
        }
        for (const c of n.childNodes) walk(c);
      }
    };
    walk(root);
    return leaks;
  };

  // English default: zero untranslated Chinese nodes/attrs
  assert.deepEqual(collectChinese(), []);

  // Switch to Chinese live: original Chinese restored
  ctx.window.__agy_ssh_i18n.setLang("zh");
  assert.ok(collectChinese().length >= 50);
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH 终端管理器");

  // Switch back to English live: zero untranslated Chinese again
  ctx.window.__agy_ssh_i18n.setLang("en");
  assert.deepEqual(collectChinese(), []);
  assert.equal(root.querySelector("#agy-ssh-title").textContent, "SSH Manager");
});

