#!/usr/bin/env node
// channel-kit.mjs · 网页渠道通用引擎入口（与站点无关的 CLI 与编排骨架）
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import {
  CONFIG_FILE, STATE_DIR, sleep, readJson, resolveBinding, makeEmitter, makeCdp,
  launch, closeBrowserCleanly, dismissOverlays, getPage, loginState,
} from './channel/runtime.mjs';
import {
  readModes, applyModes, newChat, wantNewChat, sendText, snapshot, waitForDone, readLast, conversationId,
} from './channel/interact.mjs';

const metaFile = (spec) => path.join(STATE_DIR, `${spec.target}-tabs.json`);
const readMeta = (spec) => readJson(metaFile(spec)) || {};
const writeMeta = (spec, obj) => {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(metaFile(spec), JSON.stringify({ ...obj, ts: new Date().toISOString() }, null, 2));
};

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

function modesFromArgs(args, spec) {
  const wants = {};
  for (const m of spec.modes || []) {
    const v = args[m.key];
    if (v === undefined) { wants[m.key] = spec.defaults?.[m.key] ?? null; continue; }
    wants[m.key] = !(v === 'off' || v === false || v === 'false');
  }
  return wants;
}

export function runChannel(spec) {
  const binding = resolveBinding(spec);
  const { cdpUrl, pingOnce, waitCdp } = makeCdp(binding);
  const emit = makeEmitter(spec, binding, cdpUrl);

  async function withPage({ create = true, reuseHost = true } = {}) {
    const browser = await chromium.connectOverCDP(cdpUrl);
    const ctx = browser.contexts()[0] || (await browser.newContext());
    const page = await getPage(ctx, spec, { create, reuseHost });
    return { browser, ctx, page };
  }

  async function ensureBrowser() {
    if (await pingOnce()) return { launched: false };
    const r = await launch(binding, spec, { waitCdp });
    if (!r.ok) emit(r.reason === 'browser-missing' ? 'BROWSER_MISSING' : 'CDP_DOWN', { ...r, hint: '浏览器未启动，请先拉起对应实例' });
    return { launched: true, browser: r.browser };
  }

  const CMDS = {
    async doctor() {
      const ver = await pingOnce();
      const cfg = readJson(CONFIG_FILE);
      emit('OK', {
        binding, configFile: CONFIG_FILE, configExists: !!cfg, hasTargets: !!(cfg && cfg.targets),
        browserExists: fs.existsSync(binding.browserPath), profileExists: fs.existsSync(binding.userDataDir),
        cdpPortListens: !!ver, browser: ver ? ver.Browser : null, url: spec.url,
        modes: (spec.modes || []).map((m) => ({ key: m.key, label: m.label, type: m.type })),
        composerSel: spec.composer.sel, assistantSel: spec.assistant.sel,
      });
    },
    async status() {
      const ver = await pingOnce();
      if (!ver) return emit('CDP_DOWN', { hint: `跑：node scripts/${spec.target}.mjs launch`, binding });
      const { browser, page } = await withPage({ create: false });
      const st = page ? await loginState(page, spec) : { loggedIn: false, via: 'no-page' };
      const modes = page ? await readModes(page, spec) : null;
      await browser.close().catch(() => {});
      emit('OK', { browser: ver.Browser, binding, pageUrl: page ? page.url() : null, ...st, modes });
    },
    async launch(args) {
      if (await pingOnce()) return emit('LAUNCHED', { reused: true, cdp_url: cdpUrl });
      const r = await launch(binding, spec, { timeoutMs: Number(args.timeout || 40000), waitCdp });
      if (!r.ok) return emit(r.reason === 'browser-missing' ? 'BROWSER_MISSING' : 'CDP_DOWN', r);
      emit('LAUNCHED', { reused: false, browser: r.browser, binding });
    },
    async modes(args) {
      await ensureBrowser();
      const { browser, page } = await withPage();
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      await dismissOverlays(page, spec);
      if (spec.modes.every((m) => args[m.key] === undefined) && !args.set) {
        const m = await readModes(page, spec);
        await browser.close().catch(() => {});
        return emit('OK', { modes: m });
      }
      const r = await applyModes(page, spec, modesFromArgs(args, spec));
      await browser.close().catch(() => {});
      emit(r.satisfied ? 'MODES_SET' : 'NO_CHANGE', r);
    },
    async new() {
      await ensureBrowser();
      const { browser, page } = await withPage();
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      const dismissed = await dismissOverlays(page, spec);
      const r = await newChat(page, spec);
      const cid = await conversationId(page, spec);
      await browser.close().catch(() => {});
      if (!r.ok) return emit('SEND_FAILED', { reason: 'new-chat-not-effective', ...r });
      emit('NEW_CHAT', { conversation_id: cid, dismissed, ...r });
    },
    async send(args) {
      const text = typeof args.text === 'string' ? args.text : (args._[1] || '');
      if (!text) return emit('BAD_ARGS', { hint: '需要 --text "..."' });
      await ensureBrowser();
      const { browser, page } = await withPage();
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      const ls = await loginState(page, spec);
      if (ls.loggedIn === false && spec.requireLogin !== false) { await browser.close().catch(() => {}); return emit('NOT_LOGGED_IN', ls); }
      let dismissed = await dismissOverlays(page, spec);
      const nc = wantNewChat(args) ? await newChat(page, spec) : null;
      const md = await applyModes(page, spec, modesFromArgs(args, spec));
      dismissed = dismissed.concat(await dismissOverlays(page, spec));
      const base = await snapshot(page, spec);
      const s = await sendText(page, spec, text, { baseline: base });
      const cid = await conversationId(page, spec);
      await browser.close().catch(() => {});
      if (!s.sent) return emit('SEND_FAILED', { ...s, modes: md.after });
      writeMeta(spec, { conversation_id: cid, url: page.url(), lastPrompt: text, baseline: base });
      emit('SENT', { conversation_id: cid, url: page.url(), submitted: true, modes: md.after, modeLog: md.log, baseline: base, newChat: nc, dismissed });
    },
    async wait(args) {
      await ensureBrowser();
      const { browser, page } = await withPage({ create: false });
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      const meta = readMeta(spec);
      const r = await waitForDone(page, spec, { timeoutMs: Number(args.timeout || 300000), stableMs: Number(args.stable || 4000), baseline: meta.baseline || null });
      await browser.close().catch(() => {});
      emit(r.done ? 'DONE' : 'TIMEOUT', { conversation_id: await conversationId(page, spec), ...r });
    },
    async read(args) {
      await ensureBrowser();
      const { browser, page } = await withPage({ create: false });
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      const meta = readMeta(spec);
      const r = await readLast(page, spec, { userText: typeof args.after === 'string' ? args.after : meta.lastPrompt });
      const cid = await conversationId(page, spec);
      await browser.close().catch(() => {});
      if (args.md) {
        fs.mkdirSync(path.dirname(String(args.md)), { recursive: true });
        fs.writeFileSync(String(args.md), `${r.text}\n`);
        return emit('OK', { conversation_id: cid, via: r.via, chars: r.text.length, savedMarkdown: String(args.md) });
      }
      emit('OK', { conversation_id: cid, via: r.via, blocks: r.count, chars: r.text.length, text: r.text });
    },
    async ask(args) {
      const text = typeof args.text === 'string' ? args.text : '';
      if (!text) return emit('BAD_ARGS', { hint: '需要 --text "..."' });
      await ensureBrowser();
      const { browser, page } = await withPage();
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      const ls = await loginState(page, spec);
      if (ls.loggedIn === false && spec.requireLogin !== false) { await browser.close().catch(() => {}); return emit('NOT_LOGGED_IN', ls); }
      let dismissed = await dismissOverlays(page, spec);
      const nc = wantNewChat(args) ? await newChat(page, spec) : null;
      const md = await applyModes(page, spec, modesFromArgs(args, spec));
      dismissed = dismissed.concat(await dismissOverlays(page, spec));
      const base = await snapshot(page, spec);
      const s = await sendText(page, spec, text, { baseline: base });
      if (!s.sent) { await browser.close().catch(() => {}); return emit('SEND_FAILED', { ...s, modes: md.after }); }
      const w = await waitForDone(page, spec, { timeoutMs: Number(args.timeout || 300000), stableMs: Number(args.stable || 4000), baseline: base });
      const r = await readLast(page, spec, { userText: text });
      const cid = await conversationId(page, spec);
      writeMeta(spec, { conversation_id: cid, url: page.url(), lastPrompt: text, baseline: base });
      let savedMarkdown = null;
      if (args.md) {
        savedMarkdown = String(args.md);
        fs.mkdirSync(path.dirname(savedMarkdown), { recursive: true });
        fs.writeFileSync(savedMarkdown, `${r.text}\n`);
      }
      if (args.close) await closeBrowserCleanly(browser);
      await browser.close().catch(() => {});
      emit(w.done ? 'OK' : 'TIMEOUT', {
        conversation_id: cid, url: page.url(), modes: md.after, modeLog: md.log, newChat: nc, dismissed,
        submitted: s.sent, replyVia: r.via, chars: r.text.length, elapsedMs: w.elapsedMs, done: w.done, savedMarkdown, text: r.text,
      });
    },
    async quit() {
      const { browser } = await withPage({ create: false });
      await closeBrowserCleanly(browser);
      await sleep(2500);
      emit('OK', { closed: true, note: '已发送 Browser.close，凭证已落盘' });
    },
    async dump() {
      await ensureBrowser();
      const { browser, page } = await withPage({ create: false });
      if (!page) { await browser.close().catch(() => {}); return emit('NO_COMPOSER'); }
      const d = await page.evaluate(() => {
        const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const txt = (e) => (e.innerText || '').replace(/\s+/g, ' ').trim();
        const rows = [];
        for (const e of document.querySelectorAll('button,[role="button"],[aria-haspopup],div,span')) {
          if (!vis(e) || e.children.length > 4) continue;
          const t = txt(e);
          if (!t || t.length > 30) continue;
          rows.push({ tag: e.tagName.toLowerCase(), cls: String(e.className || '').slice(0, 80), pop: e.getAttribute('aria-haspopup') || '', exp: e.getAttribute('aria-expanded') || '', t });
        }
        return rows.slice(0, 70);
      });
      await browser.close().catch(() => {});
      emit('OK', { url: page.url(), rows: d });
    },
  };

  async function main() {
    const argv = process.argv.slice(2);
    const cmd = argv[0];
    if (!cmd || cmd === 'help' || !CMDS[cmd]) {
      return emit('BAD_ARGS', { target: spec.target, cmds: Object.keys(CMDS), usage: `node scripts/${spec.target}.mjs <cmd> [--flags]` });
    }
    try { await CMDS[cmd](parseArgs(argv.slice(1))); }
    catch (e) { return emit('INTERNAL', { error: e.message, stack: String(e.stack || '').split('\n').slice(0, 4) }); }
  }
  main();
}

export { launch, closeBrowserCleanly };
