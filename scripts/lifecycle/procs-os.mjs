// chatgpt-web · 跨平台浏览器进程扫描（Windows CIM/WMI · Linux procfs · macOS ps）
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const BROWSER_EXE_RE = /(?:^|[\\/])(chrome|chromium|msedge|brave)(?:\.exe)?(?=[\s"\x27]|$)/i;
const BROWSER_UNIX_RE = /(?:^|[\\/])(google-chrome(?:-stable)?|chromium(?:-browser)?|microsoft-edge|brave-browser|Google Chrome)(?=[\s"\x27]|$)/i;

export function isBrowserCmd(cmd) {
  return BROWSER_EXE_RE.test(cmd) || BROWSER_UNIX_RE.test(cmd);
}

function windowsScan(parseCmdline) {
  const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$filter = "Name='chrome.exe' OR Name='chromium.exe' OR Name='msedge.exe' OR Name='brave.exe'"
try {
  $items = @(Get-CimInstance Win32_Process -Filter $filter -ErrorAction Stop)
  $provider = 'CIM'
} catch {
  try {
    $items = @(Get-WmiObject Win32_Process -Filter $filter -ErrorAction Stop)
    $provider = 'WMI'
  } catch {
    throw "CIM_AND_WMI_FAILED: $($_.Exception.Message)"
  }
}
$rows = @($items | ForEach-Object {
  [pscustomobject]@{
    pid = [int]$_.ProcessId
    commandLine = [string]$_.CommandLine
    executablePath = [string]$_.ExecutablePath
    startId = $(
      if ($_.CreationDate) {
        if ($_.CreationDate -is [string]) {
          [Management.ManagementDateTimeConverter]::ToDateTime($_.CreationDate).ToString('o')
        } else { ([datetime]$_.CreationDate).ToString('o') }
      } else { $null }
    )
  }
})
[pscustomobject]@{ provider = $provider; entries = $rows } | ConvertTo-Json -Depth 5 -Compress
`;
  try {
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
    const result = JSON.parse(output.trim());
    const raw = Array.isArray(result.entries) ? result.entries : (result.entries ? [result.entries] : []);
    const unidentifiable = raw.filter((r) => !r.commandLine && !r.executablePath);
    const identifiable = raw.filter((r) => r.commandLine || r.executablePath);
    const missing = identifiable.filter((r) => !r.commandLine || !r.startId);
    if (missing.length) {
      return {
        supported: false, entries: [], reason: 'PROCESS_METADATA_INCOMPLETE',
        provider: result.provider, missingCount: missing.length, totalCount: raw.length,
      };
    }
    return {
      supported: true, provider: result.provider, skippedUnidentifiable: unidentifiable.length,
      entries: identifiable.map((r) => parseCmdline(r.commandLine, r)).filter((e) => isBrowserCmd(e.commandLine)),
    };
  } catch (e) {
    return { supported: false, entries: [], reason: 'PROCESS_SCAN_UNAVAILABLE', detail: e.message };
  }
}

function linuxStartId(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const close = stat.lastIndexOf(')');
  if (close === -1) throw new Error('malformed proc stat');
  return stat.slice(close + 2).trim().split(/\s+/)[19] || null;
}

function linuxScan(parseCmdline) {
  const entries = [];
  try {
    for (const name of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      let comm;
      try { comm = fs.readFileSync(`/proc/${name}/comm`, 'utf8').trim(); }
      catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ESRCH') continue;
        return { supported: false, entries: [], reason: 'PROCESS_SCAN_UNAVAILABLE' };
      }
      if (!/^(chrome|chromium|msedge|brave|google-chrome|microsoft-edge|brave-browser)$/.test(comm)) continue;
      try {
        const raw = fs.readFileSync(`/proc/${name}/cmdline`, 'utf8');
        if (!raw) continue;
        const argv = raw.split('\0').filter(Boolean);
        const commandLine = argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
        const startId = linuxStartId(name);
        if (!startId) return { supported: false, entries: [], reason: 'PROCESS_METADATA_INCOMPLETE' };
        entries.push(parseCmdline(commandLine, { pid: Number(name), startId, executablePath: argv[0] }));
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ESRCH') continue;
        return { supported: false, entries: [], reason: 'PROCESS_METADATA_INCOMPLETE', detail: e.message };
      }
    }
    return { supported: true, provider: 'procfs', entries };
  } catch (e) {
    return { supported: false, entries: [], reason: 'PROCESS_SCAN_UNAVAILABLE', detail: e.message };
  }
}

function darwinScan(parseCmdline) {
  try {
    const out = execFileSync('ps', ['-ww', '-axo', 'pid=,lstart=,command='], {
      encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    });
    const entries = [];
    for (const line of out.split(/\r?\n/)) {
      const match = line.match(/^\s*(\d+)\s+(.{24})\s+(.+)$/);
      if (!match || !isBrowserCmd(match[3])) continue;
      entries.push(parseCmdline(match[3], { pid: Number(match[1]), startId: match[2].trim() }));
    }
    return { supported: true, provider: 'ps', entries };
  } catch (e) {
    return { supported: false, entries: [], reason: 'PROCESS_SCAN_UNAVAILABLE', detail: e.message };
  }
}

export function rawPlatformScan(parseCmdline) {
  if (process.platform === 'win32') return windowsScan(parseCmdline);
  if (process.platform === 'linux') return linuxScan(parseCmdline);
  if (process.platform === 'darwin') return darwinScan(parseCmdline);
  return { supported: false, entries: [], reason: 'UNSUPPORTED_PLATFORM' };
}
