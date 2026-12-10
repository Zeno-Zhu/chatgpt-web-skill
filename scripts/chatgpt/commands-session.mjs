// chatgpt-web · 会话与诊断命令（launch / doctor / status / state / tabs / windows / slot / goto / new）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isLoggedIn, sleep, convIds, readTabs, writeTabs, cdpAlive, CDP_URL, PROFILE, AGENT, CDP_PORT, CHROME,
  BINDING, PROFILE_DIRECTORY, CHROME_SOURCE, CHROME_MISSING, checkCdpProfile, STATE_DIR,
  getActiveSlot, slotScope, waitForComposer,
} from '../lib.mjs';
import { resetSlot, targetId, slotFile } from '../slot-page.mjs';
import { readConfig, describeBinding } from '../config.mjs';
import { withEnsuredPage, commandEnsure, connectEnsured } from '../lifecycle-adapter.mjs';

const LOGIN_WAIT_MS = Number(process.env.CHATGPT_LOGIN_WAIT_MS || 6000);
const MACHINE_STATE_FILE = path.join(STATE_DIR, 'STATE.json');

export async function cmdState() {
  let machineState = null;
  let exists = false;
  try {
    if (fs.existsSync(MACHINE_STATE_FILE)) {
      exists = true;
      machineState = JSON.parse(fs.readFileSync(MACHINE_STATE_FILE, 'utf8'));
    }
  } catch (e) {
    return { ok: false, error: 'STATE_PARSE_ERROR', stateFile: MACHINE_STATE_FILE, detail: e.message };
  }
  return {
    ok: true, stateFile: MACHINE_STATE_FILE, exists,
    verified: Boolean(machineState?.verified || machineState?.chatgpt?.verified || machineState?.targets?.chatgpt?.verified),
    machineState,
    binding: {
      browser: CHROME || null, browserSource: CHROME_SOURCE,
      profile: PROFILE, profileDirectory: PROFILE_DIRECTORY,
      port: CDP_PORT, agent: AGENT, configFile: BINDING.file,
    },
  };
}

export async function cmdLaunch(args) {
  const r = await commandEnsure({ headless: args.headless === true, url: args.url || args._?.[0] || null });
  const base = {
    cdp: CDP_URL, browser: CHROME, browserSource: CHROME_SOURCE,
    profile: PROFILE, profileDirectory: PROFILE_DIRECTORY, profileSource: BINDING.sources.userDataDir,
    agent: AGENT, configFile: BINDING.file,
  };
  const manual = `"${CHROME}" --remote-debugging-port=${CDP_PORT} --user-data-dir="${PROFILE}"`
    + (PROFILE_DIRECTORY ? ` --profile-directory=${PROFILE_DIRECTORY}` : '');

  if (r.ok) {
    return {
      ok: true, launched: r.state === 'READY_STARTED', lifecycleState: r.state,
      pid: r.pid ?? null, profileVerified: true, actionsTaken: r.actionsTaken, ...base,
    };
  }
  const MAP = {
    CHROME_NOT_FOUND: 'CHROME_NOT_FOUND',
    CDP_PROFILE_MISMATCH: 'PROFILE_MISMATCH',
    PROFILE_IN_USE_NO_CDP: 'PROFILE_IN_USE_NO_CDP',
    PROFILE_IN_USE_OTHER_PORT: 'PROFILE_IN_USE_OTHER_PORT',
    SPAWN_FAILED: 'SPAWN_FAILED',
    LAUNCH_TIMEOUT: 'CDP_TIMEOUT',
    CDP_OWNERSHIP_CHANGED: 'PROFILE_MISMATCH',
  };
  const error = MAP[r.state] || r.state || 'ENSURE_FAILED';
  return {
    ok: false, error, lifecycleState: r.state, actionsTaken: r.actionsTaken, hint: r.hint,
    ...(error === 'CHROME_NOT_FOUND' ? { platform: process.platform } : {}),
    ...(error === 'PROFILE_IN_USE_NO_CDP' || error === 'PROFILE_IN_USE_OTHER_PORT' ? { manual } : {}),
    ...base,
  };
}

export async function cmdDoctor() {
  const steps = [];
  const add = (name, status, detail, action) => steps.push({ name, status, detail, action });

  const cfg = readConfig(BINDING.file);
  add('binding-config', cfg.error ? 'fail' : (cfg.exists ? 'ok' : 'warn'),
    cfg.error ? `${BINDING.file}：${cfg.error}` : (cfg.exists ? BINDING.file : `没有机器配置，正在用 env/默认值：${BINDING.file}`),
    cfg.error ? '修好这个 JSON，或删掉它重新 init' : (cfg.exists ? null : 'chatgpt-web init --browser "<chrome.exe>" --user-data-dir "<已登录 GPT 的 profile 目录>"'));

  add('browser-binding', CHROME && !CHROME_MISSING ? 'ok' : 'fail',
    `${CHROME || '未绑定'}（source=${CHROME_SOURCE}）`,
    CHROME && !CHROME_MISSING ? null : 'chatgpt-web init --browser "<chrome.exe 绝对路径>"');

  add('profile-binding', BINDING.keys.userDataDir ? 'ok' : 'warn',
    `${PROFILE}${PROFILE_DIRECTORY ? `（--profile-directory=${PROFILE_DIRECTORY}）` : ''}（source=${BINDING.sources.userDataDir}）`,
    BINDING.keys.userDataDir ? null : '运行 chatgpt-web init --user-data-dir "<已登录 profile 目录>"');

  const alive = await cdpAlive();
  add('cdp-instance', alive ? 'ok' : 'fail', `${CDP_URL}（agent=${AGENT}, port=${CDP_PORT}）`, alive ? null : '运行: chatgpt-web launch');

  let profileCheck = { supported: false, liveProfile: null, matched: null };
  if (alive) {
    profileCheck = checkCdpProfile();
    const st = profileCheck.matched === true ? 'ok' : (profileCheck.matched === false ? 'fail' : 'unknown');
    add('profile-match', st,
      profileCheck.matched === true ? `CDP 实例用的正是绑定 profile（${profileCheck.liveProfile}）`
        : profileCheck.matched === false ? `CDP 实例用的是 ${profileCheck.liveProfile}，不是绑定的 ${PROFILE}`
          : (profileCheck.supported ? '无法确定该实例用的是哪个 profile' : `本平台（${process.platform}）拿不到浏览器进程信息，无法验证`),
      profileCheck.matched === true ? null : (profileCheck.matched === false ? '先把该实例换成绑定 profile，或修正绑定' : '可继续，但无法证明用的是绑定 profile'));
  }

  const profileExists = fs.existsSync(PROFILE);
  add('profile', profileExists ? 'ok' : 'warn', PROFILE, profileExists ? null : '首次运行自动创建；随后需在打开的窗口登录一次 GPT');

  let loggedIn = false;
  let loginState = 'unknown';
  let currentUrl = null;
  if (alive) {
    try {
      const r = await withEnsuredPage(async (page) => ({ loggedIn: await isLoggedIn(page, { waitMs: LOGIN_WAIT_MS }), url: page.url() }));
      loggedIn = !!r.loggedIn;
      currentUrl = r.url;
      const explicitAuth = /auth\.openai\.com|\/auth\/login/.test(r.url);
      loginState = loggedIn ? 'ready' : (explicitAuth ? 'auth-required' : 'inconclusive');
      add('logged-in', loggedIn ? 'ok' : (explicitAuth ? 'needs-user' : 'unknown'),
        loggedIn ? `已登录（${r.url}）` : (explicitAuth ? `明确进入登录页（${r.url}）` : `未检测到 composer，无法确认登录态（${r.url}）`),
        loggedIn ? null : (explicitAuth ? '让用户在该 Chrome 窗口登录 ChatGPT；不要代劳' : '等待页面稳定后重跑 doctor --json；仍失败时按 UI_CHANGED 检查 composer 选择器'));
    } catch (e) {
      add('logged-in', 'unknown', `无法读取页面：${e.message}`, '先修 cdp-instance');
    }
  } else {
    add('logged-in', 'unknown', 'CDP 未启动，无法判断', '先运行 launch');
  }

  if (process.platform === 'darwin') {
    const hasDaily = fs.existsSync(path.join(os.homedir(), 'Library/Application Support/Google/Chrome/Default/Cookies'));
    add('user-chrome-profile', hasDaily ? 'ok' : 'unknown', hasDaily ? '检测到本机 Chrome 日常 profile' : '未检测到',
      '本 skill 用独立自动化 profile，不操控日常浏览器');
  }

  const blocking = steps.filter((s) => s.status === 'fail' || s.status === 'needs-user');
  const warnings = steps.filter((s) => s.status === 'warn' || s.status === 'unknown').map((s) => s.name);
  const ready = loggedIn && !!CHROME && !CHROME_MISSING;
  return {
    ok: true, ready, canRun: ready, agent: AGENT, port: CDP_PORT,
    browser: CHROME || null, browserSource: CHROME_SOURCE,
    profile: PROFILE, profileDirectory: PROFILE_DIRECTORY, profileVerified: profileCheck.matched,
    configFile: BINDING.file, binding: BINDING.keys, bindingSources: BINDING.sources,
    bindingTable: describeBinding(BINDING), warnings, currentUrl,
    verdict: ready ? 'READY：可以直接调用网页版 GPT'
      : ((!CHROME || CHROME_MISSING) ? 'NOT-READY：先解决浏览器/profile 绑定'
        : (loginState === 'auth-required' ? 'NEEDS-USER-ACTION：明确进入登录页' : 'NOT-READY：登录检测无结论，先稳定复检或检查 UI 选择器')),
    nextAction: ready ? 'chatgpt-web ask --text-file <prompt> --json'
      : ((!CHROME || CHROME_MISSING) ? 'chatgpt-web init --browser "<chrome.exe 绝对路径>" --user-data-dir "<已登录 GPT 的 profile 目录>"'
        : (!alive ? 'chatgpt-web launch'
          : (loginState === 'auth-required' ? '让用户在该 Chrome 窗口登录 ChatGPT，然后重跑 doctor' : '等待页面稳定后重跑 doctor --json'))),
    blocking, steps,
  };
}

export async function cmdStatus() {
  const binding = {
    browser: CHROME || null, browserSource: CHROME_SOURCE,
    profile: PROFILE, profileDirectory: PROFILE_DIRECTORY, profileSource: BINDING.sources.userDataDir,
    port: CDP_PORT, agent: AGENT, configFile: BINDING.file,
  };
  if (!(await cdpAlive())) return { ok: false, cdp: false, ...binding, hint: 'node scripts/chatgpt.mjs launch' };
  const check = checkCdpProfile();
  return withEnsuredPage(async (page) => {
    const loggedIn = await isLoggedIn(page, { waitMs: LOGIN_WAIT_MS });
    const url = page.url();
    return {
      ok: true, cdp: true, loggedIn, url, title: await page.title(),
      profileVerified: check.matched, liveProfile: check.liveProfile,
      ...binding, ...convIds(url),
    };
  });
}

export async function cmdTabs({ json } = {}) {
  const browser = await connectEnsured();
  try {
    const pages = browser.contexts()[0].pages();
    const tabs = await Promise.all(pages.map(async (p, i) => ({
      i, targetId: await targetId(p).catch(() => null), url: p.url(), title: await p.title(),
    })));
    if (json) return { ok: true, tabs };
    return { ok: true, text: tabs.map((t) => `[${t.i}] ${t.title}  ${t.url}`).join('\n') };
  } finally { await browser.close().catch(() => {}); }
}

export async function cmdWindows({ json } = {}) {
  const browser = await connectEnsured();
  try {
    const ctx = browser.contexts()[0];
    const native = await browser.newBrowserCDPSession();
    const rows = [];
    for (const p of ctx.pages()) {
      const tid = await targetId(p).catch(() => null);
      let winId = null;
      if (tid) {
        try { winId = (await native.send('Browser.getWindowForTarget', { targetId: tid })).windowId; } catch { /* 忽略 */ }
      }
      rows.push({ targetId: tid, windowId: winId, url: p.url(), title: await p.title().catch(() => '') });
    }
    const claims = new Map();
    const slots = [];
    try {
      for (const name of fs.readdirSync(STATE_DIR)) {
        if (!name.endsWith('.json')) continue;
        let rec = null;
        try { rec = JSON.parse(fs.readFileSync(path.join(STATE_DIR, name), 'utf8')); } catch { continue; }
        if (!rec || !rec.slot || !rec.targetId) continue;
        claims.set(rec.targetId, rec.slot);
        slots.push({ slot: rec.slot, targetId: rec.targetId, windowId: rec.windowId ?? null, file: name, alive: rows.some((r) => r.targetId === rec.targetId) });
      }
    } catch { /* 状态目录尚不存在 */ }
    for (const r of rows) r.slot = claims.get(r.targetId) || null;
    const unclaimed = rows.filter((r) => !r.slot);
    const pick = unclaimed.find((r) => /^https:\/\/(?:chatgpt\.com|chat\.openai\.com)(?:\/|$)/.test(r.url)) || unclaimed[0] || null;
    for (const r of rows) r.isDefault = pick ? r.targetId === pick.targetId : false;

    const byWin = new Map();
    for (const r of rows) {
      const k = r.windowId ?? 'unknown';
      if (!byWin.has(k)) byWin.set(k, { windowId: r.windowId, slots: [], targets: [] });
      const w = byWin.get(k);
      w.targets.push({ ...r, ...convIds(r.url) });
      if (r.slot && !w.slots.includes(r.slot)) w.slots.push(r.slot);
    }
    const windows = [...byWin.values()];
    const deadSlots = slots.filter((s) => !s.alive);
    const convWindows = new Map();
    for (const w of windows) for (const t of w.targets) {
      if (!t.conversationId) continue;
      if (!convWindows.has(t.conversationId)) convWindows.set(t.conversationId, new Set());
      convWindows.get(t.conversationId).add(w.windowId);
    }
    const duplicates = [...convWindows.entries()].filter(([, wins]) => wins.size > 1)
      .map(([conversationId, wins]) => ({ conversationId, windows: [...wins] }));
    for (const w of windows) for (const t of w.targets) {
      t.sharedConversation = Boolean(t.conversationId && convWindows.get(t.conversationId)?.size > 1);
    }
    if (json) return { ok: true, windows, slots, defaultTargetId: pick ? pick.targetId : null, deadSlots, duplicates };

    const lines = [`共 ${windows.length} 个窗口 / ${rows.length} 个页面`];
    windows.forEach((w, i) => {
      lines.push('', `窗口 ${i + 1}  windowId=${w.windowId}${w.slots.length ? `  slot=${w.slots.join(' + ')}` : '  （无 slot）'}`);
      for (const t of w.targets) {
        const tags = [t.slot ? `slot=${t.slot}` : '未分配'];
        if (t.isDefault) tags.push('← 无 slot 命令默认落这里');
        if (t.sharedConversation) tags.push('⚠️ 同一会话在多个窗口');
        lines.push(`  · ${t.title || '(无标题)'}  [${tags.join('  ')}]`, `    ${t.url}`);
      }
    });
    if (duplicates.length) lines.push('', `⛔ ${duplicates.length} 个会话被多个窗口同时打开，请保持单窗口操作。`);
    if (deadSlots.length) lines.push('', `⚠️ ${deadSlots.length} 个 slot 记录指向已关闭窗口，可用 slot reset --slot <名> 清理。`);
    return { ok: true, text: lines.join('\n') };
  } finally { await browser.close().catch(() => {}); }
}

export async function cmdSlot(args) {
  const sub = args._[0] || 'status';
  const slot = getActiveSlot();
  if (!slot) return { ok: false, error: 'SLOT_REQUIRED', hint: '设置该聊天的 CHATGPT_OUT_DIR，或使用 --slot / CHATGPT_SLOT' };
  if (sub === 'reset') {
    const reset = resetSlot(slot, slotScope());
    fs.rmSync(path.join(STATE_DIR, `tabs${slotScope()}-${slot}.json`), { force: true });
    return { ok: true, slot, reset };
  }
  if (sub !== 'status') return { ok: false, error: 'usage: slot [status|reset] --slot <窗口名>' };
  try { return { ok: true, slot, record: JSON.parse(fs.readFileSync(slotFile(slot, slotScope()), 'utf8')) }; }
  catch { return { ok: true, slot, record: null }; }
}

export async function cmdGoto(args) {
  const url = args._[0];
  if (!url) return { ok: false, error: 'usage: goto <url>' };
  return withEnsuredPage(async (page) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForComposer(page, { timeoutMs: 12000, pollMs: 300 });
    return { ok: true, url: page.url(), ...convIds(page.url()) };
  });
}

export async function cmdNew(args) {
  const targetUrl = args.temporary === true ? 'https://chatgpt.com/?temporary-chat=true' : 'https://chatgpt.com/';
  return withEnsuredPage(async (page) => {
    const t = readTabs();
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForComposer(page, { timeoutMs: 15000, pollMs: 400 });
    if (!(await isLoggedIn(page))) return { ok: false, error: 'NOT_LOGGED_IN', url: page.url() };
    t.lastUrl = page.url();
    delete t.conversationId;
    delete t.expectConversationId;
    delete t.baselineAssistant;
    writeTabs(t);
    return { ok: true, url: page.url(), mode: args.temporary === true ? 'temporary-chat' : 'new-chat' };
  });
}
