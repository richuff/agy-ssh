#!/usr/bin/env node
/**
 * bootstrap.mjs — agy-ssh sidecar 入口
 * 同时拉起本地 API 服务（server.mjs）与 CDP 注入器（main.mjs）。
 * 两者任一退出时，本进程退出，由 restart_policy 统一重启。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const children = [];
let shuttingDown = false;
let forceTimer = null;
let finalTimer = null;

function isAlive(child) {
  return !!child.pid && child.exitCode === null && child.signalCode === null;
}

function finishShutdown() {
  if (!shuttingDown || children.some(isAlive)) return;
  clearTimeout(forceTimer);
  clearTimeout(finalTimer);
  process.exit(0);
}

function start(file) {
  if (shuttingDown) return null;
  let p;
  try {
    p = spawn(process.execPath, [path.join(__dirname, file)], {
      stdio: "inherit",
      windowsHide: true,
    });
  } catch (err) {
    console.error("[agy-ssh] " + file + " 启动失败:", err.message);
    shutdown("spawn-error");
    return null;
  }
  children.push(p);
  p.on("error", (err) => {
    console.error("[agy-ssh] " + file + " 子进程错误:", err.message);
    shutdown("child-error");
    finishShutdown();
  });
  p.on("exit", (code, signal) => {
    if (!shuttingDown) {
      console.error("[agy-ssh] " + file + " 退出(code=" + code + ", signal=" + signal + ")，重启整个 sidecar");
      shutdown("child-exit");
    }
    finishShutdown();
  });
  return p;
}

function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  // Wait for exit events (and reaping), rather than exiting after a fixed delay.
  // A leftover API child can otherwise hold the port through the next restart.
  forceTimer = setTimeout(() => {
    for (const child of children.filter(isAlive)) {
      try { child.kill("SIGKILL"); } catch (err) {
        console.error("[agy-ssh] 强制终止子进程失败:", err.message);
      }
    }
    finalTimer = setTimeout(() => {
      console.error("[agy-ssh] 子进程未能退出，停止等待；原因:", reason);
      process.exit(1);
    }, 1000);
    finishShutdown();
  }, 2000);
  for (const child of children.filter(isAlive)) {
    try { child.kill("SIGTERM"); } catch (err) {
      console.error("[agy-ssh] 终止子进程失败:", err.message);
    }
  }
  finishShutdown();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGHUP", () => shutdown("SIGHUP"));
process.on("disconnect", () => shutdown("disconnect"));

console.log("[agy-ssh] bootstrap 启动");
start("server.mjs");
start("main.mjs");

setInterval(() => {}, 1 << 30);
