// chatgpt-web · 受控终止（四重校验：PID + 启动时间 + 命令行 + 页面 target）
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { getProcessByPid, samePath } from '../procs.mjs';
import { GPT_URL_RE, pause, freshScan, configOf, probeHttp, acquireLock, readOwner, ownerPath } from './config-net.mjs';
import { matchesBinding, ownershipOf, pageTargets } from './ownership.mjs';

function checkOwner(cfg, owner, holder) {
  if (!owner || owner.schema !== 1) return 'OWNERSHIP_RECORD_MISSING';
  if (!matchesBinding(holder, cfg)) return 'PROCESS_BINDING_MISMATCH';
  if (
    owner.pid !== holder.pid || owner.startId !== holder.startId || owner.commandLine !== holder.commandLine
    || owner.port !== cfg.port || !samePath(owner.profile, cfg.profile) || !samePath(owner.chrome, cfg.chrome)
    || String(owner.profileDirectory).toLowerCase() !== cfg.profileDirectory.toLowerCase()
  ) return 'OWNERSHIP_FINGERPRINT_MISMATCH';
  if (!Array.isArray(owner.pageTargetIds) || owner.pageTargetIds.length !== 1) return 'OWNERSHIP_TARGETS_INVALID';
  return null;
}

async function enumerateExtraTargets(cfg, owner) {
  if (!(await probeHttp(cfg))) return { ok: false, reason: 'CDP_UNRESPONSIVE_CANNOT_CHECK_WINDOWS' };
  let browser;
  let retain = false;
  try {
    browser = await chromium.connectOverCDP(cfg.cdpUrl, { timeout: 10000 });
    const targets = await pageTargets(browser);
    const expected = new Set(owner.pageTargetIds);
    const unexpected = targets.filter((t) => !expected.has(t.id) || !GPT_URL_RE.test(t.url));
    if (targets.length !== expected.size || unexpected.length) {
      return { ok: false, reason: 'FOREIGN_OR_CHANGED_WINDOW', detail: unexpected };
    }
    retain = true;
    return { ok: true, browser };
  } catch (e) {
    return { ok: false, reason: `WINDOW_CHECK_FAILED: ${e.message}` };
  } finally {
    if (browser && !retain) await browser.close().catch(() => {});
  }
}

function forceTerminateWindows(holder) {
  const expected = Buffer.from(JSON.stringify({ pid: holder.pid, startId: holder.startId, commandLine: holder.commandLine }), 'utf8').toString('base64');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$e = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('REPLACE_DATA')) | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class BoundedTerminator {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, int processId);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateProcess(IntPtr processHandle, uint exitCode);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr processHandle);
}
'@
$handle = [BoundedTerminator]::OpenProcess(0x1001, $false, [int]$e.pid)
if ($handle -eq [IntPtr]::Zero) { throw 'OPEN_PROCESS_FAILED' }
try {
  try { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($e.pid)" -ErrorAction Stop }
  catch { $p = Get-WmiObject Win32_Process -Filter "ProcessId=$($e.pid)" -ErrorAction Stop }
  if (!$p) { throw 'PROCESS_DISAPPEARED' }
  if ([string]$p.CommandLine -cne [string]$e.commandLine) { throw 'COMMAND_LINE_CHANGED' }
  $created = if ($p.CreationDate -is [string]) { [Management.ManagementDateTimeConverter]::ToDateTime($p.CreationDate).ToString('o') } else { ([datetime]$p.CreationDate).ToString('o') }
  if ($created -cne [string]$e.startId) { throw 'CREATION_TIME_CHANGED' }
  if (-not [BoundedTerminator]::TerminateProcess($handle, 1)) { throw 'TERMINATE_PROCESS_FAILED' }
  Write-Output 'TERMINATED_EXACT_HANDLE'
} finally { [void][BoundedTerminator]::CloseHandle($handle) }
`.replace('REPLACE_DATA', expected);
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 18000, windowsHide: true });
    return out.includes('TERMINATED_EXACT_HANDLE') ? { ok: true } : { ok: false, error: 'TERMINATION_UNCONFIRMED' };
  } catch (e) {
    return { ok: false, error: `FORCE_TERMINATION_REFUSED: ${e.message}` };
  }
}

function lifecycleMismatch(latest, holder, cfg) {
  if (!latest.supported) return 'SCAN_UNAVAILABLE';
  if (!latest.entry) return 'PROCESS_DISAPPEARED';
  if (latest.entry.startId !== holder.startId) return 'START_ID_CHANGED';
  if (latest.entry.commandLine !== holder.commandLine) return 'COMMAND_LINE_CHANGED';
  if (!matchesBinding(latest.entry, cfg)) {
    if (!samePath(latest.entry.userDataDir, cfg.profile)) return 'USER_DATA_DIR_CHANGED';
    if (latest.entry.cdpPort !== cfg.port) return `CDP_PORT_CHANGED(${latest.entry.cdpPort}!=${cfg.port})`;
    if (String(latest.entry.profileDirectory || 'Default').toLowerCase() !== cfg.profileDirectory.toLowerCase()) return `PROFILE_DIR_CHANGED(${latest.entry.profileDirectory})`;
    if (latest.entry.executablePath && !samePath(latest.entry.executablePath, cfg.chrome)) return 'EXECUTABLE_CHANGED';
    return 'BINDING_UNKNOWN';
  }
  return null;
}

async function waitPidGone(holder, ms = 7000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const now = getProcessByPid(holder.pid);
    if (!now.supported) return false;
    if (!now.entry || now.entry.startId !== holder.startId) return true;
    await pause(300);
  }
  return false;
}

export async function killBoundInstanceIfAny(options = {}) {
  let cfg;
  try { cfg = configOf(options); } catch (e) { return { killed: false, pid: null, refused: [e.message], reason: 'CONFIG_INVALID' }; }
  const lock = acquireLock(cfg);
  if (!lock.ok) return { killed: false, pid: null, refused: [lock.error], reason: 'LOCK_BUSY' };

  let browser = null;
  try {
    const scan = freshScan();
    if (!scan.supported) return { killed: false, pid: null, refused: [scan.reason], reason: 'PROCESS_SCAN_UNAVAILABLE' };
    const { profileHolders } = ownershipOf(scan, cfg);
    if (!profileHolders.length) return { killed: false, pid: null, refused: [], reason: 'NOT_RUNNING' };
    if (profileHolders.length !== 1) return { killed: false, pid: null, refused: ['Multiple main processes use this profile'], reason: 'AMBIGUOUS_INSTANCES' };

    const holder = profileHolders[0];
    const refuse = (reason, detail = reason) => ({ killed: false, pid: holder.pid, refused: [detail], reason });
    const owner = readOwner(cfg);
    const check = checkOwner(cfg, owner, holder);
    if (check) return refuse(check);

    const windows = await enumerateExtraTargets(cfg, owner);
    if (!windows.ok) return refuse(windows.reason, windows.detail || windows.reason);
    browser = windows.browser;

    const m1 = lifecycleMismatch(getProcessByPid(holder.pid), holder, cfg);
    if (m1) return refuse('PID_REUSE_OR_BINDING_CHANGED', m1);

    try {
      const s = await browser.newBrowserCDPSession();
      await s.send('Browser.close').catch(() => {});
    } catch { /* ignore */ }

    if (await waitPidGone(holder)) {
      try { fs.unlinkSync(ownerPath(cfg)); } catch { /* ignore */ }
      return { killed: true, pid: holder.pid, refused: [], reason: 'GRACEFUL_CDP_CLOSE' };
    }
    if (options.force !== true) return refuse('GRACEFUL_CLOSE_FAILED', 'Browser.close 没有完成关闭；没有执行强制终止。');

    const freshWindows = await enumerateExtraTargets(cfg, owner);
    if (!freshWindows.ok) return refuse('FOREIGN_WINDOWS_NOT_EXCLUDED', freshWindows.reason);
    await freshWindows.browser.close().catch(() => {});
    if (process.platform !== 'win32') return refuse('ATOMIC_FORCE_UNSUPPORTED', '当前平台无基于进程句柄的安全终止实现。');

    const m2 = lifecycleMismatch(getProcessByPid(holder.pid), holder, cfg);
    if (m2) return refuse('PID_REUSE_OR_BINDING_CHANGED', m2);
    const terminated = forceTerminateWindows(holder);
    if (!terminated.ok) return refuse('FORCE_TERMINATION_REFUSED', terminated.error);
    if (!(await waitPidGone(holder, 4000))) return refuse('FORCE_TERMINATION_UNCONFIRMED');

    try { fs.unlinkSync(ownerPath(cfg)); } catch { /* ignore */ }
    return { killed: true, pid: holder.pid, refused: [], reason: 'EXACT_HANDLE_TERMINATED' };
  } finally {
    if (browser) await browser.close().catch(() => {});
    lock.release();
  }
}
