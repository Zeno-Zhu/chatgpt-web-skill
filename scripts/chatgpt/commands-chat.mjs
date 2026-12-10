// chatgpt-web · 对话原子命令（send / wait / read / ask）与幂等请求账本
import fs from 'node:fs';
import path from 'node:path';
import {
  isLoggedIn, waitForCompletion, sleep, convIds, readTabs, writeTabs,
  AGENT, STATE_DIR, requireDriveAbsolute, getActiveSlot,
} from '../lib.mjs';
import { withEnsuredPage } from '../lifecycle-adapter.mjs';
import {
  fillComposer, composerText, waitSendReady, submitComposer, lastAssistant,
  setDocumentFiles, probeAttachments, countVisibleAssistants, findPreexistingAttachments,
} from '../compose.mjs';
import { BUDGET } from './commands-route.mjs';
import { projectIdOf } from './commands-project.mjs';

const REQ_DIR = path.join(STATE_DIR, 'requests');
const defaultOutDir = () => process.env.CHATGPT_OUT_DIR || path.join(process.cwd(), 'chatgpt-out');

function reqPath(id) {
  return path.join(REQ_DIR, ...(AGENT !== 'default' ? [AGENT] : []), ...(getActiveSlot() ? [getActiveSlot()] : []), `${id}.json`);
}
function reqLoad(id) { try { return JSON.parse(fs.readFileSync(reqPath(id), 'utf8')); } catch { return null; } }
function reqSave(id, obj) {
  fs.mkdirSync(path.dirname(reqPath(id)), { recursive: true });
  fs.writeFileSync(reqPath(id), JSON.stringify(obj, null, 2));
}

export async function cmdSend(args) {
  let text = args.text ?? args._.join(' ');
  if (typeof args['text-file'] === 'string') {
    const p = path.resolve(args['text-file']);
    if (!fs.existsSync(p)) return { ok: false, error: 'text-file-not-found', file: p };
    text = fs.readFileSync(p, 'utf8');
  }
  const files = [].concat(args.file || []).filter((f) => typeof f === 'string');
  if (!text && !files.length) return { ok: false, error: 'usage: send --text <...> | --text-file <path> [--file <path> ...]' };

  const promptChars = text.length;
  const attachBytes = files.reduce((n, f) => {
    try { return n + fs.statSync(path.resolve(f)).size; } catch { return n; }
  }, 0);
  const budget = {
    promptChars, promptCharsSoft: BUDGET.promptSoft, promptCharsHard: BUDGET.promptHard,
    attachmentBytes: attachBytes,
  };
  if (promptChars > BUDGET.promptHard) {
    return {
      ok: false, error: 'prompt-over-hard-budget', ...budget,
      hint: '超过硬上限：先压缩上下文、只截取相关段落，或改用 --file 走附件',
    };
  }
  if (promptChars > BUDGET.promptSoft) {
    budget.warning = `prompt ${promptChars} 字符超过软上限 ${BUDGET.promptSoft}：考虑只保留必须事实`;
  }

  const requestId = typeof args['request-id'] === 'string' ? args['request-id'] : null;
  if (requestId) {
    const prev = reqLoad(requestId);
    if (prev && prev.sent) {
      return {
        ok: true, idempotent: true, requestId, ...budget,
        submitted: prev.submitted, deduplicated: true,
        conversationId: prev.conversationId ?? null, baselineAssistant: prev.baselineAssistant,
        note: '该 request_id 已发送过，本次未重复发送',
      };
    }
  }

  return withEnsuredPage(async (page) => {
    if (!(await isLoggedIn(page))) return { ok: false, error: 'NOT_LOGGED_IN', url: page.url() };
    const initialConversation = convIds(page.url());
    const before = await countVisibleAssistants(page);

    let uploaded = [];
    let attachmentReady = null;
    let attachInput = null;
    let lastProbe = null;
    if (files.length) {
      const abs = files.map((f) => path.resolve(f));
      for (const f of abs) if (!fs.existsSync(f)) return { ok: false, error: 'file-not-found', file: f };
      const preexisting = await findPreexistingAttachments(page);
      const prevTabs = readTabs();
      const retryOwnDraft = typeof prevTabs.pendingText === 'string' && prevTabs.pendingText.length > 0;
      if (preexisting.length && args['allow-preexisting'] !== true && !retryOwnDraft) {
        return {
          ok: false, error: 'composer-has-preexisting-attachments', preexisting,
          hint: '当前 composer 已挂有附件，本次发送会把它们一起带出。先 new 开新会话，或确认无碍加 --allow-preexisting。',
        };
      }
      const put = await setDocumentFiles(page, abs);
      if (put.error) return { ok: false, error: put.error };
      uploaded = abs;
      attachInput = put.input;
      const names = abs.map((f) => path.basename(f));
      let chipReady = false;
      for (let i = 0; i < 60; i++) {
        lastProbe = await probeAttachments(page, names);
        if (lastProbe.inForm >= names.length || lastProbe.inBody >= names.length) { chipReady = true; break; }
        await sleep(500);
      }
      if (!chipReady) {
        return {
          ok: false, error: 'attachment-not-confirmed', uploadedCount: 0,
          expected: names, probe: { ...lastProbe, attachInput, preexisting },
          hint: '附件已提交给页面但未确认渲染。本次未发送消息，避免发出空附件。',
        };
      }
    }

    // 先写入文本再等待发送按钮就绪：仅挂附件且输入框为空时，Send 按钮会保持 disabled。
    if (text) {
      const filled = await fillComposer(page, text);
      if (!filled.ok) return { ok: false, ...filled };
    }
    if (files.length) {
      attachmentReady = await waitSendReady(page);
      await sleep(400);
    } else {
      await sleep(250);
    }

    const { attempts, submitted } = await submitComposer(page, { attachmentReady });

    let ids = convIds(page.url());
    if (ids.temporary) {
      for (let i = 0; i < 50 && ids.temporary; i++) {
        await sleep(400);
        ids = convIds(page.url());
      }
    }
    const url = page.url();
    const t = readTabs();
    t.lastUrl = url;
    t.baselineAssistant = before;
    t.expectConversationId = initialConversation.temporary ? null : initialConversation.conversationId;
    if (ids.conversationId && !ids.temporary) t.conversationId = ids.conversationId;
    else delete t.conversationId;
    t.sentAt = new Date().toISOString();
    const pendingText = submitted ? '' : (await composerText(page) || '');
    t.pendingText = pendingText;
    writeTabs(t);

    const result = {
      ok: submitted, submitted, attempts,
      uploaded, uploadedCount: uploaded.length,
      attachmentReady, attachInput,
      attachmentsRenamed: lastProbe?.renamed ?? null,
      baselineAssistant: before, pendingText,
      url, ...ids, turnsBefore: before,
      projectId: ids.projectId ?? projectIdOf(url),
      conversationUrl: ids.conversationId && !ids.temporary ? url : null,
      requestId, ...budget,
    };
    if (requestId && submitted) {
      reqSave(requestId, {
        requestId, sent: true, submitted: true, at: new Date().toISOString(),
        conversationId: ids.conversationId && !ids.temporary ? ids.conversationId : null,
        baselineAssistant: before, promptChars, attachmentBytes: attachBytes,
        attachments: uploaded,
      });
    }
    return result;
  });
}

export async function cmdWait(args) {
  const timeoutMs = Number(args.timeout || 600) * 1000;
  const pollMs = Number(args.poll || 1000);
  const t = readTabs();
  const baselineAssistant = Number(args.baseline ?? t.baselineAssistant ?? 0);
  const expectConversationId = args.conversation || (Object.hasOwn(t, 'expectConversationId') ? t.expectConversationId : t.conversationId) || null;
  return withEnsuredPage(async (page) => {
    const r = await waitForCompletion(page, {
      timeoutMs, pollMs, baselineAssistant, expectConversationId,
      settleQuietMs: Number(args.quiet || 2000),
      settleStopMs: Number(args.stopQuiet || 1500),
    });
    const ids = convIds(page.url());
    delete t.baselineAssistant;
    t.lastUrl = page.url();
    if (r.done && ids.conversationId && !ids.temporary) t.conversationId = ids.conversationId;
    writeTabs(t);
    return {
      ok: r.done, done: r.done, status: r.status ?? (r.done ? 'success' : 'unknown'),
      elapsedMs: r.elapsedMs, baselineAssistant, sawStop: !!r.sawStop, sawTarget: !!r.sawTarget,
      text: r.text || '', ...ids,
    };
  });
}

export async function cmdRead(args) {
  const saveImages = args.save === true;
  const maxChars = args['max-chars'] === undefined ? BUDGET.readDefault : Number(args['max-chars']);
  const outDir = defaultOutDir();
  return withEnsuredPage(async (page) => {
    const last = await lastAssistant(page);
    if (!last) return { ok: false, error: 'no-assistant-message' };
    const full = last.text || '';
    const truncated = maxChars > 0 && full.length > maxChars;
    const text = truncated ? full.slice(0, maxChars) : full;
    const out = {
      ok: true, text, url: page.url(), ...convIds(page.url()), turnIndex: last.turnIndex,
      images: last.imgs.map((i) => i.src), codeBlocks: last.codes.length,
      code: last.codes.map((c) => ({ lang: c.lang, bytes: c.text.length })),
      responseChars: full.length, readChars: text.length, truncated,
      readRatio: full.length ? +(text.length / full.length).toFixed(3) : 1,
    };
    if (truncated) {
      out.truncatedHint = `仅返回前 ${maxChars} 字符（原文 ${full.length}）。需要更多请用 --max-chars，或按段再读`;
    }
    if (saveImages && last.imgs.length) {
      fs.mkdirSync(requireDriveAbsolute(outDir, 'CHATGPT_OUT_DIR'), { recursive: true });
      const saved = [];
      for (const im of last.imgs) {
        if (!/^https?:/.test(im.src)) continue;
        try {
          const res = await page.request.get(im.src);
          if (!res.ok()) continue;
          const buf = await res.body();
          const ext = /png/.test(im.src) ? 'png' : 'jpg';
          const f = path.join(outDir, `image-${Date.now()}-${saved.length}.${ext}`);
          fs.writeFileSync(f, buf);
          saved.push(f);
        } catch { /* 忽略单张失败 */ }
      }
      out.savedImages = saved;
    }
    if (args.md) {
      fs.mkdirSync(requireDriveAbsolute(outDir, 'CHATGPT_OUT_DIR'), { recursive: true });
      const f = path.join(outDir, `answer-${Date.now()}.md`);
      fs.writeFileSync(f, last.text);
      out.savedMarkdown = f;
    }
    if (typeof args['request-id'] === 'string') {
      const prev = reqLoad(args['request-id']);
      if (prev) {
        reqSave(args['request-id'], {
          ...prev, readAt: new Date().toISOString(),
          responseChars: full.length, readChars: text.length,
          readRatio: out.readRatio, savedMarkdown: out.savedMarkdown ?? prev.savedMarkdown ?? null,
        });
      }
    }
    return out;
  });
}

export async function cmdAsk(args) {
  const send = await cmdSend(args);
  if (!send.ok) return { ok: false, stage: 'send', ...send };
  const wait = await cmdWait(args);
  if (!wait.ok) return { ok: false, stage: 'wait', send, ...wait };
  const read = await cmdRead({ save: args.save, md: args.md, json: args.json, 'max-chars': args['max-chars'], 'request-id': args['request-id'] });
  return {
    ok: true,
    url: read.url, projectId: read.projectId, conversationId: read.conversationId,
    uploaded: send.uploaded, attempts: send.attempts, attachmentReady: send.attachmentReady,
    pendingText: send.pendingText, elapsedMs: wait.elapsedMs,
    text: read.text, images: read.images, codeBlocks: read.codeBlocks,
    savedImages: read.savedImages, savedMarkdown: read.savedMarkdown,
  };
}
