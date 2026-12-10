// chatgpt-web · 多渠道公共运行层（代理净化、绑定、信封、CDP、弹窗与登录判定）
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '127.0.0.1,localhost';
process.env.no_proxy = '127.0.0.1,localhost';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';

export const PROTOCOL_VERSION = '1';
export const CONFIG_FILE = process.env.CHATGPT_CONFIG || path.join(os.homedir(), '.chatgpt-web', 'config.json');
export const STATE_DIR = path.join(os.homedir(), '.chatgpt-web');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function resolveBinding(spec) {
  const cfg = readJson(CONFIG_FILE) || {};
  const scoped = (cfg.targets && cfg.targets[spec.target]) || {};
  const env = spec.envPrefix;
  const flatOk = spec.flatFallback === true;
  const pick = (k, dflt) => process.env[`${env}_${k.toUpperCase()}`] || scoped[k] || (flatOk ? cfg[k] : undefined) || dflt;
  return {
    browserPath: pick('browserPath', spec.browserPath),
    userDataDir: pick('userDataDir', path.join(os.homedir(), '.chatgpt-web', spec.target)),
    profileDirectory: pick('profileDirectory', 'Default'),
    cdpPort: Number(pick('cdpPort', spec.cdpPort)),
    launcher: pick('launcher', spec.launcher || null),
    source: scoped.browserPath ? `config:targets.${spec.target}` : (flatOk && cfg.browserPath ? 'config:flat' : 'spec-default'),
  };
}

const SUCCESS = new Set(['OK', 'LAUNCHED', 'SENT', 'READY', 'DONE', 'NEW_CHAT', 'MODES_SET', 'NO_CHANGE', 'LOGGED_IN']);
const STATES = {
  OK: 'SUCCESS', LAUNCHED: 'SUCCESS', SENT: 'SUCCESS', READY: 'SUCCESS', DONE: 'SUCCESS',
  NEW_CHAT: 'SUCCESS', MODES_SET: 'SUCCESS', NO_CHANGE: 'SUCCESS', LOGGED_IN: 'SUCCESS',
  CDP_DOWN: 'FAILED', NOT_LOGGED_IN: 'FAILED', NO_COMPOSER: 'FAILED', SEND_FAILED: 'FAILED',
  MODE_NOT_FOUND: 'FAILED', TIMEOUT: 'FAILED', BAD_ARGS: 'FAILED', BROWSER_MISSING: 'FAILED',
  INTERNAL: 'FAILED',
};

export function makeEmitter(spec, binding, cdpUrl) {
  return function emit(code, extra = {}) {
    const state = STATES[code] || (SUCCESS.has(code) ? 'SUCCESS' : 'FAILED');
    const env = {
      protocol_version: PROTOCOL_VERSION, ok: state === 'SUCCESS', code, state,
      target: spec.target, cdp_url: cdpUrl, request_id: crypto.randomUUID(),
      ts: new Date().toISOString(), ...extra,
    };
    process.stdout.write(`${JSON.stringify(env, null, 2)}\n`);
    process.exit(env.ok ? 0 : 1);
  };
}

export function makeCdp(binding) {
  const cdpUrl = `http://127.0.0.1:${binding.cdpPort}`;
  function pingOnce() {
    return new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: binding.cdpPort, path: '/json/version', timeout: 1500 }, (res) => {
        let d = '';
        res.on('data', (c) => { d += c; });
        res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve(null); } });
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  }
  async function waitCdp(ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const v = await pingOnce(); if (v && v.Browser) return v; await sleep(500); }
    return null;
  }
  return { cdpUrl, pingOnce, waitCdp };
}

export async function launch(binding, spec, { timeoutMs = 40000, waitCdp = null } = {}) {
  if (!fs.existsSync(binding.browserPath)) return { ok: false, reason: 'browser-missing', path: binding.browserPath };
  const cmdPath = binding.launcher || path.join(STATE_DIR, `start-${spec.target}.cmd`);
  if (fs.existsSync(cmdPath)) {
    await new Promise((resolve) => { execFile('explorer.exe', [cmdPath], { windowsHide: true }, () => resolve()); setTimeout(resolve, 1200); });
  }
  const args = [
    `--remote-debugging-port=${binding.cdpPort}`,
    `--user-data-dir=${binding.userDataDir}`,
    `--profile-directory=${binding.profileDirectory}`,
    '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--start-maximized',
  ];
  if (spec.url) args.push(spec.url);
  const child = spawn(binding.browserPath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  const waitForCdp = waitCdp || makeCdp(binding).waitCdp;
  const ver = await waitForCdp(timeoutMs);
  return ver ? { ok: true, browser: ver.Browser } : { ok: false, reason: 'cdp-timeout' };
}

export async function closeBrowserCleanly(browser) {
  try {
    const s = await browser.newBrowserCDPSession();
    await s.send('Browser.close').catch(() => {});
  } catch { /* ignore */ }
}

export async function dismissOverlays(page, spec) {
  const hit = [];
  for (const sel of spec.dismiss || []) {
    const loc = page.locator(sel);
    const n = await loc.count().catch(() => 0);
    let clicked = false;
    for (let i = 0; i < n; i++) {
      const el = loc.nth(i);
      if (!(await el.isVisible().catch(() => false))) continue;
      await el.click({ timeout: 3000 }).catch(() => {});
      clicked = true;
    }
    if (clicked) { hit.push(sel); await sleep(600); }
  }
  return hit;
}

export async function getPage(ctx, spec, { create = true, reuseHost = true } = {}) {
  const host = (() => { try { return new URL(spec.url).host; } catch { return null; } })();
  let page = ctx.pages().find((p) => !/^devtools:/.test(p.url()) && !p.url().startsWith('chrome-extension://')
    && (!reuseHost || !host || p.url().includes(host)));
  if (!page && create) {
    page = ctx.pages().find((p) => !/^devtools:/.test(p.url()) && !p.url().startsWith('chrome-extension://')) || (await ctx.newPage());
    await page.goto(spec.url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(spec.settleMs || 5000);
  }
  return page;
}

export async function loginState(page, spec) {
  if (spec.login?.probe) {
    const r = await page.evaluate(new Function('spec', spec.login.probe), null).catch(() => null);
    if (r) return r;
  }
  return page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (e) => (e.innerText || '').replace(/\s+/g, ' ').trim();
    const signIn = [...document.querySelectorAll('button,a,[role="button"],div')].filter(vis)
      .some((e) => /^(登录|登入|Sign in|Log in)$/.test(txt(e)));
    const onAuthPage = /\/(scan|login|signin|sign-in|auth|passport|sso)\b/i.test(location.pathname);
    return { loggedIn: !signIn && !onAuthPage, via: 'signin-absence+url', signInButtonVisible: signIn, onAuthPage, url: location.href };
  });
}
