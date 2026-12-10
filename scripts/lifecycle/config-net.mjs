// chatgpt-web · 生命周期配置、网络/端口探针与并发锁/所有权存储
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { scanBrowserProcesses, samePath } from '../procs.mjs';
import { resolveBinding, readConfig, CONFIG_FILE } from '../config.mjs';

export const DEFAULT_URL = 'https://chatgpt.com/';
export const GPT_URL_RE = /^https:\/\/(chatgpt\.com|chat\.openai\.com)(\/|$)/i;
export const BASE = path.join(os.homedir(), '.chatgpt-web');
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function freshScan({ attempts = 3 } = {}) {
  return scanBrowserProcesses({ cacheMs: 0, attempts });
}

export function bad(state, error, hint, actionsTaken = []) {
  return { ok: false, state, actionsTaken, error, hint };
}

export function configOf(options = {}) {
  const file = options.configFile || CONFIG_FILE;
  const cfg = readConfig(file);
  if (cfg.error) throw new Error(`CONFIG_PARSE_FAILED: ${cfg.error}`);
  const binding = resolveBinding({ file });
  const agent = binding.keys.agent || 'chatgpt';
  const target = (cfg.data && cfg.data.targets && cfg.data.targets[agent]) || {};

  const pick = (given, bound, inTarget, fallback) => {
    if (given !== undefined && given !== null && given !== '') return given;
    if (bound !== undefined && bound !== null && bound !== '') return bound;
    if (inTarget !== undefined && inTarget !== null && inTarget !== '') return inTarget;
    return fallback;
  };

  const chrome = pick(options.chrome, binding.keys.browserPath, target.browserPath, null);
  const profile = pick(options.profile, binding.keys.userDataDir, target.userDataDir, null);
  const profileDirectory = String(pick(options.profileDirectory, binding.keys.profileDirectory, target.profileDirectory, 'Default'));
  const port = Number(pick(options.cdpPort, binding.keys.cdpPort, target.cdpPort, 9444));
  const cdpUrl = options.cdpUrl || `http://127.0.0.1:${port}`;

  if (!chrome || !path.isAbsolute(chrome)) {
    throw new Error('CONFIG_INVALID: 绑定里的浏览器不是绝对路径。先跑 `chatgpt-web init` 或修 config.json（browserPath）');
  }
  if (!profile || !path.isAbsolute(profile)) {
    throw new Error('CONFIG_INVALID: 绑定里的 user-data-dir 不是绝对路径。先跑 `chatgpt-web init` 或修 config.json（userDataDir）');
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('CONFIG_INVALID: CDP 端口无效');
  if (!/^[\w .-]+$/.test(profileDirectory)) throw new Error('CONFIG_INVALID: profile-directory 含非法字符');

  let u;
  try { u = new URL(cdpUrl); } catch { throw new Error('CONFIG_INVALID: CDP URL 无效'); }
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || Number(u.port || 80) !== port || u.pathname !== '/') {
    throw new Error('CONFIG_INVALID: CDP URL 必须是 http://127.0.0.1:PORT');
  }
  if (samePath(profile, path.dirname(profile))) {
    throw new Error('CONFIG_INVALID: user-data-dir 指向了盘根，拒绝使用');
  }
  return { chrome, profile, profileDirectory, port, cdpUrl: `http://127.0.0.1:${port}`, baseDir: options.baseDir || BASE };
}

export function ensureProxyBypass() {
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const items = String(process.env[key] || '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const host of ['127.0.0.1', 'localhost']) if (!items.includes(host)) items.push(host);
    process.env[key] = items.join(',');
  }
}

export async function probeHttp(cfg) {
  return new Promise((resolve) => {
    const req = http.get(`${cfg.cdpUrl}/json/version`, { agent: false, timeout: 1500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 131072) req.destroy(new Error('too large'));
      });
      res.on('end', () => {
        try {
          const v = JSON.parse(body);
          let ws;
          try { ws = new URL(v.webSocketDebuggerUrl); } catch { /* ignore */ }
          resolve(
            res.statusCode === 200
            && ws?.protocol === 'ws:'
            && ['127.0.0.1', 'localhost'].includes(ws.hostname)
            && Number(ws.port) === cfg.port
              ? v : null,
          );
        } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(new Error('CDP ping timeout')); });
  });
}

export async function tcpListening(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const end = (result) => { s.destroy(); resolve(result); };
    s.setTimeout(1000);
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
    s.once('timeout', () => end(false));
  });
}

export function portListed(cfg) {
  if (process.platform !== 'win32') return { known: false, listening: false };
  try {
    const text = execFileSync('netstat.exe', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 12000, windowsHide: true });
    const rows = text.split(/\r?\n/).map((x) => x.trim().split(/\s+/));
    const lines = rows.filter((x) => x[0]?.toUpperCase() === 'TCP' && x[1]?.endsWith(`:${cfg.port}`) && x[3]?.toUpperCase() === 'LISTENING');
    return { known: true, listening: lines.length > 0, pids: lines.map((x) => Number(x[4])).filter(Number.isInteger) };
  } catch {
    return { known: false, listening: false };
  }
}

export const lockPath = (cfg) => path.join(cfg.baseDir, `lifecycle-${cfg.port}.lock`);
export const ownerPath = (cfg) => path.join(cfg.baseDir, `owner-${cfg.port}.json`);

export function acquireLock(cfg) {
  fs.mkdirSync(cfg.baseDir, { recursive: true });
  const pathname = lockPath(cfg);
  try {
    const fd = fs.openSync(pathname, 'wx', 0o600);
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, time: Date.now() }));
    fs.closeSync(fd);
    return { ok: true, release: () => { try { fs.unlinkSync(pathname); } catch { /* ignore */ } } };
  } catch (e) {
    if (e.code !== 'EEXIST') return { ok: false, error: `LOCK_ERROR: ${e.message}` };
    try {
      const item = JSON.parse(fs.readFileSync(pathname, 'utf8'));
      if (Date.now() - item.time > 180000 && Number.isInteger(item.pid) && item.pid > 0) {
        let alive = true;
        try { process.kill(item.pid, 0); } catch (err) { if (err.code === 'ESRCH') alive = false; }
        if (!alive) { fs.unlinkSync(pathname); return acquireLock(cfg); }
      }
    } catch { /* ignore */ }
    return { ok: false, error: 'LOCK_BUSY: another lifecycle operation may be running' };
  }
}

export function readOwner(cfg) {
  try { return JSON.parse(fs.readFileSync(ownerPath(cfg), 'utf8')); } catch { return null; }
}

export function writeOwner(cfg, holder, pageTargetIds) {
  const state = {
    schema: 1, pid: holder.pid, startId: holder.startId, commandLine: holder.commandLine,
    chrome: cfg.chrome, profile: cfg.profile, profileDirectory: cfg.profileDirectory,
    port: cfg.port, pageTargetIds,
  };
  const tmp = `${ownerPath(cfg)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, ownerPath(cfg));
}
