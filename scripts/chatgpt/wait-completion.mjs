// chatgpt-web · 回复完成探针与会话 ID 解析（单一判据，与 compose.mjs 对齐）
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RE_TMP = /\/c\/((?:WEB|local-chatgpt)[:%][0-9a-f-]+)/i;
const RE_UUID = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;
const RE_TMP_ID = /^(?:WEB|local-chatgpt)[:%]/i;

export function convIds(url) {
  const s = String(url || '');
  const m = s.match(/\/g\/(g-p-[0-9a-f]+)(?:-[^/]*)?\/c\/([0-9a-f-]+)/);
  if (m) return { projectId: m[1], conversationId: m[2], temporary: false };
  const u = s.match(RE_UUID);
  if (u) {
    const p = s.match(/\/g\/(g-p-[0-9a-f]+)(?:-[^/]*)?(?:\/|$)/);
    return { projectId: p ? p[1] : null, conversationId: u[1], temporary: false };
  }
  const t = s.match(RE_TMP);
  const p2 = s.match(/\/g\/(g-p-[0-9a-f]+)(?:-[^/]*)?(?:\/|$)/);
  return { projectId: p2 ? p2[1] : null, conversationId: t ? t[1] : null, temporary: !!t };
}

// 单次采样：仅统计可见容器，避免 SPA 隐藏缓存视图与折叠思考块污染基线。
export const PROBE = (baselineAssistant) => {
  const isVis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return el.getClientRects().length > 0 && r.width > 0 && r.height > 0;
  };
  const userSel = '[data-user-message-bubble], div.text-size-chat.whitespace-pre-wrap';
  const picks = [
    () => [...document.querySelectorAll('[data-chatgpt-assistant-response] [data-response-body]')].filter(isVis),
    () => [...document.querySelectorAll('[data-response-body]')].filter(isVis),
    () => [...document.querySelectorAll("[data-message-author-role='assistant']")].filter(isVis),
    () => [...document.querySelectorAll('div[class*="MarkdownRoot-"]')].filter(isVis),
    () => [...document.querySelectorAll('div[class*="first:mt-0"]')].filter((e) => isVis(e) && !e.querySelector(userSel) && (e.innerText || '').trim().length > 0),
  ];
  let assts = [];
  for (const fn of picks) { assts = fn(); if (assts.length) break; }

  const stopSel = "button[aria-label='Stop'], button[aria-label='停止'], button[aria-label='停止回答'], button[data-testid='stop-button']";
  const stop = [...document.querySelectorAll(stopSel)].some(isVis);
  const composerSel = "div.ProseMirror[role='textbox'], [data-composer-markdown][contenteditable='true'], [contenteditable='true'][role='textbox'], #prompt-textarea, textarea[name='prompt-textarea']";
  const hasComposer = [...document.querySelectorAll(composerSel)].some(isVis);

  const base = baselineAssistant || 0;
  const isNew = assts.length > base;
  const target = isNew ? assts[assts.length - 1] : null;
  const body = document.body.innerText || '';
  const visForm = [...document.querySelectorAll('form, [data-chatgpt-composer]')].find(isVis);
  const liveRegions = [
    visForm,
    document.querySelector("[data-testid='composer']"),
    document.querySelector("[class*='progress']"),
  ].filter(Boolean);
  const liveText = liveRegions.map((e) => e.innerText || '').join('\n');
  const copySel = "button[aria-label='Copy'], button[aria-label='复制'], button[data-testid='copy-turn-action-button']";
  const turnRoot = target ? (target.closest('[data-turn-key]') || target.parentElement) : null;
  const hasAction = !!(turnRoot && [...turnRoot.querySelectorAll(copySel)].some(isVis));

  return {
    assistantCount: assts.length,
    stop,
    targetSeen: !!target,
    text: target ? (target.innerText || '').trim() : '',
    streaming: !!(target && target.querySelector('.result-streaming, [data-streaming="true"], [data-is-streaming="true"]')),
    hasAction,
    working: /正在思考|正在搜索|正在分析|正在生成|正在浏览|正在调用/.test(liveText),
    errorText: (() => {
      const m = body.match(/(Something went wrong[^\n]*|出现了一些问题[^\n]*|网络错误[^\n]*|NetworkError[^\n]*|发送消息时出错[^\n]*|信息流回答错误[^\n]*)/);
      return m ? m[1].slice(0, 200) : null;
    })(),
    authWall: /Log in|Sign up|免费注册/.test(body) && !hasComposer,
    rateLimit: /(达到上限|使用上限|rate limit|too many requests|You've reached|稍后再试)/i.test(body),
  };
};

export function classifyProbe(s, { sawStop, sawTarget, text, errorText }) {
  if (s.authWall) return 'auth_required';
  if (s.rateLimit) return 'rate_limit';
  if (errorText) return 'network_error';
  if (!sawTarget && !sawStop) return 'ui_changed';
  if (!text) return 'empty_response';
  return null;
}

/**
 * 等待回复完成：SENT → RESPONSE_STARTED(latch) → GENERATING → SETTLING → SUCCESS / 状态码。
 * 硬约束：未观察到新增可见 assistant 正文前，绝不判完成。
 */
export async function waitForCompletion(page, {
  timeoutMs = 600000, pollMs = 1000, settleQuietMs = 2000, settleStopMs = 1500,
  baselineAssistant = 0, expectConversationId = null,
} = {}) {
  const start = Date.now();
  const deadline = start + timeoutMs;
  const base = baselineAssistant || 0;
  let generatedStarted = false;
  let sawStop = false;
  let sawTarget = false;
  let lastText = '';
  let textStableSince = 0;
  let stopGoneSince = 0;
  let lastError = null;
  let drift = false;
  let evalErrors = 0;

  while (Date.now() < deadline) {
    let s;
    try {
      s = await page.evaluate(PROBE, base);
    } catch (e) {
      evalErrors++;
      if (evalErrors > 120) {
        return { done: false, status: 'ui_changed', text: lastText, elapsedMs: Date.now() - start, detail: e.message.slice(0, 160) };
      }
      await sleep(pollMs);
      continue;
    }
    lastError = s.errorText;

    if (expectConversationId) {
      const cur = convIds(page.url());
      const expectTmp = RE_TMP_ID.test(String(expectConversationId));
      if (!expectTmp && cur.conversationId && !cur.temporary && cur.conversationId !== expectConversationId) {
        drift = true;
        break;
      }
    }

    if (s.assistantCount > base) generatedStarted = true;
    if (s.stop) { sawStop = true; stopGoneSince = 0; }
    else if (generatedStarted && !stopGoneSince) stopGoneSince = Date.now();
    if (s.targetSeen) sawTarget = true;

    if (s.text && s.text === lastText) {
      if (!textStableSince) textStableSince = Date.now();
    } else {
      textStableSince = 0;
      lastText = s.text;
    }

    if (!generatedStarted) { await sleep(pollMs); continue; }

    const textQuiet = lastText && textStableSince && (Date.now() - textStableSince >= settleQuietMs);
    const stopQuiet = !s.stop && stopGoneSince && (Date.now() - stopGoneSince >= settleStopMs);
    const idle = !s.streaming && !s.working;

    if (textQuiet && stopQuiet && idle) {
      await sleep(500);
      let s2;
      try { s2 = await page.evaluate(PROBE, base); } catch { await sleep(pollMs); continue; }
      if (s2.text === lastText && !s2.stop) {
        const status = classifyProbe(s2, { sawStop, sawTarget, text: lastText, errorText: lastError });
        if (status) return { done: false, status, text: lastText, elapsedMs: Date.now() - start, assistantCount: s2.assistantCount };
        return {
          done: true, status: 'success', text: lastText,
          elapsedMs: Date.now() - start, assistantCount: s2.assistantCount,
          sawStop, sawTarget, hasAction: s2.hasAction,
        };
      }
    }
    await sleep(pollMs);
  }

  if (drift) return { done: false, status: 'conversation_drift', text: lastText, elapsedMs: Date.now() - start };
  const status = generatedStarted ? 'timeout' : 'no_response_started';
  return { done: false, status, timeout: true, text: lastText, elapsedMs: Date.now() - start };
}
