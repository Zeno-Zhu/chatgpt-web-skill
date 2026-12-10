// chatgpt-web · Chromium 进程参数解析、路径比对与缓存扫描（fail-closed）
import fs from 'node:fs';
import path from 'node:path';
import { rawPlatformScan } from './lifecycle/procs-os.mjs';

const CHILD_RE = /(?:^|\s)--type(?:=|\s)/i;

function unquote(v) {
  return String(v ?? '').trim().replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, a, b) => a ?? b);
}

function flagValue(cmd, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(
    `(?:^|\\s)--${escaped}(?:=(?:"([^"]*)"|'([^']*)'|([^\\s]+))|\\s+(?:"([^"]*)"|'([^']*)'|([^\\s]+)))`,
    'i',
  );
  const m = String(cmd).match(rx);
  return m ? (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? null) : null;
}

export function parseCmdline(commandLine, { pid = null, startId = null, executablePath = null } = {}) {
  const rawPort = flagValue(commandLine, 'remote-debugging-port');
  const port = rawPort !== null && /^\d+$/.test(rawPort) ? Number(rawPort) : null;
  return {
    pid: Number.isSafeInteger(Number(pid)) && Number(pid) > 0 ? Number(pid) : null,
    startId: startId ? String(startId) : null,
    executablePath: executablePath || null,
    commandLine: String(commandLine || ''),
    userDataDir: flagValue(commandLine, 'user-data-dir'),
    profileDirectory: flagValue(commandLine, 'profile-directory'),
    cdpPort: port && port <= 65535 ? port : null,
    child: CHILD_RE.test(commandLine),
  };
}

function canonical(p) {
  if (!p || typeof p !== 'string') return null;
  const value = unquote(p);
  try {
    const resolved = fs.realpathSync.native(value);
    return process.platform === 'win32'
      ? path.win32.normalize(resolved).replace(/[\\/]+$/, '').toLowerCase()
      : path.posix.normalize(resolved).replace(/\/+$/, '');
  } catch {
    if (process.platform === 'win32' || /^[a-z]:[\\/]/i.test(value)) {
      return path.win32.normalize(value).replace(/[\\/]+$/, '').toLowerCase();
    }
    return path.resolve(value).replace(/\/+$/, '');
  }
}

export function samePath(a, b) {
  const x = canonical(a);
  const y = canonical(b);
  return !!x && !!y && x === y;
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

let cache = null;
let cacheAt = 0;

export function scanBrowserProcesses({ cacheMs = 2000, attempts = 3 } = {}) {
  if (cache && cacheMs > 0 && Date.now() - cacheAt < cacheMs) return cache;
  let result = rawPlatformScan(parseCmdline);
  for (let i = 1; i < Math.max(1, attempts) && !result.supported; i++) {
    sleepSync(120 * i);
    result = rawPlatformScan(parseCmdline);
  }
  cache = result;
  cacheAt = Date.now();
  return result;
}

export function findCdpInstance(entries, port) {
  return entries.find((e) => !e.child && e.cdpPort === Number(port)) || null;
}

export function findProfileUser(entries, userDataDir, { profileDirectory = null } = {}) {
  const hits = entries.filter((e) => !e.child && samePath(e.userDataDir, userDataDir));
  if (!hits.length) return null;
  if (profileDirectory) {
    const exact = hits.find((e) => (e.profileDirectory || 'Default').toLowerCase() === String(profileDirectory).toLowerCase());
    if (exact) return exact;
  }
  return hits[0];
}

export function getProcessByPid(pid) {
  const scan = scanBrowserProcesses({ cacheMs: 0 });
  if (!scan.supported) return { supported: false, entry: null, reason: scan.reason };
  return { supported: true, entry: scan.entries.find((e) => e.pid === Number(pid) && !e.child) || null };
}
