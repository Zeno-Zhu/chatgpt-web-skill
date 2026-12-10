// chatgpt-web · 状态文件、互斥锁、slot 作用域与跨平台路径规范化
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { slotName } from '../slot-page.mjs';

export const STATE_DIR = process.env.CHATGPT_STATE_DIR || path.join(os.homedir(), '.chatgpt-web');
const STALE_MS = 15 * 60 * 1000;

let activeSlot = null;
let scopeStr = '';

export function initScope(scope) { scopeStr = scope || ''; }
export function setActiveSlot(value) { activeSlot = slotName(value); }
export function getActiveSlot() { return activeSlot; }
export function slotScope() { return scopeStr; }

export function scopedStateFile(stem) {
  return path.join(STATE_DIR, `${stem}${scopeStr}${activeSlot ? `-${activeSlot}` : ''}.json`);
}

export function normalizeUserPath(p) {
  if (typeof p !== 'string' || !p) return p;
  if (process.platform !== 'win32') return p;
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(p);
  return m ? `${m[1].toUpperCase()}:/${m[2]}` : p;
}

export function requireDriveAbsolute(p, what = '路径') {
  if (process.platform !== 'win32') return p;
  const s = String(p == null ? '' : p);
  if (/^[a-zA-Z]:[\\/]/.test(s)) return s;
  throw new Error(
    `PATH_NOT_DRIVE_ABSOLUTE: ${what} "${s}" 在 Windows 上必须是盘符绝对路径（如 C:/Users/me/out）。`
    + ' Git Bash 的 /c/... 会被自动纠正；"\\\\" 开头或 /tmp/... 这类会被解析成 <当前盘符>:\\tmp\\...，故直接拒绝。',
  );
}

// 统一纠正环境变量 CHATGPT_OUT_DIR（在各命令读取前生效）
{
  const rawOut = process.env.CHATGPT_OUT_DIR;
  if (rawOut) {
    const fixedOut = normalizeUserPath(rawOut);
    if (fixedOut !== rawOut) {
      process.env.CHATGPT_OUT_DIR = fixedOut;
      process.stderr.write(`[chatgpt-web] CHATGPT_OUT_DIR: ${rawOut} → ${fixedOut}（Git Bash 盘符形式已纠正）\n`);
    }
  }
}

export function readTabs() {
  try { return JSON.parse(fs.readFileSync(scopedStateFile('tabs'), 'utf8')); } catch { return {}; }
}

export function writeTabs(obj) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(scopedStateFile('tabs'), JSON.stringify(obj, null, 2));
}

export function acquireLock(job = 'unknown') {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const file = scopedStateFile('lock');
  let stoleFrom = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx');
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, job, at: new Date().toISOString(), stoleFrom })); }
      finally { fs.closeSync(fd); }
      return stoleFrom ? { ok: true, stole: true, from: stoleFrom } : { ok: true };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let cur;
      try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { cur = null; }
      const age = cur?.at ? Date.now() - new Date(cur.at).getTime() : Infinity;
      const alive = cur?.pid && (() => { try { process.kill(cur.pid, 0); return true; } catch { return false; } })();
      if (alive && age < STALE_MS) return { ok: false, holder: cur };
      stoleFrom = cur;
      try { fs.unlinkSync(file); } catch { /* 另一个进程可能已处理 */ }
    }
  }
  return { ok: false, holder: { job: 'lock-race', pid: null } };
}

export function releaseLock() {
  const file = scopedStateFile('lock');
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cur.pid === process.pid) fs.rmSync(file, { force: true });
  } catch { /* 忽略 */ }
}
