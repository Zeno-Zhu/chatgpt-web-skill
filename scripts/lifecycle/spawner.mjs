// chatgpt-web · Chrome 启动通道（direct / Windows 计划任务 / WMI）与已归属 CDP 等待
import { spawn, execFileSync } from 'node:child_process';
import { scanBrowserProcesses, samePath } from '../procs.mjs';
import { DEFAULT_URL, pause, probeHttp } from './config-net.mjs';
import { matchesBinding, ownershipOf } from './ownership.mjs';

export function chromeArgs(cfg, options) {
  const args = [
    `--remote-debugging-port=${cfg.port}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${cfg.profile}`,
    `--profile-directory=${cfg.profileDirectory}`,
    '--no-first-run', '--no-default-browser-check',
    '--disable-features=ChromeWhatsNewUI,CalculateNativeWinOcclusion',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    options.url || DEFAULT_URL,
  ];
  if (options.headless === true) args.unshift('--headless=new');
  return args;
}

function spawnDirect(cfg, args) {
  return new Promise((resolve) => {
    const child = spawn(cfg.chrome, args, { detached: true, stdio: 'ignore', windowsHide: false });
    const pid = child.pid || null;
    let completed = false;
    const finish = (x) => { if (completed) return; completed = true; resolve(x); };
    child.once('error', (e) => finish({ ok: false, pid, detail: e.message }));
    child.once('spawn', () => { child.unref(); finish({ ok: true, pid }); });
  });
}

function spawnViaWmi(cfg, args) {
  const quote = (a) => (/\s/.test(a) ? `"${a}"` : a);
  const full = [cfg.chrome, ...args].map(quote).join(' ');
  const b64 = Buffer.from(full, 'utf8').toString('base64');
  const ps = `$c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')); `
    + '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=$c}; '
    + '$r | ConvertTo-Json -Compress';
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 20000, windowsHide: true,
    });
    const r = JSON.parse(String(out).trim());
    const pid = Number(r.ProcessId);
    if (r.ReturnValue === 0 && Number.isSafeInteger(pid) && pid > 0) return { ok: true, pid, via: 'wmi' };
    return { ok: false, pid: null, via: 'wmi', detail: `WMI_RETURN_${r.ReturnValue}` };
  } catch (e) {
    return { ok: false, pid: null, via: 'wmi', detail: e.message };
  }
}

export function readScheduledTask(name) {
  const safe = String(name).replace(/'/g, "''");
  const ps = `$ErrorActionPreference='Stop'; `
    + `$t = Get-ScheduledTask -TaskName '${safe}' -ErrorAction Stop; `
    + `$a = $t.Actions | Where-Object { $_.Execute } | Select-Object -First 1; `
    + `[pscustomobject]@{ name=$t.TaskName; state=[string]$t.State; execute=[string]$a.Execute; arguments=[string]$a.Arguments } | ConvertTo-Json -Compress`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    return JSON.parse(String(out).trim());
  } catch { return null; }
}

function startScheduledTask(name) {
  const safe = String(name).replace(/'/g, "''");
  const ps = `$ErrorActionPreference='Stop'; Start-ScheduledTask -TaskName '${safe}'; 'STARTED'`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    return String(out).includes('STARTED');
  } catch { return false; }
}

export function taskMatchesBinding(task, cfg) {
  if (!task || !task.execute || !samePath(task.execute, cfg.chrome)) return false;
  const args = String(task.arguments || '');
  if (!new RegExp(`--remote-debugging-port=${cfg.port}(\\s|$)`).test(args)) return false;
  const m = args.match(/--user-data-dir=(?:"([^"]*)"|'([^']*)'|(\S+))/i);
  const dir = m ? (m[1] ?? m[2] ?? m[3]) : null;
  if (!dir || !samePath(dir, cfg.profile)) return false;
  const pd = args.match(/--profile-directory=(?:"([^"]*)"|'([^']*)'|(\S+))/i);
  const pdVal = pd ? (pd[1] ?? pd[2] ?? pd[3]) : 'Default';
  return String(pdVal).toLowerCase() === cfg.profileDirectory.toLowerCase();
}

function spawnViaTask(cfg, options) {
  const name = options.launchTask || process.env.CHATGPT_LAUNCH_TASK || `ChatGPT-CDP-${cfg.port}`;
  const task = readScheduledTask(name);
  if (!task) return { ok: false, pid: null, via: 'task', detail: `TASK_NOT_FOUND(${name})` };
  if (!taskMatchesBinding(task, cfg)) {
    return { ok: false, pid: null, via: 'task', detail: `TASK_BINDING_MISMATCH(${name}): 该计划任务启动的不是绑定的浏览器/profile/端口，已拒绝执行。` };
  }
  if (!startScheduledTask(name)) return { ok: false, pid: null, via: 'task', detail: `TASK_START_FAILED(${name})` };
  return { ok: true, pid: null, via: 'task', taskName: task.name };
}

export async function spawnChrome(cfg, options) {
  const mode = String(options.spawnMode || process.env.CHATGPT_SPAWN_MODE || 'auto').toLowerCase();
  const args = chromeArgs(cfg, options);
  if (process.platform === 'win32' && (mode === 'auto' || mode === 'task')) {
    const task = spawnViaTask(cfg, options);
    if (task.ok || mode === 'task') return task;
    return { ...(await spawnDirect(cfg, args)), via: 'direct', taskSkipped: task.detail };
  }
  if (mode === 'wmi' && process.platform === 'win32') return spawnViaWmi(cfg, args);
  return { ...(await spawnDirect(cfg, args)), via: 'direct' };
}

export async function waitForOwnedCdp(cfg, timeoutMs, ownPid = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeHttp(cfg)) {
      const scan = scanBrowserProcesses({ cacheMs: 0, attempts: 1 });
      if (!scan.supported) { await pause(500); continue; }
      const { portHolders } = ownershipOf(scan, cfg);
      if (portHolders.length === 1 && matchesBinding(portHolders[0], cfg) && (ownPid === null || portHolders[0].pid === ownPid)) {
        return { ok: true, holder: portHolders[0] };
      }
      return { ok: false, reason: 'CDP_OWNERSHIP_CHANGED' };
    }
    await pause(500);
  }
  return {
    ok: false, reason: 'LAUNCH_TIMEOUT',
    hint: 'Chrome 起来了但 60s 内没能完成"端口 + profile + 进程身份"三重校验。先重跑一次 ensure 复查，不要重复 launch。',
  };
}
