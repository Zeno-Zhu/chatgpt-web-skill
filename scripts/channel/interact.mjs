// chatgpt-web · 多渠道公共页面交互层（模式切换、新对话、发送、等待与读取）
import { sleep } from './runtime.mjs';

async function modeTrigger(page, m) {
  const all = page.locator(m.triggerSel);
  const n = await all.count().catch(() => 0);
  const texts = [];
  for (let i = 0; i < n; i++) texts.push((await all.nth(i).innerText().catch(() => '')).replace(/\s+/g, ' ').trim());
  for (let i = 0; i < n; i++) if (texts[i] === m.onText || texts[i] === m.offText) return { loc: all.nth(i), text: texts[i], index: i, texts };
  for (let i = 0; i < n; i++) if (texts[i]) return { loc: all.nth(i), text: texts[i], index: i, texts };
  return { loc: all.first(), text: '', index: 0, texts };
}

export async function readModes(page, spec) {
  const out = {};
  for (const m of spec.modes || []) {
    if (m.type === 'dropdown') {
      const t = (await modeTrigger(page, m)).text;
      out[m.key] = t === m.onText ? true : (t === m.offText ? false : (t || null));
    } else {
      const h = page.locator(m.sel).filter({ hasText: m.onText }).first();
      const aria = await h.getAttribute('aria-pressed').catch(() => null);
      const cls = (await h.getAttribute('class').catch(() => '')) || '';
      out[m.key] = aria === 'true' ? true : (aria === 'false' ? false : (m.onClass ? new RegExp(m.onClass).test(cls) : null));
    }
  }
  return out;
}

async function setMode(page, m, want) {
  if (m.type === 'dropdown') {
    const picked = await modeTrigger(page, m);
    const trig = picked.loc;
    const before = picked.text;
    if (before === (want ? m.onText : m.offText)) return { key: m.key, changed: false, now: before };
    if (!picked.texts.length) {
      return { key: m.key, changed: false, err: 'trigger-absent', before, hint: '该模式下触发器不在当前页面' };
    }
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(250);
    await trig.click({ timeout: 8000 }).catch(() => {});
    await sleep(m.menuWaitMs || 900);
    const menuSel = m.menuSel || '[role="menu"]';
    const itemSel = m.itemSel || '[role="menuitemcheckbox"]';
    const item = page.locator(`${menuSel} ${itemSel}`).filter({ hasText: want ? m.onText : m.offText }).first();
    let n = await item.count().catch(() => 0);
    if (!n) { await sleep(900); n = await item.count().catch(() => 0); }
    if (!n) {
      const diag = await page.evaluate(({ menuSel: ms, itemSel: is }) => {
        const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const txt = (e) => (e.innerText || '').replace(/\s+/g, ' ').trim();
        const menus = [...document.querySelectorAll(ms)].filter(vis).map((e) => ({
          cls: String(e.className || '').slice(0, 60),
          items: [...e.querySelectorAll(is)].filter(vis).map((x) => txt(x).slice(0, 40)).slice(0, 10),
        }));
        return { menuCount: menus.length, menus };
      }, { menuSel, itemSel }).catch((e) => ({ err: e.message }));
      return { key: m.key, changed: false, err: 'menu-item-not-found', before, diag };
    }
    await item.click({ timeout: 8000 }).catch(() => {});
    await sleep(m.settleMs || 700);
    const st = m.stateAttr ? await item.getAttribute(m.stateAttr).catch(() => null) : null;
    const after = (await trig.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const ok = st ? (st === 'checked') === !!want : (after === (want ? m.onText : m.offText));
    return { key: m.key, changed: true, before, after, attr: st, ok };
  }
  const el = page.locator(m.sel).filter({ hasText: m.onText }).first();
  const aria = await el.getAttribute('aria-pressed').catch(() => null);
  if (aria === String(!!want)) return { key: m.key, changed: false, now: !!want };
  await el.click({ timeout: 8000 }).catch(() => {});
  await sleep(m.settleMs || 600);
  const aria2 = await el.getAttribute('aria-pressed').catch(() => null);
  return { key: m.key, changed: true, attr: aria2, ok: aria2 === String(!!want) };
}

export async function applyModes(page, spec, wants) {
  const before = await readModes(page, spec);
  const log = [];
  for (const m of spec.modes || []) {
    const want = wants[m.key];
    if (want === undefined || want === null || before[m.key] === want) continue;
    log.push(await setMode(page, m, want));
    await sleep(400);
  }
  const after = await readModes(page, spec);
  const satisfied = Object.entries(wants).every(([k, v]) => v === undefined || v === null || after[k] === v);
  return { before, after, log, satisfied };
}

function dropNoiseLines(text, patterns) {
  if (!text || !patterns || !patterns.length) return text;
  const res = patterns.map((p) => new RegExp(p));
  return text.split('\n').filter((line) => !res.some((r) => r.test(line.trim()))).join('\n').trim();
}

export async function snapshot(page, spec) {
  return page.evaluate(({ sel, textSel }) => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const clean = (s) => (s || '').replace(/\u200b/g, '').trim();
    const list = [...document.querySelectorAll(sel)].filter(vis);
    let text = '';
    if (list.length) {
      const last = list[list.length - 1];
      if (textSel) {
        const parts = [...last.querySelectorAll(textSel)].filter(vis).map((e) => clean(e.innerText));
        text = parts.filter(Boolean).join('\n\n');
      }
      if (!text) text = clean(last.innerText);
    }
    return { count: list.length, text };
  }, { sel: spec.assistant.sel, textSel: spec.assistant.textSel || null })
    .then((s) => ({ ...s, text: dropNoiseLines(s.text, spec.assistant.dropLines) }));
}

export async function newChat(page, spec) {
  const texts = spec.newChat?.texts || ['新对话', '新建对话', '开启新对话', 'New chat'];
  const before = { url: page.url(), ...(await snapshot(page, spec)) };
  if (before.count === 0) return { ok: true, via: 'already-fresh', url: before.url, before, after: before };
  const settle = spec.newChat?.settleMs || 2200;
  if (spec.newChat?.sel) {
    const loc = page.locator(spec.newChat.sel).first();
    if (await loc.count().catch(() => 0)) {
      await loc.click({ timeout: 6000 }).catch(() => {});
      await sleep(settle);
      const now = { url: page.url(), ...(await snapshot(page, spec)) };
      if (now.url !== before.url || now.count < before.count) return { ok: true, via: `sel:${spec.newChat.sel}`, url: now.url, before, after: now };
    }
  }
  for (const t of texts) {
    const loc = page.getByText(t, { exact: true });
    const n = await loc.count().catch(() => 0);
    for (let i = 0; i < Math.min(n, 3); i++) {
      await loc.nth(i).click({ timeout: 6000 }).catch(() => {});
      await sleep(settle);
      const now = { url: page.url(), ...(await snapshot(page, spec)) };
      if (now.url !== before.url || now.count < before.count) return { ok: true, via: t, index: i, url: now.url, before, after: now };
    }
  }
  return { ok: false, url: page.url(), before };
}

export function wantNewChat(args) {
  if (args['no-new'] === true) return false;
  if (args.new === 'off' || args.new === false) return false;
  return true;
}

async function composerText(loc) {
  const t = await loc.innerText().catch(() => null);
  if (t !== null && t !== '') return t.replace(/\s+/g, ' ').trim();
  const v = await loc.inputValue().catch(() => '');
  return String(v || '').replace(/\s+/g, ' ').trim();
}

export async function sendText(page, spec, text, { baseline = null } = {}) {
  const c = spec.composer;
  const loc = page.locator(c.sel).first();
  if (!(await loc.count().catch(() => 0))) return { sent: false, reason: 'no-composer', sel: c.sel };
  await loc.click({ timeout: 10000 }).catch(() => {});
  await sleep(250);
  if (c.kind === 'contenteditable') {
    await page.keyboard.press('Control+A').catch(() => {});
    await page.keyboard.insertText(text);
  } else {
    await loc.fill(text);
  }
  await sleep(500);
  const pending = await composerText(loc);

  let how = 'enter';
  if (c.sendButton) {
    how = 'button';
    const btn = page.locator(c.sendButton).last();
    for (let i = 0; i < 12; i++) {
      if (!(await btn.isDisabled().catch(() => false))) break;
      await sleep(300);
    }
    await btn.click({ timeout: 8000 }).catch(() => {});
  } else {
    await loc.press(c.sendKey || 'Enter');
  }
  await sleep(1600);

  const after = await composerText(loc);
  const btnDisabled = c.sendButton ? await page.locator(c.sendButton).last().isDisabled().catch(() => null) : null;
  let sent = after !== pending || btnDisabled === true;
  let viaBaseline = false;
  if (!sent && baseline) {
    for (let i = 0; i < 8; i++) {
      const s = await snapshot(page, spec);
      if (s.count > baseline.count) { sent = true; viaBaseline = true; break; }
      await sleep(500);
    }
  }
  return { sent, how, viaBaseline, pendingLen: pending.length, composerLenAfter: after.length, composerAfter: after.slice(0, 40) };
}

async function generating(page, spec) {
  if (!spec.busy?.sel) return false;
  return page.locator(spec.busy.sel).filter({ visible: true }).count().then((n) => n > 0).catch(() => false);
}

export async function waitForDone(page, spec, { timeoutMs = 300000, stableMs = 4000, minMs = 1500, baseline = null } = {}) {
  const t0 = Date.now();
  const base = baseline || (await snapshot(page, spec));
  let lastText = base.text;
  let started = false;
  let stableSince = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(1000);
    const s = await snapshot(page, spec);
    if (!started && (s.count > base.count || (s.text && s.text !== base.text))) { started = true; stableSince = Date.now(); }
    if (s.text !== lastText) { lastText = s.text; stableSince = Date.now(); continue; }
    const elapsed = Date.now() - t0;
    if (started && lastText && !(await generating(page, spec)) && elapsed >= minMs && Date.now() - stableSince >= stableMs) {
      return { done: true, elapsedMs: elapsed, chars: lastText.length, started };
    }
  }
  return { done: false, elapsedMs: Date.now() - t0, chars: lastText.length, started, reason: 'timeout' };
}

export async function readLast(page, spec, { userText = null } = {}) {
  const s = await snapshot(page, spec);
  if (s.text) return { via: spec.assistant.sel, count: s.count, text: s.text };
  const all = await page.evaluate(() => document.body.innerText || '');
  if (userText && all.includes(userText)) {
    const i = all.lastIndexOf(userText);
    return { via: 'tail-slice', count: null, text: all.slice(i + userText.length).trim() };
  }
  return { via: 'whole-body', count: null, text: all.trim() };
}

export async function conversationId(page, spec) {
  if (spec.conversationId?.urlPattern) {
    const m = new RegExp(spec.conversationId.urlPattern).exec(page.url());
    if (m) return m[1];
  }
  return page.title() || null;
}
