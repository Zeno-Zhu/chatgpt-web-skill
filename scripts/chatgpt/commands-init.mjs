// chatgpt-web · 机器级绑定初始化与只读配置查询
import fs from 'node:fs';
import { BINDING, SKILL_DIR, listInstalledBrowsers } from '../lib.mjs';
import { CONFIG_FILE, readConfig, writeConfig, describeBinding, detectProfiles, resolveBinding } from '../config.mjs';
import { scanBrowserProcesses, samePath } from '../procs.mjs';

export async function cmdInit(args) {
  const wantBrowser = typeof args.browser === 'string' ? args.browser : null;
  const wantProfile = typeof args['user-data-dir'] === 'string' ? args['user-data-dir'] : null;
  const wantProfileDir = typeof args['profile-directory'] === 'string' ? args['profile-directory'] : null;
  const wantPort = args.port !== undefined ? Number(args.port) : undefined;
  const wantAgent = typeof args.agent === 'string' ? args.agent : null;
  const dryRun = args['dry-run'] === true;
  const force = args.force === true;

  const cur = readConfig(CONFIG_FILE);
  const patch = {};
  if (wantBrowser) patch.browserPath = wantBrowser;
  if (wantProfile) patch.userDataDir = wantProfile;
  if (wantProfileDir) patch.profileDirectory = wantProfileDir;
  if (wantPort !== undefined && !Number.isNaN(wantPort)) patch.cdpPort = wantPort;
  if (wantAgent) patch.agent = wantAgent;

  if (!Object.keys(patch).length) {
    const scan = scanBrowserProcesses();
    const runningDirs = scan.supported
      ? [...new Set(scan.entries.map((e) => e.userDataDir).filter(Boolean))]
      : [];
    const profiles = detectProfiles({ extraDirs: runningDirs });
    const browsers = listInstalledBrowsers();
    const scored = profiles
      .map((p) => ({
        p,
        score: (p.chatgptTrace === true ? 4 : 0) + (p.defaultUserDataDir ? -4 : 0)
          + (runningDirs.some((d) => samePath(d, p.userDataDir)) ? 2 : 0),
      }))
      .sort((a, b) => b.score - a.score);
    const best = scored.length ? scored[0].p : null;
    const suggested = best && best.chatgptTrace === true && !best.defaultUserDataDir ? best : null;
    return {
      ok: true, wrote: false, configFile: CONFIG_FILE, configExists: cur.exists,
      detected: {
        browsers, runningUserDataDirs: runningDirs, profiles,
        processScan: scan.supported ? 'supported' : `unsupported(${process.platform})`,
      },
      warnings: [
        ...(profiles.some((p) => p.defaultUserDataDir && p.chatgptTrace === true)
          ? ['检测到默认 Chrome profile 里有 ChatGPT 痕迹：Chrome 136+ 不允许默认 user-data-dir 开调试端口，需使用非默认目录']
          : []),
        ...(profiles.some((p) => p.cookiesLocked)
          ? ['有 profile 的 Cookies 正被运行中的浏览器独占，只能用无锁痕迹（IndexedDB/Local Storage）判断']
          : []),
      ],
      suggestion: suggested
        ? {
          browserPath: browsers[0] || null, userDataDir: suggested.userDataDir,
          profileDirectory: suggested.profileDirectory, evidence: suggested.chatgptEvidence,
          reason: '这个 profile 有 ChatGPT 使用痕迹，且不是默认目录（能开调试端口）',
        }
        : null,
      nextAction: suggested
        ? `chatgpt-web init --browser "${browsers[0] || '<chrome.exe>'}" --user-data-dir "${suggested.userDataDir}"${suggested.profileDirectory ? ` --profile-directory "${suggested.profileDirectory}"` : ''}`
        : '没探测到可用的非默认已登录 profile：请手工指定 init --browser <chrome.exe> --user-data-dir <已登录 GPT 的 profile 目录>',
    };
  }

  if (cur.error) {
    return { ok: false, error: 'CONFIG_ERROR', configFile: CONFIG_FILE, detail: cur.error, hint: '先修好这个 JSON，或删掉它再 init' };
  }
  const conflicts = Object.entries(patch)
    .filter(([k, v]) => cur.data[k] !== undefined && String(cur.data[k]) !== String(v))
    .map(([k, v]) => ({ key: k, existing: cur.data[k], wanted: v }));
  if (conflicts.length && !force) {
    return {
      ok: false, error: 'CONFIG_ERROR', configFile: CONFIG_FILE,
      conflicts, existing: cur.data,
      hint: '已有绑定且与本次不同：确认要改就加 --force（不会自动覆盖）',
    };
  }
  const problems = [];
  if (patch.browserPath && !fs.existsSync(patch.browserPath)) problems.push({ key: 'browserPath', value: patch.browserPath, reason: '文件不存在' });
  if (patch.userDataDir && !fs.existsSync(patch.userDataDir)) problems.push({ key: 'userDataDir', value: patch.userDataDir, reason: '目录不存在' });
  if (problems.length) {
    return { ok: false, error: 'CONFIG_ERROR', problems, hint: '路径写错了？先跑 chatgpt-web init（不带参数）看探测结果' };
  }
  if (dryRun) {
    return { ok: true, wrote: false, dryRun: true, configFile: CONFIG_FILE, wouldWrite: { ...cur.data, ...patch } };
  }
  const saved = writeConfig(patch, CONFIG_FILE);
  const fresh = resolveBinding({ file: CONFIG_FILE, skillDir: SKILL_DIR });
  return {
    ok: true, wrote: true, configFile: saved.file, config: saved.data,
    effective: fresh.keys, sources: fresh.sources,
    nextAction: 'chatgpt-web launch && chatgpt-web doctor',
    note: '这份配置是机器专属的，放在用户主目录，不会进 git，也不会被 skill 更新覆盖',
  };
}

export async function cmdConfig() {
  const cfg = readConfig(CONFIG_FILE);
  const scan = scanBrowserProcesses();
  const running = scan.supported
    ? scan.entries.filter((e) => !e.child && e.userDataDir)
      .map((e) => ({ userDataDir: e.userDataDir, profileDirectory: e.profileDirectory, cdpPort: e.cdpPort }))
    : [];
  return {
    ok: !cfg.error,
    error: cfg.error || undefined,
    configFile: CONFIG_FILE, configExists: cfg.exists, config: cfg.data,
    effective: BINDING.keys, sources: BINDING.sources, table: describeBinding(BINDING),
    envOverrides: Object.fromEntries(Object.entries(BINDING.sources).filter(([, s]) => String(s).startsWith('env:'))),
    runningInstances: running,
    processScan: scan.supported ? 'supported' : `unsupported(${process.platform})`,
    detectedBrowsers: listInstalledBrowsers(),
    hint: cfg.exists ? null : '还没有机器配置：chatgpt-web init --browser "<chrome.exe>" --user-data-dir "<已登录 GPT 的 profile 目录>"',
  };
}
