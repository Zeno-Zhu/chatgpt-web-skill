// chatgpt-web · 浏览器与页面基础层（确定性，不含业务判断）
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { resolveBinding } from './config.mjs';
import { scanBrowserProcesses, findCdpInstance, findProfileUser, samePath } from './procs.mjs';
import { SELECTORS } from './compose.mjs';
import { selectSlotPage, selectUnclaimedPage } from './slot-page.mjs';
import {
  STATE_DIR, initScope, setActiveSlot, getActiveSlot, slotScope,
  normalizeUserPath, requireDriveAbsolute, readTabs, writeTabs, acquireLock, releaseLock,
} from './chatgpt/lock-store.mjs';
import { sleep, convIds, waitForCompletion } from './chatgpt/wait-completion.mjs';

export {
  SELECTORS, STATE_DIR, setActiveSlot, getActiveSlot, slotScope,
  normalizeUserPath, requireDriveAbsolute, readTabs, writeTabs, acquireLock, releaseLock,
  sleep, convIds, waitForCompletion,
};

function hashPort(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 500;
  return h;
}

export const SKILL_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const BINDING = resolveBinding({ skillDir: SKILL_DIR });

export const AGENT = BINDING.keys.agent || 'default';
const SCOPE = AGENT === 'default' ? '' : `-${AGENT}`;
initScope(SCOPE);

export const CDP_PORT = Number(BINDING.keys.cdpPort || (9444 + hashPort(SCOPE)));
export const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
export const PROFILE_DIRECTORY = BINDING.keys.profileDirectory || null;
export const PROFILE = BINDING.keys.userDataDir || path.join(os.homedir(), '.chatgpt-web', `profile${SCOPE}`);
export const TABS_FILE = path.join(STATE_DIR, `tabs${SCOPE}.json`);
export const LOCK_FILE = path.join(STATE_DIR, `lock${SCOPE}.json`);

function winCandidates() {
  const bases = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const rels = [
    'Google/Chrome/Application/chrome.exe',
    'Google/Chrome Beta/Application/chrome.exe',
    'Google/Chrome Dev/Application/chrome.exe',
    'Google/Chrome SxS/Application/chrome.exe',
    'Chromium/Application/chrome.exe',
    'Microsoft/Edge/Application/msedge.exe',
    'BraveSoftware/Brave-Browser/Application/brave.exe',
  ];
  const out = [];
  for (const b of bases) for (const r of rels) out.push(path.join(b, r));
  return out;
}

function browserCandidates() {
  return {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ],
    win32: winCandidates(),
    linux: [
      '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium', '/usr/bin/chromium-browser',
      '/snap/bin/chromium', '/usr/bin/microsoft-edge',
    ],
  }[process.platform] || [];
}

export function resolveChrome() {
  const explicit = process.env.CHATGPT_CHROME;
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const c of browserCandidates()) if (c && fs.existsSync(c)) return c;
  return null;
}

export function listInstalledBrowsers() {
  const seen = new Set();
  const out = [];
  for (const c of browserCandidates()) {
    if (!c) continue;
    const k = c.toLowerCase();
    if (seen.has(k) || !fs.existsSync(c)) continue;
    seen.add(k);
    out.push(c);
  }
  return out;
}

export const CHROME = BINDING.keys.browserPath || resolveChrome() || '';
export const CHROME_SOURCE = BINDING.keys.browserPath ? BINDING.sources.browserPath : (CHROME ? 'detected' : 'default');
export const CHROME_MISSING = !!(BINDING.keys.browserPath && !fs.existsSync(String(BINDING.keys.browserPath)));

function ping() {
  return new Promise((resolve) => {
    const req = http.get(`${CDP_URL}/json/version`, { timeout: 1500 }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

export async function cdpAlive() { return (await ping()) !== null; }

async function waitCdp(ms = 25000, shouldStop = () => false) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (shouldStop()) return false;
    if (await cdpAlive()) return true;
    await sleep(400);
  }
  return false;
}

export function checkCdpProfile(port = CDP_PORT, profile = PROFILE) {
  const scan = scanBrowserProcesses();
  if (!scan.supported) return { supported: false, liveProfile: null, matched: null };
  const holder = findCdpInstance(scan.entries, port);
  if (!holder) return { supported: true, liveProfile: null, matched: null };
  return {
    supported: true,
    liveProfile: holder.userDataDir,
    liveProfileDirectory: holder.profileDirectory,
    pid: holder.pid ?? null,
    matched: profile ? samePath(holder.userDataDir, profile) : null,
  };
}

export async function launchChrome({ headless = false, url = null } = {}) {
  if (await cdpAlive()) {
    const check = checkCdpProfile();
    if (check.matched === false) {
      return {
        launched: false, ok: false, reason: 'profile-mismatch',
        liveProfile: check.liveProfile, liveProfileDirectory: check.liveProfileDirectory,
        configured: PROFILE, configuredProfileDirectory: PROFILE_DIRECTORY,
      };
    }
    return { launched: false, reason: 'already-running', profileVerified: check.matched };
  }
  if (!CHROME || CHROME_MISSING) {
    return { launched: false, ok: false, reason: 'chrome-not-found', configured: BINDING.keys.browserPath ?? null };
  }
  const scan = scanBrowserProcesses();
  if (scan.supported) {
    const holder = findProfileUser(scan.entries, PROFILE, { profileDirectory: PROFILE_DIRECTORY });
    if (holder && holder.cdpPort !== CDP_PORT) return { launched: false, ok: false, reason: 'profile-in-use', holder };
  }
  fs.mkdirSync(PROFILE, { recursive: true });
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    ...(PROFILE_DIRECTORY ? [`--profile-directory=${PROFILE_DIRECTORY}`] : []),
    '--no-first-run', '--no-default-browser-check',
    '--disable-features=ChromeWhatsNewUI,CalculateNativeWinOcclusion',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    (url || 'https://chatgpt.com/'),
  ];
  if (headless) args.unshift('--headless=new');
  let spawnError = null;
  const child = spawn(CHROME, args, { detached: true, stdio: 'ignore' });
  child.on('error', (e) => { spawnError = e; });
  child.unref();

  const ok = await waitCdp(60000, () => !!spawnError);
  if (spawnError) return { launched: true, ok: false, reason: 'spawn-failed', detail: spawnError.message };
  if (!ok) {
    return {
      launched: true, ok: false, reason: 'cdp-timeout',
      hint: '浏览器可能仍在启动；先 `status` 复查一次，再决定是否重启（不要反复重拉）',
    };
  }
  return { launched: true, ok: true, reason: 'started', profileVerified: true };
}

export async function connect() {
  if (!(await cdpAlive())) {
    throw new Error(`NO_CDP: 未检测到可调试的 Chrome (${CDP_URL})。请先运行: node scripts/chatgpt.mjs launch`);
  }
  return chromium.connectOverCDP(CDP_URL, { timeout: 20000 });
}

export async function getPage(browser, { create = true } = {}) {
  const slot = getActiveSlot();
  if (slot) return selectSlotPage(browser, slot, { create, scope: SCOPE });
  return selectUnclaimedPage(browser, { create, scope: SCOPE });
}

// 优先检测可见 composer，防止仅命中 SPA 隐藏缓存视图；无可见时回退到已挂载节点。
export async function waitForComposer(page, { timeoutMs = 10000, pollMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  do {
    const vis = await page.locator(SELECTORS.composer).filter({ visible: true }).first().count().catch(() => 0);
    if (vis) return true;
    if (await page.locator(SELECTORS.composer).first().count().catch(() => 0)) return true;
    if (Date.now() < deadline) await sleep(pollMs);
  } while (Date.now() < deadline);
  return false;
}

export async function openNewChat(page) {
  await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForComposer(page, { timeoutMs: 20000, pollMs: 500 });
  return page;
}

export async function isLoggedIn(page, { waitMs = 0, stepMs = 500, ...opts } = {}) {
  const deadline = Date.now() + Math.max(0, waitMs);
  for (;;) {
    if (await waitForComposer(page, { timeoutMs: 0, ...opts })) return true;
    if (/auth\.openai\.com|\/auth\/login/.test(page.url())) return false;
    if (Date.now() >= deadline) return false;
    await sleep(stepMs);
  }
}
