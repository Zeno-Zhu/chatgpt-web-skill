// chatgpt-web · 浏览器生命周期统一入口（复用优先 / 验证优先 / 保护用户窗口 / 终止独立授权）
import fs from 'node:fs';
import path from 'node:path';
import {
  BASE, GPT_URL_RE, freshScan, bad, configOf, probeHttp, tcpListening,
  portListed, acquireLock, writeOwner,
} from './lifecycle/config-net.mjs';
import { matchesBinding, ownershipOf, pageTargets, connectVerified } from './lifecycle/ownership.mjs';
import { readScheduledTask, taskMatchesBinding, spawnChrome, waitForOwnedCdp } from './lifecycle/spawner.mjs';
import { killBoundInstanceIfAny } from './lifecycle/terminator.mjs';

export { killBoundInstanceIfAny };

export function describeLaunchTask(options = {}) {
  let cfg;
  try { cfg = configOf(options); } catch (e) { return { ok: false, error: e.message }; }
  const name = options.launchTask || process.env.CHATGPT_LAUNCH_TASK || `ChatGPT-CDP-${cfg.port}`;
  if (process.platform !== 'win32') return { ok: true, supported: false, reason: 'NOT_WINDOWS', name };
  const task = readScheduledTask(name);
  if (!task) {
    return {
      ok: true, supported: true, name, found: false,
      hint: options.launchTask || process.env.CHATGPT_LAUNCH_TASK ? '指定的计划任务不存在（检查名字）' : `没有名为 ${name} 的计划任务；启动将退回 direct spawn`,
    };
  }
  const matches = taskMatchesBinding(task, cfg);
  return {
    ok: true, supported: true, name: task.name, found: true, state: task.state,
    matchesBinding: matches, execute: task.execute, arguments: task.arguments,
    hint: matches ? '可用：ensure 会经它启动（跨命令存活）' : '该任务的浏览器/profile/端口与绑定不符，ensure 会拒绝使用它',
  };
}

export function resolveLifecycleConfig(options = {}) {
  const cfg = configOf(options);
  return { chrome: cfg.chrome, profile: cfg.profile, profileDirectory: cfg.profileDirectory, port: cfg.port, cdpUrl: cfg.cdpUrl, baseDir: cfg.baseDir };
}

export async function ensureBrowser(options = {}) {
  let cfg;
  try { cfg = configOf(options); } catch (e) { return bad('CONFIG_INVALID', 'CONFIG_INVALID', e.message); }
  const lock = acquireLock(cfg);
  if (!lock.ok) return bad('LOCK_BUSY', 'LOCK_BUSY', lock.error);
  const actions = [];

  try {
    const scan = freshScan();
    if (!scan.supported) {
      return bad('PROCESS_SCAN_UNAVAILABLE', scan.reason,
        '无法可靠读取进程命令行（已重试仍失败）。请恢复进程查询权限后重试，不得盲目启动或结束 Chrome。'
        + (scan.detail ? ` (${scan.detail})` : '')
        + (scan.missingCount ? ` 缺失 ${scan.missingCount}/${scan.totalCount} 条浏览器进程元数据。` : ''), actions);
    }

    const { portHolders, profileHolders, holder, profileHolder } = ownershipOf(scan, cfg);
    if (portHolders.length > 1 || profileHolders.length > 1) {
      return bad('AMBIGUOUS_INSTANCES', 'AMBIGUOUS_INSTANCES', '发现多个浏览器主进程声明了同一调试端口或 user-data-dir，已停止。', actions);
    }

    const live = await probeHttp(cfg);
    if (live) {
      if (!holder || !matchesBinding(holder, cfg)) {
        return bad('CDP_PROFILE_MISMATCH', 'CDP_PROFILE_MISMATCH', `${cfg.port} 上有 CDP，但无法证明属于绑定的 PROFILE；禁止连接。`, actions);
      }
      return await connectVerified(cfg, holder, options, 'READY_REUSED', actions);
    }

    if (profileHolder) {
      if (profileHolder.cdpPort === cfg.port) {
        return bad('CDP_STALE_BOUND', 'CDP_STALE_BOUND',
          `检测到绑定实例 PID=${profileHolder.pid} 带调试参数运行，但 CDP HTTP 无响应。不要强杀；请用户正常退出后重试 ensure。`, actions);
      }
      const state = profileHolder.cdpPort ? 'PROFILE_IN_USE_OTHER_PORT' : 'PROFILE_IN_USE_NO_CDP';
      const launcher = path.join(BASE, 'start-chrome-google2.cmd');
      return bad(state, state,
        `PROFILE 正由 PID=${profileHolder.pid} 使用${profileHolder.cdpPort ? `（调试端口 ${profileHolder.cdpPort}）` : '（普通 Chrome，没有调试端口）'}。`
        + '不要杀进程：请用户自己关掉那个窗口，或改用启动器 ' + `"${launcher}" 启动这个 profile。`, actions);
    }

    if (holder) {
      return bad('CDP_PORT_CONFLICT', 'CDP_PORT_CONFLICT', `端口 ${cfg.port} 所属 Chrome 的 user-data-dir 不匹配。禁止连接或覆盖。`, actions);
    }

    const listed = portListed(cfg);
    if (listed.listening || await tcpListening(cfg.port)) {
      return bad('CDP_PORT_STALE_OR_CONFLICT', 'CDP_PORT_STALE_OR_CONFLICT',
        `${cfg.port} 端口存在监听或 TCP 连接，但 CDP HTTP 不可用。${listed.pids?.length ? `监听 PID: ${listed.pids.join(', ')}。` : ''}需人工排除端口占用。`, actions);
    }
    if (process.platform === 'win32' && !listed.known) {
      return bad('PORT_SCAN_UNAVAILABLE', 'PORT_SCAN_UNAVAILABLE', '无法核实 netstat 监听状态，保守停止启动。', actions);
    }
    if (options.launchIfMissing === false) {
      return bad('NOT_RUNNING', 'NOT_RUNNING', 'Chrome 未运行；执行 ensure 会自动启动。', actions);
    }
    if (!fs.existsSync(cfg.chrome)) return bad('CHROME_NOT_FOUND', 'CHROME_NOT_FOUND', cfg.chrome, actions);

    fs.mkdirSync(cfg.profile, { recursive: true });
    const spawned = await spawnChrome(cfg, options);
    if (!spawned.ok) return bad('SPAWN_FAILED', 'SPAWN_FAILED', spawned.detail, actions);
    actions.push(`spawned-pid:${spawned.pid ?? 'unknown'}`, `spawn-via:${spawned.via || 'unknown'}`);
    if (spawned.taskName) actions.push(`task:${spawned.taskName}`);
    if (spawned.taskSkipped) actions.push(`task-skipped:${spawned.taskSkipped}`);

    const ready = await waitForOwnedCdp(cfg, options.timeoutMs ?? 60000, spawned.pid);
    if (!ready.ok) {
      return bad(ready.reason, ready.reason, ready.hint || 'Chrome 可能仍在启动；先重新运行 ensure 观察状态。', actions);
    }
    const result = await connectVerified(cfg, ready.holder, options, 'READY_STARTED', actions);
    if (!result.ok) return result;

    try {
      const targets = await pageTargets(result.browser);
      const safeTargets = targets.length === 1 && targets.every((t) => GPT_URL_RE.test(t.url));
      if (safeTargets) {
        writeOwner(cfg, ready.holder, targets.map((t) => t.id));
        actions.push('ownership-recorded');
      } else {
        actions.push('ownership-not-recorded-extra-or-unexpected-pages');
      }
    } catch {
      actions.push('ownership-not-recorded-target-check-failed');
    }
    return result;
  } finally {
    lock.release();
  }
}
