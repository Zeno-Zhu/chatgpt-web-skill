#!/usr/bin/env node
// deepseek.mjs · DeepSeek 网页渠道（确定性执行层）
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
process.env.NO_PROXY = '127.0.0.1,localhost';
process.env.no_proxy = '127.0.0.1,localhost';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { chromium } from 'playwright-core';
import {
  loginState, readToggles, applyToggles, snapshot, newChat,
  conversationId, sendText, waitForDone, readLast,
} from './channel/deepseek-dom.mjs';

const PROTOCOL_VERSION = '1';
const CHAT_URL = 'https://chat.deepseek.com/';
const TARGET = 'deepseek';
const CONFIG_FILE = process.env.CHATGPT_CONFIG || path.join(os.homedir(), '.chatgpt-web', 'config.json');
const STATE_DIR = path.join(os.homedir(), '.chatgpt-web');
const TABS_FILE = path.join(STATE_DIR, 'deepseek-tabs.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function resolveBinding() {
  const cfg = readJson(CONFIG_FILE) || {};
  const scoped = (cfg.targets && cfg.targets[TARGET]) || {};
  const pick = (k, envKey, dflt) => process.env[envKey] || scoped[k] || cfg[k] || dflt;
  return {
    browserPath: pick('browserPath', 'DEEPSEEK_BROWSER', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'),
    userDataDir: pick('userDataDir', 'DEEPSEEK_PROFILE', path.join(os.homedir(), '.chatgpt-web', 'edge-deepseek')),
    profileDirectory: pick('profileDirectory', 'DEEPSEEK_PROFILE_DIRECTORY', 'Default'),
    cdpPort: Number(pick('cdpPort', 'DEEPSEEK_CDP_PORT', 9445)),
    launcher: pick('launcher', 'DEEPSEEK_LAUNCHER', null),
    source: scoped.browserPath ? 'config:targets.deepseek' : (cfg.browserPath ? 'config:flat' : 'default'),
  };
}

const B = resolveBinding();
const CDP_URL = `http://127.0.0.1:${B.cdpPort}`;
const STATES = {
  OK: 'SUCCESS', LAUNCHED: 'SUCCESS', SENT: 'SUCCESS', READY: 'SUCCESS', DONE: 'SUCCESS',
  NEW_CHAT: 'SUCCESS', TOGGLES_SET: 'SUCCESS', NO_CHANGE: 'SUCCESS',
  CDP_DOWN: 'FAILED', NOT_LOGGED_IN: 'FAILED', NO_COMPOSER: 'FAILED', SEND_FAILED: 'FAILED',
  TIMEOUT: 'FAILED', BAD_ARGS: 'FAILED', BROWSER_MISSING: 'FAILED', INTERNAL: 'FAILED',
};

function emit(code, extra = {}) {
  const env = {
    protocol_version: PROTOCOL_VERSION, ok: STATES[code] === 'SUCCESS', code,
    state: STATES[code] || 'FAILED', target: TARGET, request_id: crypto.randomUUID(),
    ts: new Date().toISOString(), ...extra,
  };
  process.stdout.write(`${JSON.stringify(env, null, 2)}\n`);
  process.exit(env.ok ? 0 : 1);
}

function pingOnce() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: B.cdpPort, path: '/json/version', timeout: 1500 }, (res) => {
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

async function launchBrowser({ timeoutMs = 40000 } = {}) {
  if (!fs.existsSync(B.browserPath)) return { ok: false, reason: 'browser-missing', path: B.browserPath };
  const cmdPath = B.launcher || path.join(STATE_DIR, 'start-edge-deepseek.cmd');
  if (fs.existsSync(cmdPath)) {
    await new Promise((resolve) => { execFile('explorer.exe', [cmdPath], { windowsHide: true }, () => resolve()); setTimeout(resolve, 1500); });
  } else {
    const child = spawn(B.browserPath, [
      `--remote-debugging-port=${B.cdpPort}`, `--user-data-dir=${B.userDataDir}`, `--profile-directory=${B.profileDirectory}`,
      '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--start-maximized',
    ], { detached: true, stdio: 'ignore' });
    child.unref();
  }
  const ver = await waitCdp(timeoutMs);
  return ver ? { ok: true, browser: ver.Browser } : { ok: false, reason: 'cdp-timeout' };
}

async function ensureBrowser() {
  if (await pingOnce()) return { launched: false };
  const r = await launchBrowser();
  if (!r.ok) emit(r.reason === 'browser-missing' ? 'BROWSER_MISSING' : 'CDP_DOWN', r);
  return { launched: true, browser: r.browser };
}

async function getPage({ create = true } = {}) {
  const browser = await chromium.connectOverCDP(CDP_URL);
  const ctx = browser.contexts()[0] || (await browser.newContext());
  let page = ctx.pages().find((p) => /chat\.deepseek\.com/.test(p.url()));
  if (!page && create) {
    page = ctx.pages().find((p) => !/^devtools:/.test(p.url())) || (await ctx.newPage());
    await page.goto(CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(4000);
  }
  return { browser, ctx, page };
}

const wantNewChat = (args) => !(args['no-new'] === true || args.new === 'off' || args.new === false);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) out[k] = true;
      else { out[k] = v; i++; }
    } else out._.push(a);
  }
  return out;
}

const CMDS = {
  async status() {
    const ver = await pingOnce();
    if (!ver) return emit('CDP_DOWN', { cdpUrl: CDP_URL, binding: B, hint: '跑：node scripts/deepseek.mjs launch' });
    const { page } = await getPage({ create: false });
    const st = page ? await loginState(page) : { loggedIn: false };
    const toggles = page ? await readToggles(page) : null;
    return emit('OK', { cdpUrl: CDP_URL, browser: ver.Browser, binding: B, pageUrl: page ? page.url() : null, ...st, toggles });
  },
  async launch(args) {
    const ver = await pingOnce();
    if (ver) return emit('LAUNCHED', { reused: true, browser: ver.Browser, cdpUrl: CDP_URL });
    const r = await launchBrowser({ timeoutMs: Number(args.timeout || 40000) });
    if (!r.ok) return emit(r.reason === 'browser-missing' ? 'BROWSER_MISSING' : 'CDP_DOWN', r);
    return emit('LAUNCHED', { reused: false, browser: r.browser, cdpUrl: CDP_URL, binding: B });
  },
  async new() {
    await ensureBrowser();
    const { page } = await getPage();
    if (!page) return emit('NO_COMPOSER');
    const res = await newChat(page);
    const cid = await conversationId(page);
    if (!res.ok) return emit('SEND_FAILED', { reason: 'new-chat-not-effective', ...res });
    return emit('NEW_CHAT', { conversation_id: cid, url: page.url(), ...res });
  },
  async toggles(args) {
    await ensureBrowser();
    const { page } = await getPage();
    if (!page) return emit('NO_COMPOSER');
    if (args.thinking === undefined && args.search === undefined && !args.set) return emit('OK', { toggles: await readToggles(page) });
    const cur = await readToggles(page);
    const want = {
      thinking: args.thinking === undefined ? cur.thinking : args.thinking !== 'off',
      search: args.search === undefined ? cur.search : args.search !== 'off',
    };
    const r = await applyToggles(page, want);
    return emit(r.satisfied ? 'TOGGLES_SET' : 'NO_CHANGE', { want, ...r });
  },
  async send(args) {
    const text = typeof args.text === 'string' ? args.text : (args._[1] || '');
    if (!text) return emit('BAD_ARGS', { hint: '需要 --text "..."' });
    await ensureBrowser();
    const { page } = await getPage();
    if (!page) return emit('NO_COMPOSER');
    const ls = await loginState(page);
    if (!ls.loggedIn) return emit('NOT_LOGGED_IN', ls);
    const nc = wantNewChat(args) ? await newChat(page) : null;
    const tg = await applyToggles(page, { thinking: args.thinking !== 'off', search: args.search !== 'off' });
    const base = await snapshot(page);
    const s = await sendText(page, text);
    const cid = await conversationId(page);
    if (!s.sent) return emit('SEND_FAILED', { ...s, toggles: tg.after });
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(TABS_FILE, JSON.stringify({ conversation_id: cid, url: page.url(), lastPrompt: text, baseline: base, ts: new Date().toISOString() }, null, 2));
    return emit('SENT', { conversation_id: cid, url: page.url(), submitted: true, pendingText: s.pendingLen, toggles: tg.after, toggleLog: tg.log, baseline: base, newChat: nc });
  },
  async wait(args) {
    await ensureBrowser();
    const { page } = await getPage({ create: false });
    if (!page) return emit('NO_COMPOSER');
    const meta = readJson(TABS_FILE) || {};
    const r = await waitForDone(page, { timeoutMs: Number(args.timeout || 300000), stableMs: Number(args.stable || 4000), baseline: meta.baseline || null });
    return emit(r.done ? 'DONE' : 'TIMEOUT', { conversation_id: await conversationId(page), ...r });
  },
  async read(args) {
    await ensureBrowser();
    const { page } = await getPage({ create: false });
    if (!page) return emit('NO_COMPOSER');
    const meta = readJson(TABS_FILE) || {};
    const r = await readLast(page, { userText: typeof args.after === 'string' ? args.after : meta.lastPrompt });
    const cid = await conversationId(page);
    if (args.md) {
      const out = String(args.md);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, `${r.text}\n`);
      return emit('OK', { conversation_id: cid, via: r.via, chars: r.text.length, savedMarkdown: out });
    }
    return emit('OK', { conversation_id: cid, via: r.via, mdBlocks: r.count, chars: r.text.length, text: r.text });
  },
  async ask(args) {
    const text = typeof args.text === 'string' ? args.text : '';
    if (!text) return emit('BAD_ARGS', { hint: '需要 --text "..."' });
    await ensureBrowser();
    const { page } = await getPage();
    if (!page) return emit('NO_COMPOSER');
    const ls = await loginState(page);
    if (!ls.loggedIn) return emit('NOT_LOGGED_IN', ls);
    const nc = wantNewChat(args) ? await newChat(page) : null;
    const tg = await applyToggles(page, { thinking: args.thinking !== 'off', search: args.search !== 'off' });
    const base = await snapshot(page);
    const s = await sendText(page, text);
    if (!s.sent) return emit('SEND_FAILED', { ...s, toggles: tg.after });
    const w = await waitForDone(page, { timeoutMs: Number(args.timeout || 300000), stableMs: Number(args.stable || 4000), baseline: base });
    const r = await readLast(page, { userText: text });
    const cid = await conversationId(page);
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(TABS_FILE, JSON.stringify({ conversation_id: cid, url: page.url(), lastPrompt: text, baseline: base, ts: new Date().toISOString() }, null, 2));
    let savedMarkdown = null;
    if (args.md) {
      savedMarkdown = String(args.md);
      fs.mkdirSync(path.dirname(savedMarkdown), { recursive: true });
      fs.writeFileSync(savedMarkdown, `${r.text}\n`);
    }
    return emit(w.done ? 'OK' : 'TIMEOUT', {
      conversation_id: cid, url: page.url(), toggles: tg.after, toggleLog: tg.log, newChat: nc,
      submitted: s.sent, replyVia: r.via, chars: r.text.length, elapsedMs: w.elapsedMs, done: w.done, savedMarkdown, text: r.text,
    });
  },
  async dump() {
    await ensureBrowser();
    const { page } = await getPage({ create: false });
    if (!page) return emit('NO_COMPOSER');
    const d = await page.evaluate(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const rows = [];
      for (const e of document.querySelectorAll('div,main,section,article,p')) {
        if (!vis(e) || e.children.length > 8) continue;
        const t = (e.innerText || '').replace(/\s+/g, ' ').trim();
        if (!t || t.length > 300) continue;
        rows.push({ cls: String(e.className || '').slice(0, 90), len: t.length, head: t.slice(0, 60) });
      }
      return rows.slice(0, 80);
    });
    return emit('OK', { url: page.url(), rows: d });
  },
  async doctor() {
    const ver = await pingOnce();
    const cfg = readJson(CONFIG_FILE);
    return emit('OK', {
      configFile: CONFIG_FILE, configExists: !!cfg, hasTargets: !!(cfg && cfg.targets), binding: B,
      browserExists: fs.existsSync(B.browserPath), profileExists: fs.existsSync(B.userDataDir),
      cdpAlive: !!ver, browser: ver ? ver.Browser : null,
      launcherExists: fs.existsSync(B.launcher || path.join(STATE_DIR, 'start-edge-deepseek.cmd')),
    });
  },
};

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === 'help' || !CMDS[cmd]) return emit('BAD_ARGS', { cmds: Object.keys(CMDS), usage: 'node scripts/deepseek.mjs <cmd> [--flags]' });
  try { await CMDS[cmd](parseArgs(argv.slice(1))); }
  catch (e) { return emit('INTERNAL', { error: e.message, stack: String(e.stack || '').split('\n').slice(0, 4) }); }
}
main();
