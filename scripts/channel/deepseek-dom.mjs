// deepseek 渠道页面交互层（登录态、开关、新对话、发送、等待与读取）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOGGLE_NAME = { thinking: '深度思考', search: '智能搜索' };

export async function loginState(page) {
  return page.evaluate(() => {
    const raw = (() => { try { return localStorage.getItem('userToken'); } catch { return null; } })();
    let token = null;
    try { token = JSON.parse(raw)?.value; } catch { token = raw; }
    const ui = (() => { try { return JSON.parse(localStorage.getItem('__appKit_userInfo'))?.value; } catch { return null; } })();
    return {
      loggedIn: !!(token && String(token).length > 10),
      tokenLen: token ? String(token).length : 0,
      userId: ui && ui.id ? ui.id : null,
      onSignIn: /\/sign_in/.test(location.href),
    };
  });
}

export async function readToggles(page) {
  return page.evaluate(() => {
    const out = { thinking: null, search: null };
    for (const e of document.querySelectorAll('div[class*="ds-toggle-button"]')) {
      const t = (e.innerText || '').trim();
      const pressed = e.getAttribute('aria-pressed') === 'true' || /ds-toggle-button--selected/.test(String(e.className || ''));
      if (/深度思考/.test(t)) out.thinking = pressed;
      if (/智能搜索/.test(t)) out.search = pressed;
    }
    return out;
  });
}

async function setToggle(page, name, want) {
  return page.evaluate(({ name: n, want: w }) => {
    for (const e of document.querySelectorAll('div[class*="ds-toggle-button"]')) {
      if ((e.innerText || '').trim() !== n) continue;
      const cur = e.getAttribute('aria-pressed') === 'true' || /ds-toggle-button--selected/.test(String(e.className || ''));
      if (cur === w) return { name: n, changed: false, now: cur };
      e.click();
      return { name: n, changed: true, now: w };
    }
    return { name: n, changed: false, err: 'toggle-not-found' };
  }, { name, want });
}

export async function applyToggles(page, { thinking = true, search = true } = {}) {
  const before = await readToggles(page);
  const log = [];
  if (before.thinking !== thinking) { log.push(await setToggle(page, TOGGLE_NAME.thinking, thinking)); await sleep(500); }
  if (before.search !== search) { log.push(await setToggle(page, TOGGLE_NAME.search, search)); await sleep(500); }
  const after = await readToggles(page);
  return { before, after, log, satisfied: after.thinking === thinking && after.search === search };
}

export async function snapshot(page) {
  return page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const md = [...document.querySelectorAll('[class*="ds-markdown"]')].filter(vis);
    return { count: md.length, text: md.length ? (md[md.length - 1].innerText || '').trim() : '' };
  });
}

export async function newChat(page) {
  const before = { url: page.url(), n: (await snapshot(page)).count };
  for (const preferTabindex of [true, false]) {
    const clicked = await page.evaluate(({ preferTabindex: pt }) => {
      const els = [...document.querySelectorAll('div,span,a,button')]
        .filter((e) => /^(开启新对话|新建对话|New chat)$/.test((e.innerText || '').trim()));
      if (!els.length) return 0;
      const target = pt
        ? (els.find((e) => (e.closest('[tabindex="0"]') || e.getAttribute('tabindex') === '0')) || null)
        : ([...els].sort((a, b) => a.children.length - b.children.length)[0] || null);
      if (!target) return 0;
      (target.closest('[tabindex="0"]') || target).click();
      return 1;
    }, { preferTabindex });
    if (!clicked) continue;
    await sleep(2200);
    const now = { url: page.url(), n: (await snapshot(page)).count };
    if (now.url !== before.url || now.n < before.n) return { ok: true, url: now.url, from: before, preferTabindex };
  }
  return { ok: false, url: page.url(), from: before };
}

export async function conversationId(page) {
  const m = /\/s\/([0-9a-f-]{16,})/i.exec(page.url());
  if (m) return m[1];
  return page.evaluate(() => document.title || null);
}

export async function sendText(page, text) {
  const ta = await page.waitForSelector('textarea[placeholder]', { timeout: 15000 }).catch(() => null);
  if (!ta) return { sent: false, reason: 'no-composer' };
  await ta.click();
  await ta.fill(text);
  await sleep(350);
  const pending = await ta.inputValue().catch(() => '');
  await ta.press('Enter');
  await sleep(1200);
  const cleared = await page.evaluate(() => {
    const t = document.querySelector('textarea[placeholder]');
    return t ? t.value.length : -1;
  });
  return { sent: cleared === 0 || cleared === -1, pendingLen: pending.length, composerLenAfter: cleared };
}

async function generating(page) {
  return page.evaluate(() => {
    for (const e of document.querySelectorAll('div[role="button"],button,[class*="ds-icon-button"]')) {
      const s = `${e.getAttribute('aria-label') || ''}|${e.innerText || ''}`;
      if (/停止|Stop generating|Stop/i.test(s)) {
        const r = e.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return true;
      }
    }
    return false;
  });
}

export async function waitForDone(page, { timeoutMs = 300000, stableMs = 4000, minMs = 1500, baseline = null } = {}) {
  const t0 = Date.now();
  const base = baseline || (await snapshot(page));
  let lastText = base.text;
  let started = false;
  let stableSince = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(1000);
    const s = await snapshot(page);
    if (!started && (s.count > base.count || (s.text && s.text !== base.text))) { started = true; stableSince = Date.now(); }
    if (s.text !== lastText) { lastText = s.text; stableSince = Date.now(); continue; }
    const elapsed = Date.now() - t0;
    if (started && lastText && !(await generating(page)) && elapsed >= minMs && Date.now() - stableSince >= stableMs) {
      return { done: true, elapsedMs: elapsed, chars: lastText.length, started };
    }
  }
  return { done: false, elapsedMs: Date.now() - t0, chars: lastText.length, started, reason: 'timeout' };
}

export async function readLast(page, { userText = null } = {}) {
  return page.evaluate(({ userText: ut }) => {
    const md = [...document.querySelectorAll('[class*="ds-markdown"]')]
      .filter((e) => { const x = e.getBoundingClientRect(); return x.width > 0 && x.height > 0; });
    if (md.length) {
      const last = md[md.length - 1];
      return { via: 'ds-markdown', count: md.length, text: (last.innerText || '').trim() };
    }
    const all = document.body.innerText || '';
    if (ut && all.includes(ut)) {
      const i = all.lastIndexOf(ut);
      let tail = all.slice(i + ut.length).replace(/内容由\s*AI\s*生成[\s\S]*$/, '');
      tail = tail.split('\n').filter((l) => !/^(深度思考|智能搜索|复制|重新生成|分享)$/.test(l.trim())).join('\n');
      return { via: 'tail-slice', count: null, text: tail.trim() };
    }
    return { via: 'whole-body', count: null, text: all.trim() };
  }, { userText });
}
