// chatgpt-web · 页面交互层（选择器与注入逻辑单一事实源，对应 references/chatgpt-dom.md）
// 所有操作默认限定在**可见**的活跃 composer / form 与可见消息容器，避免命中 SPA 隐藏缓存视图。
export const SELECTORS = {
  composer: 'div.ProseMirror[role="textbox"], [data-composer-markdown][contenteditable="true"], [contenteditable="true"][role="textbox"], #prompt-textarea, textarea[name=\'prompt-textarea\']',
  composerFallback: "textarea[name='prompt-textarea']",
  send: "button[aria-label='Send'], button[aria-label='发送'], button[aria-label='发送提示'], button[data-testid='send-button'], form button[type='submit']",
  stop: "button[aria-label='Stop'], button[aria-label='停止'], button[aria-label='停止回答'], button[data-testid='stop-button']",
  voice: "[data-composer-voice-start], button[aria-label='Start Voice'], button[aria-label='启动语音功能'], button[aria-label='Start voice mode']",
  turn: "[data-turn-key], [data-testid^='conversation-turn-']",
  user: "[data-user-message-bubble], div.text-size-chat.whitespace-pre-wrap, [data-message-author-role='user']",
  assistant: "[data-chatgpt-assistant-response] [data-response-body], [data-response-body], [data-message-author-role='assistant'], div[class*='MarkdownRoot-']",
  copyBtn: "button[aria-label='Copy'], button[aria-label='复制'], button[data-testid='copy-turn-action-button']",
  login: "button[data-testid='login-button'], a[href*='auth/login'], a[href*='/auth/login']",
  newChat: "button[data-initial-home-action='new-chat'], button[aria-label='New chat'], a[data-testid='create-new-chat-button'], a[aria-label='New chat'], a[aria-label='新聊天']",
  modelTrigger: "[data-composer-model-picker] button, button[data-composer-navigation-target='reasoning'], button[aria-label='Select ChatGPT model'], button[aria-label='选择 ChatGPT 模型'], button[aria-label='切换模型'], button[data-testid='model-switcher-dropdown-button'], button[aria-label*='模型']",
  fileInput: "input[type='file'][aria-label='Attach files'], input[type='file'][aria-label='附加文件'], input[type='file']:not([accept])",
  fileInputFallback: '#upload-files',
  generatedImage: "img[src*='estuary/content'], img[src*='/backend-api/']",
  imageDownloadButton: "button[data-testid*='download' i], button[aria-label='下载'], button[aria-label='Download'], button[aria-label*='下载图片'], button[aria-label*='Download image'], [data-testid^='image-gen-overlay'] button[aria-label*='下载'], [data-testid^='image-gen-overlay'] button[aria-label*='Download']",
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function attachmentNameRe(name) {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  const stem = ext ? name.slice(0, -ext.length) : name;
  return new RegExp(`${escapeRe(stem)}(?:\\(\\d+\\))?${escapeRe(ext)}`, 'i');
}

export async function probeAttachments(page, names) {
  const res = await page.evaluate(() => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const form = [...document.querySelectorAll('form, [data-chatgpt-composer]')].find(isVis) || document.querySelector('form');
    const attBox = form?.querySelector('[data-composer-attachments]') || null;
    const inputs = [...(form || document).querySelectorAll("input[type='file']")].map((el) => (el.files ? el.files.length : 0));
    return {
      formTxt: attBox ? (attBox.innerText || '') : (form ? (form.innerText || '') : ''),
      fullFormTxt: form ? (form.innerText || '') : '',
      bodyTxt: document.body.innerText || '',
      inputFiles: inputs.reduce((a, b) => a + b, 0),
    };
  });
  const combinedForm = `${res.formTxt}\n${res.fullFormTxt}`;
  const inForm = names.filter((n) => attachmentNameRe(n).test(combinedForm)).length;
  const inBody = names.filter((n) => attachmentNameRe(n).test(res.bodyTxt)).length;
  const renamed = names.some((n) => attachmentNameRe(n).test(combinedForm) && !combinedForm.includes(n));
  return { inForm, inBody, inputFiles: res.inputFiles, renamed };
}

export async function findPreexistingAttachments(page) {
  return page.evaluate(() => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const form = [...document.querySelectorAll('form, [data-chatgpt-composer]')].find(isVis);
    if (!form) return [];
    const att = form.querySelector('[data-composer-attachments]');
    const txt = (att ? att.innerText : form.innerText) || '';
    return txt.match(/[^\s|]+\.(?:md|txt|pdf|docx?|png|jpe?g|csv|json|zip|xlsx?|html?)/gi) || [];
  });
}

// 优先在可见表单内定位文档附件输入框，防止投递到隐藏缓存表单或媒体输入框
export async function setDocumentFiles(page, absPaths) {
  const visForm = page.locator('form').filter({ visible: true }).first();
  const visComposer = page.locator('[data-chatgpt-composer]').filter({ visible: true }).first();
  const scope = (await visForm.count()) ? visForm : ((await visComposer.count()) ? visComposer : page);
  const scopeTag = (await visForm.count()) ? 'visible-form:' : ((await visComposer.count()) ? 'visible-composer:' : '');
  const doc = scope.locator(SELECTORS.fileInput).first();
  if (await doc.count()) { await doc.setInputFiles(absPaths); return { input: `${scopeTag}${SELECTORS.fileInput}` }; }
  const fb = scope.locator(SELECTORS.fileInputFallback).first();
  if (await fb.count()) { await fb.setInputFiles(absPaths); return { input: `${scopeTag}${SELECTORS.fileInputFallback}` }; }
  const any = scope.locator("input[type='file']").first();
  if (await any.count()) {
    await any.setInputFiles(absPaths);
    return { input: `${scopeTag}first-file-input`, warning: 'media-input-only', hint: '只找到媒体输入框，文档 chip 可能不渲染' };
  }
  return { error: 'file-input-not-found' };
}

// 页面内函数（序列化执行，无法引用外部闭包，内部统一按可见性筛选活跃元素）
const JS = {
  insertText: (text) => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const sels = [
      "div.ProseMirror[role='textbox']", "[data-composer-markdown][contenteditable='true']",
      "[contenteditable='true'][role='textbox']", '#prompt-textarea', "textarea[name='prompt-textarea']", "[contenteditable='true']",
    ];
    let el = null;
    for (const s of sels) { el = [...document.querySelectorAll(s)].find(isVis); if (el) break; }
    if (!el) for (const s of sels) { el = document.querySelector(s); if (el) break; }
    if (!el) return { ok: false, error: 'composer-not-found' };
    el.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return { ok: true, len: (el.innerText || el.value || '').length };
  },
  composerText: () => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const sels = [
      "div.ProseMirror[role='textbox']", "[data-composer-markdown][contenteditable='true']",
      "[contenteditable='true'][role='textbox']", '#prompt-textarea', "textarea[name='prompt-textarea']", "[contenteditable='true']",
    ];
    let el = null;
    for (const s of sels) { el = [...document.querySelectorAll(s)].find(isVis); if (el) break; }
    if (!el) for (const s of sels) { el = document.querySelector(s); if (el) break; }
    return el ? (el.innerText || el.value || '') : null;
  },
  sendInfo: () => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const form = [...document.querySelectorAll('form, [data-chatgpt-composer]')].find(isVis) || document;
    const sendSel = "button[aria-label='Send'], button[aria-label='发送'], button[aria-label='发送提示'], button[data-testid='send-button'], button[type='submit']";
    const stopSel = "button[aria-label='Stop'], button[aria-label='停止'], button[aria-label='停止回答'], button[data-testid='stop-button']";
    return {
      send: [...form.querySelectorAll(sendSel)].some(isVis),
      stop: [...form.querySelectorAll(stopSel)].some(isVis),
    };
  },
  sendBlocked: () => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const form = [...document.querySelectorAll('form, [data-chatgpt-composer]')].find(isVis) || document;
    const sendSels = [
      "button[aria-label='Send']", "button[aria-label='发送']", "button[aria-label='发送提示']",
      "button[data-testid='send-button']", "button[type='submit']",
    ];
    let btn = null;
    for (const s of sendSels) { btn = [...form.querySelectorAll(s)].find(isVis); if (btn) break; }
    if (!btn) return null;
    return {
      disabledAttr: !!btn.disabled,
      ariaDisabled: btn.getAttribute('aria-disabled') === 'true',
      disabled: !!(btn.disabled || btn.getAttribute('aria-disabled') === 'true'),
    };
  },
  countVisibleAssistants: () => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const userSel = '[data-user-message-bubble], div.text-size-chat.whitespace-pre-wrap';
    const picks = [
      () => [...document.querySelectorAll('[data-chatgpt-assistant-response] [data-response-body]')].filter(isVis),
      () => [...document.querySelectorAll('[data-response-body]')].filter(isVis),
      () => [...document.querySelectorAll("[data-message-author-role='assistant']")].filter(isVis),
      () => [...document.querySelectorAll('div[class*="MarkdownRoot-"]')].filter(isVis),
      () => [...document.querySelectorAll('div[class*="first:mt-0"]')].filter((e) => isVis(e) && !e.querySelector(userSel) && (e.innerText || '').trim().length > 0),
    ];
    for (const fn of picks) { const list = fn(); if (list.length) return list.length; }
    return 0;
  },
  lastAssistant: () => {
    const isVis = (el) => { const r = el.getBoundingClientRect(); return el.getClientRects().length > 0 && r.width > 0 && r.height > 0; };
    const userSel = '[data-user-message-bubble], div.text-size-chat.whitespace-pre-wrap';
    const picks = [
      () => [...document.querySelectorAll('[data-chatgpt-assistant-response] [data-response-body]')].filter(isVis),
      () => [...document.querySelectorAll('[data-response-body]')].filter(isVis),
      () => [...document.querySelectorAll("[data-message-author-role='assistant']")].filter(isVis),
      () => [...document.querySelectorAll('div[class*="MarkdownRoot-"]')].filter(isVis),
      () => [...document.querySelectorAll('div[class*="first:mt-0"]')].filter((e) => isVis(e) && !e.querySelector(userSel) && (e.innerText || '').trim().length > 0),
    ];
    let list = [];
    let fromTurnFallback = false;
    for (const fn of picks) { list = fn(); if (list.length) break; }
    if (!list.length) {
      list = [...document.querySelectorAll('[data-turn-key]')].filter(isVis);
      fromTurnFallback = true;
    }
    const asst = list.length ? list[list.length - 1] : null;
    if (!asst) return null;
    const turns = [...document.querySelectorAll("[data-turn-key], [data-testid^='conversation-turn-']")].filter(isVis);
    const imgs = [...asst.querySelectorAll('img')]
      .map((i) => ({ src: i.currentSrc || i.src, alt: i.alt || '', w: i.naturalWidth, h: i.naturalHeight }))
      .filter((i) => i.src && !/avatar|profile|emoji|icon/i.test(i.src));
    const codes = [...asst.querySelectorAll('pre')].map((p) => {
      const code = p.querySelector('code');
      let lang = code?.className?.match(/language-([\w+-]+)/)?.[1] || '';
      if (!lang) {
        const block = p.closest('[data-code-block]');
        const firstLine = (block?.innerText || '').split('\n')[0]?.trim() || '';
        if (firstLine && firstLine.length <= 24 && !/\s/.test(firstLine)) lang = firstLine.toLowerCase();
      }
      return { lang, text: (code || p).innerText };
    });
    let text = (asst.innerText || '').trim();
    if (fromTurnFallback) {
      for (const marker of ['ChatGPT 说：', 'ChatGPT said:', 'ChatGPT 說：']) {
        const at = text.lastIndexOf(marker);
        if (at >= 0) { text = text.slice(at + marker.length).trim(); break; }
      }
    }
    return { text, imgs, codes, turnIndex: turns.length || list.length, assistantIndex: list.length };
  },
};

export const insertText = (page, text) => page.evaluate(JS.insertText, text);
export const composerText = (page) => page.evaluate(JS.composerText);
export const sendInfo = (page) => page.evaluate(JS.sendInfo);
export const sendBlocked = (page) => page.evaluate(JS.sendBlocked);
export const countVisibleAssistants = (page) => page.evaluate(JS.countVisibleAssistants);
export const lastAssistant = (page) => page.evaluate(JS.lastAssistant);

export async function fillComposer(page, text, { pollMs = 150, tries = 20 } = {}) {
  const r = await insertText(page, text);
  if (!r.ok) return { ok: false, error: r.error };
  const want = Math.min(3, text.trim().length);
  let got = '';
  for (let i = 0; i < tries; i++) {
    got = await composerText(page);
    if (got && got.trim().length >= want) break;
    await new Promise((res) => setTimeout(res, pollMs));
  }
  if (!got || got.trim().length < want) return { ok: false, error: 'composer-not-filled', composerText: got, wanted: want };
  return { ok: true };
}

export async function waitSendReady(page, { tries = 40, pollMs = 500 } = {}) {
  for (let i = 0; i < tries; i++) {
    const b = await sendBlocked(page);
    if (!b || !b.disabled) return true;
    await new Promise((res) => setTimeout(res, pollMs));
  }
  return false;
}

export async function submitComposer(page, { buttonTries = 12, enterTries = 20, attachmentReady = null, pollMs = 500 } = {}) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const confirm = async (tries) => {
    for (let i = 0; i < tries; i++) {
      const info = await sendInfo(page);
      const ct = await composerText(page);
      const cleared = !ct || ct.trim() === '';
      if (info.stop || cleared) return { ok: true, stop: info.stop, cleared };
      await sleep(pollMs);
    }
    return { ok: false };
  };

  const attempts = [];
  let submitted = false;
  const btnState = await sendBlocked(page);
  const visForm = page.locator('form').filter({ visible: true }).first();
  const btnScope = (await visForm.count()) ? visForm : page;
  const sendBtn = btnScope.locator(SELECTORS.send).filter({ visible: true }).first();
  if (btnState && btnState.disabled) {
    attempts.push({ via: 'button', skipped: 'aria-disabled', attachmentReady });
  } else if (await sendBtn.count()) {
    await sendBtn.click({ force: true }).catch((e) => attempts.push(`click-error:${e.message}`));
    const r = await confirm(buttonTries);
    attempts.push({ via: 'button', ...r });
    submitted = r.ok;
  }
  if (!submitted) {
    await page.locator(SELECTORS.composer).filter({ visible: true }).first().click().catch(() => {});
    await sleep(200);
    await page.keyboard.press('Enter');
    const r = await confirm(enterTries);
    attempts.push({ via: 'enter', ...r });
    submitted = r.ok;
  }
  if (!submitted) {
    await page.keyboard.press('Enter');
    const r = await confirm(enterTries);
    attempts.push({ via: 'enter-retry', ...r });
    submitted = r.ok;
  }
  return { submitted, attempts };
}
