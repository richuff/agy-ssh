#!/usr/bin/env node
/**
 * mcp-server.mjs — agy-ssh MCP 服务端（Stdio JSON-RPC 2.0 协议）
 *
 * 与 Antigravity 深度联动：
 * 1. 响应 initialize、tools/list、tools/call、ping 等标准 MCP 请求。
 * 2. 动态读取工具模式并代理请求至本地持久化后端（http://127.0.0.1:18761）。
 * 3. 共享同一进程级长会话池，使 AI 对话中的 MCP 工具调用与前端面板 Web UI 拥有完全相同的会话上下文与持久状态。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 获取本地 API 服务端口与令牌（带 mtime 缓存，避免每次工具调用重复读盘）
let cachedApiConfig = null;
let cachedPortMtime = -1;
function getApiConfig() {
  const portFile = path.join(__dirname, "sidecars", "ssh-panel", "port.json");
  try {
    if (fs.existsSync(portFile)) {
      const mtime = fs.statSync(portFile).mtimeMs;
      if (cachedApiConfig !== null && mtime === cachedPortMtime) return cachedApiConfig;
      const data = JSON.parse(fs.readFileSync(portFile, "utf8"));
      cachedApiConfig = {
        port: data.port || Number(process.env.AGY_SSH_PORT) || 18761,
        token: typeof data.token === "string" ? data.token : "",
      };
      cachedPortMtime = mtime;
      return cachedApiConfig;
    }
  } catch (e) {}
  return { port: Number(process.env.AGY_SSH_PORT) || 18761, token: "" };
}

function clampTimeout(val, def = 30000) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.max(1000, Math.min(600000, Math.floor(n)));
}

// HTTP 请求封装
function apiRequest(method, pathname, body = null, timeoutMs = 305000) {
  const { port, token } = getApiConfig();
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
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
    const req = http.request({
      hostname: "127.0.0.1", port, path: pathname, method,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...(token ? { "X-Agy-Ssh-Token": token } : {}),
        ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    }, (res) => {
      response = res;
      let data = "";
      let bytes = 0;
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (settled) return;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 32 * 1024 * 1024) {
          finish(new Error("agy-ssh 后端响应超过 32 MiB 限制"));
          res.destroy();
          req.destroy();
          return;
        }
        data += chunk;
      });
      res.on("end", () => {
        let parsed;
        try { parsed = JSON.parse(data || "{}"); }
        catch { parsed = { ok: false, error: data || `HTTP ${res.statusCode}` }; }
        finish(null, parsed);
      });
      res.on("error", (err) => finish(new Error(`agy-ssh 后端响应失败: ${err.message}`)));
      res.on("aborted", () => finish(new Error("agy-ssh 后端响应中途断开")));
      res.on("close", () => {
        if (!res.complete) finish(new Error("agy-ssh 后端响应未完成"));
      });
    });
    req.on("error", (err) => finish(new Error(`无法连接 agy-ssh 后端服务 (127.0.0.1:${port}): ${err.message}`)));
    timer = setTimeout(() => {
      finish(new Error("请求 agy-ssh 后端服务超时（远端命令可能仍在执行）"));
      response?.destroy();
      req.destroy();
    }, timeoutMs);
    if (payload) req.write(payload);
    req.end();
  });
}

// 读取工具模式 (带内存缓存，避免高频请求重复扫描磁盘与 JSON 解析)
let cachedTools = null;
function getToolDefinitions() {
  if (cachedTools && cachedTools.length > 0) return cachedTools;
  const tools = [
      {
        name: "ssh_list_servers",
        description: "Lists all SSH servers defined in the loaded configuration.",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "ssh_session_start",
        description: "Opens a new persistent interactive shell on the named configured server and returns a short session alias and ID.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string", description: "Server name from configuration" },
            name: { type: "string", description: "Optional session name" },
            alias: { type: "string", description: "Optional short alias (^[a-zA-Z0-9_-]{1,16}$)" },
          },
          required: ["server"],
        },
      },
      {
        name: "ssh_session_send",
        description: "Runs one command inside an already-open session (by ID or alias). Returns stdout and exitCode by default; pass verbose:true for cwd/duration.",
        inputSchema: {
          type: "object",
          properties: {
            session: { type: "string", description: "Session ID or short alias from ssh_session_start" },
            command: { type: "string", description: "Command to execute in the session" },
            timeout: { type: "number", description: "Command timeout in milliseconds (default: 30000)" },
            verbose: { type: "boolean", description: "Include cwd and duration in response (default: false)" },
            maxOutputChars: { type: "number", description: "Max output characters before head/tail truncation (default: 6000)" },
          },
          required: ["session", "command"],
        },
      },
      {
        name: "ssh_session_list",
        description: "Lists currently active SSH sessions with their ID, alias, server, state, working directory, command count, age, and idle time.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string", description: "Filter by server name" },
          },
        },
      },
      {
        name: "ssh_session_close",
        description: "Terminates an open SSH session given its session ID or alias (or 'all' to close all sessions).",
        inputSchema: {
          type: "object",
          properties: {
            session: { type: "string", description: "Session ID, alias, or 'all'" },
          },
          required: ["session"],
        },
      },
      {
        name: "ssh_execute",
        description: "Runs a shell command over SSH on a named server (reusing persistent session). Returns stdout and exitCode by default; pass verbose:true for cwd/duration/session.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string", description: "Server name from configuration" },
            command: { type: "string", description: "Command to execute" },
            cwd: { type: "string", description: "Working directory (optional)" },
            timeout: { type: "number", description: "Timeout in ms" },
            verbose: { type: "boolean", description: "Include cwd, duration, and session in response (default: false)" },
            maxOutputChars: { type: "number", description: "Max output characters before head/tail truncation (default: 6000)" },
          },
          required: ["server", "command"],
        },
      },
      {
        name: "ssh_exec_batch",
        description: "Runs multiple commands sequentially in the server's persistent session and returns individual stdout and exitCode per command.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string", description: "Server name from configuration" },
            commands: { type: "array", items: { type: "string" }, description: "List of commands to execute (max 20)" },
            timeout: { type: "number", description: "Per-command timeout in ms (default: 30000)" },
            stopOnError: { type: "boolean", description: "Stop remaining commands on first non-zero exit (default: false)" },
            maxOutputChars: { type: "number", description: "Max output characters per command (default: 6000)" },
          },
          required: ["server", "commands"],
        },
      },
      {
        name: "ssh_connection_status",
        description: "Inspects and manages the pooled SSH connections held by this server process.",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["status", "reconnect", "disconnect", "cleanup"] },
            server: { type: "string" },
          },
          required: ["action"],
        },
      },
      {
        name: "ssh_health_check",
        description: "Runs a read-only health check on the named server.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string" },
            detailed: { type: "boolean" },
          },
          required: ["server"],
        },
      },
      {
        name: "ssh_history",
        description: "Returns the in-memory log of SSH commands previously run.",
        inputSchema: {
          type: "object",
          properties: {
            limit: { type: "number" },
            server: { type: "string" },
            search: { type: "string" },
            success: { type: "boolean" },
          },
        },
      },
      {
        name: "ssh_upload",
        description: "Uploads a local file to a remote server via SFTP.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string" },
            localPath: { type: "string" },
            remotePath: { type: "string" },
          },
          required: ["server", "localPath", "remotePath"],
        },
      },
      {
        name: "ssh_download",
        description: "Downloads a remote file to a local path via SFTP.",
        inputSchema: {
          type: "object",
          properties: {
            server: { type: "string" },
            remotePath: { type: "string" },
            localPath: { type: "string" },
          },
          required: ["server", "remotePath", "localPath"],
        },
      },
    ];

  cachedTools = tools;
  return tools;
}

// 处理具体工具调用
async function handleToolCall(name, args) {
  switch (name) {
    case "ssh_list_servers": {
      const res = await apiRequest("GET", "/api/servers");
      if (!res.ok) throw new Error(res.error || "获取服务器列表失败");
      return (res.servers || []).map((s) => {
        const item = {
          name: s.name,
          host: s.hostname || s.name,
          user: s.user || (s.credentialId ? "credential" : "default"),
          authType: s.credentialId ? "credential" : (s.identityFile ? "key" : "default"),
        };
        if (s.port && s.port !== 22) item.port = s.port;
        if (s.group && s.group !== "默认") item.group = s.group;
        return item;
      });
    }

    case "ssh_session_start": {
      const { server: serverName, name: sessionLabel, alias } = args || {};
      if (!serverName) throw new Error("缺少必需参数: server");
      const res = await apiRequest("POST", "/api/sessions/start", {
        server: serverName,
        name: sessionLabel,
        alias,
      });
      if (!res.ok) throw new Error(res.error || "创建会话失败");
      return res.session;
    }

    case "ssh_session_send": {
      const { session, command, timeout, verbose, maxOutputChars } = args || {};
      if (!session) throw new Error("缺少必需参数: session");
      if (!command) throw new Error("缺少必需参数: command");
      const cmdTimeout = clampTimeout(timeout);
      const res = await apiRequest("POST", "/api/sessions/send", {
        session,
        command,
        timeout: cmdTimeout,
        source: "mcp",
      }, Math.max(305000, cmdTimeout + 20000));
      if (res.error) throw new Error(res.error);
      return formatExecResult(res, { verbose: !!verbose, maxOutputChars });
    }

    case "ssh_session_list": {
      const { server: serverFilter } = args || {};
      const res = await apiRequest("POST", "/api/sessions/list", {
        server: serverFilter || "",
      });
      if (!res.ok) throw new Error(res.error || "获取会话列表失败");
      return res.sessions || [];
    }

    case "ssh_session_close": {
      const { session } = args || {};
      if (!session) throw new Error("缺少必需参数: session");
      const res = await apiRequest("POST", "/api/sessions/close", { session });
      if (!res.ok) throw new Error(res.error || "关闭会话失败");
      return { success: true, closedCount: res.closed };
    }

    case "ssh_execute": {
      const { server: serverName, command, cwd, timeout, verbose, maxOutputChars } = args || {};
      if (!serverName) throw new Error("缺少必需参数: server");
      if (!command) throw new Error("缺少必需参数: command");
      const fullCmd = cwd ? `cd ${shQuote(cwd)} && ${command}` : command;
      const cmdTimeout = clampTimeout(timeout);
      const res = await apiRequest("POST", "/api/exec", {
        server: serverName,
        command: fullCmd,
        timeout: cmdTimeout,
        source: "mcp",
      }, Math.max(305000, cmdTimeout + 20000));
      if (res.error) throw new Error(res.error);
      return formatExecResult(res, { verbose: !!verbose, maxOutputChars, fallbackCwd: cwd });
    }

    case "ssh_exec_batch": {
      const { server: serverName, commands, timeout, stopOnError, maxOutputChars } = args || {};
      if (!serverName) throw new Error("缺少必需参数: server");
      if (!Array.isArray(commands) || commands.length === 0) throw new Error("缺少必需参数: commands");
      const perCmdTimeout = clampTimeout(timeout);
      const batchHttpTimeout = Math.max(305000, commands.length * perCmdTimeout + 15000);
      const res = await apiRequest("POST", "/api/exec/batch", {
        server: serverName,
        commands,
        timeout: perCmdTimeout,
        stopOnError: !!stopOnError,
        source: "mcp",
      }, batchHttpTimeout);
      if (!res.ok) throw new Error(res.error || "批量命令执行失败");
      const limit = clampMaxChars(maxOutputChars);
      return {
        results: (res.results || []).map((r) => {
          const item = { command: r.command };
          const out = cleanMcpOutput(r.stdout || "", limit);
          const err = cleanMcpOutput(r.stderr || "", limit);
          if (out) item.stdout = out;
          if (err) item.stderr = err;
          item.exitCode = r.code ?? 0;
          return item;
        }),
        cwd: res.cwd || "",
      };
    }

    case "ssh_connection_status": {
      const { action = "status", server: serverName } = args || {};
      const res = await apiRequest("POST", "/api/connection/status", {
        action,
        server: serverName,
      });
      if (!res.ok) throw new Error(res.error || "操作连接池失败");
      return res;
    }

    case "ssh_health_check": {
      const { server: serverName, detailed } = args || {};
      if (!serverName) throw new Error("缺少必需参数: server");
      const res = await apiRequest("POST", "/api/health-check", {
        server: serverName,
        detailed,
      });
      if (!res.ok) throw new Error(res.error || "健康检查执行失败");
      return res;
    }

    case "ssh_history": {
      const { limit = 20, server: serverFilter, search, success } = args || {};
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
      const res = await apiRequest("GET", "/api/history");
      if (!res.ok) throw new Error(res.error || "获取历史记录失败");
      let list = res.history || [];
      if (serverFilter) list = list.filter((h) => h.server?.toLowerCase().includes(serverFilter.toLowerCase()));
      if (search) list = list.filter((h) => h.command?.includes(search));
      if (success !== undefined) list = list.filter((h) => !!h.ok === !!success);
      return list.slice(0, safeLimit);
    }

    case "ssh_upload": {
      const { server: serverName, localPath, remotePath } = args || {};
      if (!serverName || !localPath || !remotePath) throw new Error("缺少必需参数: server, localPath 或 remotePath");
      const res = await apiRequest("POST", "/api/sftp/upload", {
        server: serverName,
        localPath,
        remotePath,
      });
      if (!res.ok) throw new Error(res.error || "SFTP 上传失败");
      return res;
    }

    case "ssh_download": {
      const { server: serverName, remotePath, localPath } = args || {};
      if (!serverName || !remotePath || !localPath) throw new Error("缺少必需参数: server, remotePath 或 localPath");
      const res = await apiRequest("POST", "/api/sftp/download", {
        server: serverName,
        remotePath,
        localPath,
      });
      if (!res.ok) throw new Error(res.error || "SFTP 下载失败");
      return res;
    }

    default:
      throw Object.assign(new Error(`未知工具: ${name}`), { rpcCode: -32602 });
  }
}

const MCP_MAX_OUTPUT_CHARS = Math.max(1000, Number(process.env.AGY_SSH_MCP_MAX_CHARS) || 6000);

function shQuote(str) {
  return `'${String(str).replace(/'/g, "'\\''")}'`;
}

function clampMaxChars(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return MCP_MAX_OUTPUT_CHARS;
  return Math.max(500, Math.min(50000, Math.floor(n)));
}

// 清洗 ANSI 控制符并限制 MCP 输出长度，避免大日志撑爆上下文
function cleanMcpOutput(str, maxChars = MCP_MAX_OUTPUT_CHARS) {
  if (!str) return "";
  const cleaned = str
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "")
    .replace(/^\n+|\n+$/g, "");
  if (cleaned.length <= maxChars) return cleaned;
  const head = Math.floor(maxChars * 0.4);
  const tail = maxChars - head;
  return `${cleaned.slice(0, head)}\n...[truncated ${cleaned.length - maxChars} chars]...\n${cleaned.slice(-tail)}`;
}

// 精简命令执行返回字段：默认只返回 stdout + exitCode（非零或有错误时补 stderr）；verbose=true 才附带 cwd/duration/session
function formatExecResult(res, { verbose = false, maxOutputChars, fallbackCwd = "" } = {}) {
  const limit = clampMaxChars(maxOutputChars);
  const result = {};
  const out = cleanMcpOutput(res.stdout || "", limit);
  const err = cleanMcpOutput(res.stderr || "", limit);
  const code = res.code ?? (res.ok === false ? -1 : 0);
  if (out) result.stdout = out;
  if (err && (code !== 0 || verbose || !out)) result.stderr = err;
  result.exitCode = code;
  if (verbose) {
    const cwd = res.cwd || fallbackCwd;
    if (cwd) result.cwd = cwd;
    if (res.ms !== undefined) result.duration = res.ms;
    if (res.session) result.session = res.session;
  }
  return result;
}

// 格式化输出为 MCP 标准响应：对象返回 structuredContent + 精简文本，减少 JSON 转义与冗余 Token
function formatResult(value) {
  if (typeof value === "string") {
    return { content: [{ type: "text", text: value }] };
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    let text;
    if ("exitCode" in value && ("stdout" in value || "stderr" in value || value.exitCode !== undefined)) {
      const parts = [];
      if (value.exitCode !== 0) parts.push(`[exitCode: ${value.exitCode}]`);
      if (value.stdout) parts.push(value.stdout);
      if (value.stderr) parts.push(`[stderr]\n${value.stderr}`);
      text = parts.join("\n") || `exitCode: ${value.exitCode}`;
    } else {
      text = JSON.stringify(value);
    }
    return {
      structuredContent: value,
      content: [{ type: "text", text }],
    };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

// 统一 JSON-RPC 消息处理
async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    // 客户端通知，无需回复
    return;
  }

  if (method === "ping") {
    sendResponse(id, {});
    return;
  }

  if (method === "initialize") {
    sendResponse(id, {
      protocolVersion: "2024-11-05",
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: "ssh-manager",
        version: "2.1.0",
      },
    });
    return;
  }

  if (method === "tools/list") {
    const tools = getToolDefinitions();
    sendResponse(id, { tools });
    return;
  }

  if (method === "tools/call") {
    const { name, arguments: toolArgs } = params || {};
    try {
      const result = await handleToolCall(name, toolArgs || {});
      sendResponse(id, formatResult(result));
    } catch (err) {
      if (err && err.rpcCode) {
        sendError(id, err.rpcCode, err.message);
      } else {
        sendResponse(id, {
          isError: true,
          content: [{ type: "text", text: "执行错误: " + err.message }],
        });
      }
    }
    return;
  }

  // 未知方法
  if (id !== undefined) {
    sendError(id, -32601, `Method not found: ${method}`);
  }
}

function sendResponse(id, result) {
  try {
    const payload = JSON.stringify({ jsonrpc: "2.0", id, result });
    process.stdout.write(payload + "\n");
  } catch (_) {}
}

function sendError(id, code, message) {
  try {
    const payload = JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
    process.stdout.write(payload + "\n");
  } catch (_) {}
}

function dispatchMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch (e) {
    sendError(null, -32700, "Parse error: " + e.message);
    return;
  }
  handleMessage(msg).catch((err) => {
    if (msg && msg.id !== undefined) {
      sendError(msg.id, -32603, err?.message || "Internal error");
    }
  });
}

// Buffer by bytes: Content-Length counts UTF-8 bytes, not JS string units.
// Decode only after a complete length-framed or newline-delimited body arrives.
let inputBuffer = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  inputBuffer = Buffer.concat([inputBuffer, chunk]);

  // 支持 Content-Length 帧与换行符分隔的 JSON-RPC 消息
  while (true) {
    if (inputBuffer.subarray(0, 15).toString("ascii") === "Content-Length:") {
      const headerEnd = inputBuffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;
      const match = inputBuffer.subarray(0, headerEnd).toString("ascii").match(/Content-Length:\s*(\d+)/i);
      if (!match) {
        inputBuffer = inputBuffer.slice(headerEnd + 4);
        sendError(null, -32700, "Invalid Content-Length header");
        continue;
      }
      const len = parseInt(match[1], 10);
      const totalLen = headerEnd + 4 + len;
      if (inputBuffer.length < totalLen) break;
      const body = inputBuffer.slice(headerEnd + 4, totalLen);
      inputBuffer = inputBuffer.slice(totalLen);
      dispatchMessage(body.toString("utf8"));
    } else {
      const newlineIndex = inputBuffer.indexOf("\n");
      if (newlineIndex === -1) break;
      const line = inputBuffer.subarray(0, newlineIndex).toString("utf8").trim();
      inputBuffer = inputBuffer.slice(newlineIndex + 1);
      if (line) dispatchMessage(line);
    }
  }
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
