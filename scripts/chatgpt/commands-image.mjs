// chatgpt-web · 生图任务命令（一个任务 = 一个独立 GPT 会话）
import fs from 'node:fs';
import path from 'node:path';
import {
  getPage, isLoggedIn, acquireLock, releaseLock, sleep, convIds,
  BINDING, openNewChat, requireDriveAbsolute,
} from '../lib.mjs';
import { connectEnsured } from '../lifecycle-adapter.mjs';
import { fillComposer, composerText, submitComposer, countVisibleAssistants } from '../compose.mjs';
import {
  loadJobs, saveJobs, findJob, inFlight, newJobId, jobStatus, downloadAssets,
  downloadAssetsViaDom, downloadAssetsViaNative, DEFAULT_MAX_IN_FLIGHT,
} from '../images.mjs';

const defaultOutDir = () => process.env.CHATGPT_OUT_DIR || path.join(process.cwd(), 'chatgpt-out');

async function listView(store, page, includeDownloaded) {
  const rows = [];
  for (const j of store.jobs) {
    if (j.state === 'downloaded' && !includeDownloaded) {
      rows.push({ jobId: j.jobId, state: 'downloaded', conversationId: j.conversationId, url: j.url, files: j.files || [] });
      continue;
    }
    let st = { state: j.state };
    if (j.conversationId && page) {
      try { st = { ...await jobStatus(page, j), jobId: j.jobId, conversationId: j.conversationId }; }
      catch (e) { st = { state: 'unknown', error: e.message.slice(0, 120) }; }
    }
    rows.push({ jobId: j.jobId, conversationId: j.conversationId, url: j.url, createdAt: j.createdAt, ...st });
    if (j.conversationId && st.state === 'ready' && j.state !== 'ready') {
      j.state = 'ready'; j.readyAt = new Date().toISOString(); j.images = st.images;
    }
  }
  saveJobs(store);
  return rows;
}

async function imageStart(args, store) {
  let text = args.text ?? '';
  if (typeof args['text-file'] === 'string') {
    const p = path.resolve(args['text-file']);
    if (!fs.existsSync(p)) return { ok: false, error: 'text-file-not-found', file: p };
    text = fs.readFileSync(p, 'utf8');
  }
  if (!text) return { ok: false, error: 'usage: image start --text <提示词> | --text-file <路径>' };
  const max = Number(args.max || BINDING.keys.imageMaxInFlight || DEFAULT_MAX_IN_FLIGHT);
  const active = inFlight(store);
  if (active.length >= max) {
    return {
      ok: false, error: 'IMAGE_LIMIT_REACHED', inFlight: active.length, max,
      hint: `同时在途上限 ${max}。跑一次 image list / wait / download 观测到出图后名额立即释放。`,
      queue: active.map((j) => ({ jobId: j.jobId, conversationId: j.conversationId })),
    };
  }
  const browser = await connectEnsured();
  let lockHeld = false;
  try {
    const l = acquireLock('image-start');
    if (!l.ok) {
      return {
        ok: false, status: 'busy',
        error: `另一个任务正占用浏览器：${l.holder.job} (pid ${l.holder.pid})`,
        hint: '生图 send 需要独占标签页，串行等待即可',
      };
    }
    lockHeld = true;
    const page = await getPage(browser);
    await openNewChat(page);
    if (!(await isLoggedIn(page))) return { ok: false, error: 'NOT_LOGGED_IN', url: page.url() };
    const before = await countVisibleAssistants(page);
    const filled = await fillComposer(page, text);
    if (!filled.ok) return { ok: false, ...filled };
    await sleep(300);
    const send = await submitComposer(page);
    if (!send.submitted) {
      return { ok: false, error: 'not-submitted', attempts: send.attempts, pendingText: await composerText(page) };
    }
    let ids = convIds(page.url());
    for (let i = 0; i < 75 && ids.temporary; i++) { await sleep(400); ids = convIds(page.url()); }
    const job = {
      jobId: newJobId(), conversationId: ids.conversationId, url: page.url(),
      promptChars: text.length,
      promptFile: typeof args['text-file'] === 'string' ? path.resolve(args['text-file']) : null,
      baselineAssistant: before, createdAt: new Date().toISOString(), state: 'generating',
      stable: !ids.temporary,
    };
    store.jobs.push(job);
    saveJobs(store);
    return {
      ok: true, jobId: job.jobId, conversationId: job.conversationId, url: job.url,
      urlStable: job.stable, attempts: send.attempts, inFlight: inFlight(store).length, max,
      nextAction: '可继续 image start 开下一个新会话；之后用 image list / image download --job <id> 收图',
    };
  } finally {
    if (lockHeld) releaseLock();
    await browser.close().catch(() => {});
  }
}

async function imageDownload(args, store, outDir) {
  const jobIds = args.job ? [args.job] : (args.all ? store.jobs.map((j) => j.jobId) : []);
  if (!jobIds.length) return { ok: false, error: 'usage: image download --job <id> | --all [--out <目录>] [--mode api|dom|native|auto]' };
  const mode = String(args.mode || 'api').toLowerCase();
  if (!['api', 'dom', 'native', 'auto'].includes(mode)) {
    return { ok: false, error: 'CONFIG_ERROR', hint: '--mode 只支持 api | dom | native | auto（默认 api）', mode };
  }
  const allowUi = args['allow-ui'] === true;
  const needsUi = mode === 'dom' || mode === 'native';
  if (needsUi && !allowUi) {
    return {
      ok: false, error: 'FOREGROUND_REQUIRED', mode,
      hint: `${mode} 模式需要把标签页切到前台，必须显式加 --allow-ui。无人值守请用默认 --mode api。`,
    };
  }
  const browser = await connectEnsured();
  let lockHeld = false;
  try {
    if (needsUi) {
      const l = acquireLock(`image-download-${mode}`);
      if (!l.ok) return { ok: false, status: 'busy', error: `另一个任务正占用浏览器：${l.holder.job} (pid ${l.holder.pid})`, hint: 'UI 路径要独占窗口，串行等待' };
      lockHeld = true;
    }
    const page = await getPage(browser, { create: false });
    const results = [];
    for (const id of jobIds) {
      const job = findJob(store, id);
      if (!job) { results.push({ jobId: id, ok: false, error: 'IMAGE_JOB_NOT_FOUND' }); continue; }
      let st = await jobStatus(page, job);
      if (st.state === 'generating' && args['no-wait'] !== true) {
        const deadline = Date.now() + Number(args.timeout || 600) * 1000;
        while (Date.now() < deadline && st.state === 'generating') { await sleep(5000); st = await jobStatus(page, job); }
      }
      if (st.state !== 'ready') {
        results.push({
          jobId: job.jobId, conversationId: job.conversationId, ok: false, mode,
          state: st.state, error: st.error || (st.state === 'generating' ? 'IMAGE_ASSET_NOT_FOUND' : null),
          lastText: st.lastText || null,
        });
        if (st.state === 'failed' || st.state === 'text_only') job.state = st.state;
        continue;
      }
      let usedMode = mode === 'auto' ? 'api' : mode;
      let dl = usedMode === 'dom' ? await downloadAssetsViaDom(page, job, st.assets, outDir)
        : usedMode === 'native' ? await downloadAssetsViaNative(page, job, st.assets, outDir)
          : await downloadAssets(page, job, st.assets, outDir);
      if (mode === 'auto' && dl.saved.length === 0 && allowUi) {
        usedMode = 'dom';
        dl = await downloadAssetsViaDom(page, job, st.assets, outDir);
      }
      if (dl.saved.length) {
        job.state = 'downloaded'; job.downloadedAt = new Date().toISOString();
        job.files = dl.saved.map((s) => s.file); job.dir = dl.jobDir;
      }
      results.push({
        jobId: job.jobId, conversationId: job.conversationId, url: job.url,
        mode: usedMode, ok: dl.saved.length > 0, images: dl.saved.length,
        dir: dl.jobDir, files: dl.saved, errors: dl.errors, manifest: dl.manifest,
      });
    }
    saveJobs(store);
    return {
      ok: results.every((r) => r.ok), outDir, mode, jobs: results, inFlight: inFlight(store).length,
      hint: results.some((r) => !r.ok) ? '未下载成功的任务看各自 state/error；NATIVE_ACTION_UNAVAILABLE 时改用 api/dom' : null,
    };
  } finally {
    if (lockHeld) releaseLock();
    await browser.close().catch(() => {});
  }
}

export async function cmdImage(args) {
  const sub = args._[0];
  const store = loadJobs();
  const outDir = requireDriveAbsolute(path.resolve(args.out || defaultOutDir()), args.out ? '--out' : 'CHATGPT_OUT_DIR');

  if (sub === 'start') return imageStart(args, store);
  if (sub === 'list') {
    const browser = await connectEnsured();
    try {
      const page = await getPage(browser, { create: false });
      return { ok: true, count: store.jobs.length, inFlight: inFlight(store).length, jobs: await listView(store, page, args.all === true) };
    } finally { await browser.close().catch(() => {}); }
  }
  if (sub === 'wait') {
    const jobIds = args.job ? [args.job] : (args.all ? store.jobs.map((j) => j.jobId) : []);
    if (!jobIds.length) return { ok: false, error: 'usage: image wait --job <id> | --all' };
    const timeoutMs = Number(args.timeout || 600) * 1000;
    const browser = await connectEnsured();
    try {
      const page = await getPage(browser, { create: false });
      const results = [];
      for (const id of jobIds) {
        const job = findJob(store, id);
        if (!job) { results.push({ jobId: id, state: 'not-found' }); continue; }
        const deadline = Date.now() + timeoutMs;
        let st = { state: 'generating' };
        while (Date.now() < deadline) {
          st = await jobStatus(page, job);
          if (st.state !== 'generating' && st.state !== 'unknown') break;
          await sleep(5000);
        }
        if (st.state === 'ready') { job.state = 'ready'; job.readyAt = new Date().toISOString(); job.images = st.images; }
        results.push({ jobId: job.jobId, conversationId: job.conversationId, url: job.url, ...st });
      }
      saveJobs(store);
      return { ok: results.every((r) => r.state === 'ready'), jobs: results };
    } finally { await browser.close().catch(() => {}); }
  }
  if (sub === 'download') return imageDownload(args, store, outDir);
  if (sub === 'run') {
    const started = await cmdImage({ ...args, _: ['start'] });
    if (!started.ok) return started;
    const waited = await cmdImage({ ...args, _: ['wait'], job: started.jobId, all: false });
    if (!waited.ok) return { ...waited, jobId: started.jobId, started };
    const got = await cmdImage({ ...args, _: ['download'], job: started.jobId, all: false });
    return { ...got, jobId: started.jobId, conversationId: started.conversationId, url: started.url };
  }
  return { ok: false, error: 'usage: image <start|list|wait|download|run> [...]' };
}
