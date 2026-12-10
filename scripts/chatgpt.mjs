#!/usr/bin/env node
// chatgpt-web CLI · 让任意 agent 用固定命令操控网页版 ChatGPT
// 用法见 SKILL.md 或 `node scripts/chatgpt.mjs help`
import path from 'node:path';
import crypto from 'node:crypto';
import {
  acquireLock, releaseLock, CDP_URL, normalizeUserPath, setActiveSlot, getActiveSlot,
} from './lib.mjs';
import { slotName } from './slot-page.mjs';
import {
  cmdLaunch, cmdDoctor, cmdStatus, cmdState, cmdTabs, cmdWindows, cmdSlot, cmdGoto, cmdNew,
} from './chatgpt/commands-session.mjs';
import { cmdProject, cmdSources } from './chatgpt/commands-project.mjs';
import { cmdSend, cmdWait, cmdRead, cmdAsk } from './chatgpt/commands-chat.mjs';
import { cmdModel } from './chatgpt/commands-model.mjs';
import { cmdRoute, cmdMethod } from './chatgpt/commands-route.mjs';
import { cmdInit, cmdConfig } from './chatgpt/commands-init.mjs';
import { cmdImage } from './chatgpt/commands-image.mjs';

const PROTOCOL_VERSION = 1;
const REPEATABLE = new Set(['file', 'model-name']);
const PATH_ARGS = new Set(['text-file', 'file', 'out']);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (k.startsWith('no-')) { out[k.slice(3)] = false; continue; }
      const hasVal = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--');
      let val = hasVal ? argv[++i] : true;
      if (PATH_ARGS.has(k) && typeof val === 'string') val = normalizeUserPath(val);
      if (REPEATABLE.has(k)) {
        if (!Array.isArray(out[k])) out[k] = out[k] === undefined ? [] : [out[k]];
        out[k].push(val);
      } else out[k] = val;
    } else out._.push(a);
  }
  return out;
}

const STATES = {
  ok: 'SUCCESS', busy: 'FAILED', timeout: 'FAILED', conversation_drift: 'FAILED',
  auth_required: 'FAILED', rate_limit: 'FAILED', network_error: 'FAILED',
  ui_changed: 'FAILED', empty_response: 'FAILED', no_response_started: 'FAILED',
  NOT_LOGGED_IN: 'FAILED', NO_CDP: 'FAILED',
  CHROME_NOT_FOUND: 'FAILED', SPAWN_FAILED: 'FAILED', CDP_TIMEOUT: 'FAILED',
  PROFILE_MISMATCH: 'FAILED', PROFILE_IN_USE_NO_CDP: 'FAILED', PROFILE_IN_USE_OTHER_PORT: 'FAILED',
  CONFIG_ERROR: 'FAILED',
  IMAGE_LIMIT_REACHED: 'FAILED', IMAGE_JOB_NOT_FOUND: 'FAILED',
  FOREGROUND_REQUIRED: 'FAILED', NATIVE_ACTION_UNAVAILABLE: 'FAILED', IMAGE_ASSET_NOT_FOUND: 'FAILED',
};

function envelope(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const code = obj.status || obj.error || (obj.ok === false ? 'failed' : 'success');
  return {
    ...obj,
    protocol_version: PROTOCOL_VERSION,
    ok: obj.ok !== false,
    code: String(code),
    state: STATES[String(code)] || (obj.ok === false ? 'FAILED' : 'SUCCESS'),
    request_id: obj.requestId ?? null,
    project_id: obj.projectId ?? null,
    conversation_id: obj.conversationId ?? null,
  };
}

function emit(obj, args) {
  const payload = args['no-envelope'] ? obj : envelope(obj);
  if (args.json) console.log(JSON.stringify(payload, null, 2));
  else if (payload && payload.text !== undefined) console.log(payload.text);
  else console.log(JSON.stringify(payload, null, 2));
}

const CMDS = {
  launch: cmdLaunch, ensure: cmdLaunch, doctor: cmdDoctor, status: cmdStatus, state: cmdState,
  tabs: cmdTabs, windows: cmdWindows, slot: cmdSlot, goto: cmdGoto, new: cmdNew,
  project: cmdProject, sources: cmdSources, send: cmdSend, wait: cmdWait, read: cmdRead,
  model: cmdModel, ask: cmdAsk, route: cmdRoute, method: cmdMethod,
  init: cmdInit, config: cmdConfig, image: cmdImage,
};

const HELP = `chatgpt-web · 确定性操控网页版 ChatGPT

  doctor                       机器预检：能否用 / 缺什么 / 下一步做什么
  state                        只读读取 ~/.chatgpt-web/STATE.json 与当前绑定摘要
  init [--browser <exe>] [--user-data-dir <dir>] [--profile-directory <名>]
                               机器级绑定；不带参数 = 只探测；改已有绑定需 --force
  config                       只读展示当前绑定
  launch / ensure              启动或复用已绑定浏览器（CDP ${CDP_URL}）
  status                       连接状态 + 登录态 + 绑定 + 当前会话 id
  tabs / windows               列出标签页 / 按窗口汇总 slot 归属与重复会话告警
  slot [status|reset] --slot X 查看或重置本聊天绑定的浏览器窗口
  goto <url>                   打开指定会话或项目 URL
  new [--temporary]            新聊天（--temporary 开临时会话，不写入侧栏历史）
  project <项目名|URL|g-p-id>   进入项目空间
  sources [项目名|URL]         列出项目已挂载的来源文件（支持中英文 UI）
  send --text|--text-file [--file f] 发送消息（可重复 --file）
  wait [--timeout 600]         等待回复完成
  read [--md] [--save] [--max-chars 4000] 读取最后一条回答
  ask --text-file f [--file f] 一条龙：send → wait → read（接在当前活跃会话）
  model [名称] [--effort low|medium|high|max] 查看或切换模型与推理档位
  image <start|list|wait|download|run> [...] 生图任务管理
  route --impact N --uncertainty N --gap N 路由 Gate
  method --v N --e N --p N --a N --m N --f N --x N 方法论 Router

全局参数：--json | --no-envelope | --request-id X | --slot X | --max-chars N | --save | --no-lock`;

const PAGE_COMMANDS = new Set(['status', 'new', 'project', 'sources', 'goto', 'send', 'wait', 'read', 'ask', 'model', 'slot']);

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  const taskDir = process.env.CHATGPT_OUT_DIR;
  const normalizedTaskDir = taskDir ? path.resolve(taskDir) : null;
  const taskSlot = normalizedTaskDir
    ? `task-${crypto.createHash('sha256').update(process.platform === 'win32' ? normalizedTaskDir.toLowerCase() : normalizedTaskDir).digest('hex').slice(0, 20)}`
    : null;
  setActiveSlot(slotName(args.slot || process.env.CHATGPT_SLOT || (PAGE_COMMANDS.has(cmd) ? taskSlot || process.env.CODEX_THREAD_ID : null)));

  if (!cmd || cmd === 'help' || args.help) { console.log(HELP); return; }
  const fn = CMDS[cmd];
  if (!fn) { console.error(`未知命令: ${cmd}\n\n${HELP}`); process.exit(2); }
  if (cmd === 'image' && getActiveSlot()) {
    emit({ ok: false, error: 'IMAGE_SLOT_UNSUPPORTED', hint: '生图任务共用全局账本，请不带 --slot 使用 image 命令' }, args);
    process.exitCode = 1;
    return;
  }

  let locked = false;
  try {
    if (PAGE_COMMANDS.has(cmd) && args.lock !== false) {
      const l = acquireLock(`${cmd} pid=${process.pid}`);
      if (!l.ok) {
        emit({
          ok: false, status: 'busy',
          error: `另一个任务正占用浏览器：${l.holder.job} (pid ${l.holder.pid}, since ${l.holder.at})`,
          hint: '等待其完成，或用 --no-lock 跳过（并发时可能串线）',
        }, args);
        process.exit(1);
      }
      locked = true;
    }
    const r = await fn(args);
    emit(r, args);
    if (r && r.ok === false) process.exitCode = 1;
  } catch (e) {
    emit({ ok: false, error: e.message }, args);
    process.exitCode = 1;
  } finally {
    if (locked) releaseLock();
  }
}

main();
