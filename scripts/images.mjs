// chatgpt-web · 生图任务：一张图 = 一个 GPT 会话，默认走会话 JSON API 下载
// 凭证纪律：accessToken 只在内存里用于本次请求，绝不打印、绝不落盘、绝不进返回值。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  downloadAssetsViaDom as domDownloadImpl,
  downloadAssetsViaNative as nativeDownloadImpl,
} from './chatgpt/image-fallback.mjs';

export const STATE_DIR = path.join(os.homedir(), '.chatgpt-web');
export const JOB_FILE = path.join(STATE_DIR, 'image-jobs.json');
export const DEFAULT_MAX_IN_FLIGHT = 10;
const KEEP_DAYS = 14;

export function loadJobs() {
  try {
    const j = JSON.parse(fs.readFileSync(JOB_FILE, 'utf8'));
    return Array.isArray(j.jobs) ? j : { jobs: [] };
  } catch { return { jobs: [] }; }
}

export function saveJobs(store) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  store.jobs = (store.jobs || [])
    .filter((j) => !j.createdAt || Date.parse(j.createdAt) > cutoff)
    .slice(-200);
  fs.writeFileSync(JOB_FILE, `${JSON.stringify(store, null, 2)}\n`);
}

export const ACTIVE_STATES = new Set(['pending', 'generating']);
export const inFlight = (store) => (store.jobs || []).filter((j) => ACTIVE_STATES.has(j.state));
export const findJob = (store, id) => (store.jobs || []).find((j) => j.jobId === id || j.conversationId === id) || null;

export function newJobId(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6);
  return `img-${stamp}-${rand}`;
}

async function accessToken(page) {
  const r = await page.request.get('https://chatgpt.com/api/auth/session');
  if (!r.ok()) throw new Error(`session-http-${r.status()}`);
  const j = await r.json();
  if (!j.accessToken) throw new Error('no-access-token');
  return j.accessToken;
}

export async function fetchConversation(page, conversationId) {
  const token = await accessToken(page);
  const r = await page.request.get(
    `https://chatgpt.com/backend-api/conversation/${conversationId}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (r.status() === 404) return { ok: false, error: 'conversation_inaccessible', httpStatus: 404 };
  if (!r.ok()) return { ok: false, error: `http-${r.status()}`, httpStatus: r.status() };
  return { ok: true, json: await r.json() };
}

export function extractImageAssets(conv) {
  const found = new Map();
  const visit = (node) => {
    if (!node) return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (typeof node !== 'object') return;
    if (node.content_type === 'image_asset_pointer' && node.asset_pointer) {
      const pointer = String(node.asset_pointer);
      const fileId = pointer.includes('://') ? pointer.split('://')[1] : pointer;
      if (!found.has(fileId)) {
        found.set(fileId, {
          fileId, pointer,
          scheme: pointer.includes('://') ? pointer.split('://')[0] : null,
          mimeType: node.mime_type || null,
          sizeBytes: node.size_bytes ?? null,
          width: node.width ?? null,
          height: node.height ?? null,
        });
      }
    }
    for (const v of Object.values(node)) visit(v);
  };
  for (const n of Object.values(conv?.mapping || {})) visit(n?.message?.content);
  return [...found.values()];
}

export function assistantTexts(conv) {
  const out = [];
  for (const n of Object.values(conv?.mapping || {})) {
    const m = n?.message;
    if (!m) continue;
    const role = m.author?.role;
    if (role !== 'assistant' && role !== 'tool') continue;
    const parts = m.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const p of parts) if (typeof p === 'string' && p.trim()) out.push(p.trim());
  }
  return out;
}

export async function jobStatus(page, job) {
  const res = await fetchConversation(page, job.conversationId);
  if (!res.ok) return { state: res.error === 'conversation_inaccessible' ? 'failed' : 'unknown', error: res.error };
  const assets = extractImageAssets(res.json);
  if (assets.length) return { state: 'ready', images: assets.length, assets, title: res.json.title || null };
  const texts = assistantTexts(res.json);
  const errored = texts.some((t) => /(生成.*(失败|出错)|failed to generate|can't generate|cannot generate|无法生成)/i.test(t));
  if (errored) return { state: 'failed', error: 'generation-failed', lastText: texts.slice(-1)[0]?.slice(0, 300) || null };
  if (texts.length) return { state: 'text_only', lastText: texts.slice(-1)[0]?.slice(0, 300) || null, title: res.json.title || null };
  return { state: 'generating', images: 0, title: res.json.title || null };
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120);
}

const MAGIC = [
  { ext: 'png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { ext: 'jpg', bytes: [0xff, 0xd8, 0xff] },
  { ext: 'webp', bytes: [0x52, 0x49, 0x46, 0x46] },
  { ext: 'gif', bytes: [0x47, 0x49, 0x46, 0x38] },
];
export function sniffImage(buf) {
  for (const m of MAGIC) if (m.bytes.every((b, i) => buf[i] === b)) return m.ext;
  return null;
}
export function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function writeImageFile(jobDir, index, buf, meta = {}) {
  const sniffed = sniffImage(buf);
  if (!sniffed) return { error: 'not-an-image', bytes: buf.length };
  const base = safeName(meta.servedName ? path.basename(meta.servedName, path.extname(meta.servedName)) : '') || `${meta.fallbackName || 'image'}-${index + 1}`;
  const file = path.join(jobDir, `${index + 1}-${base}.${sniffed}`);
  fs.writeFileSync(file, buf);
  return {
    file, fileId: meta.fileId || null, bytes: buf.length, format: sniffed,
    sha256: sha256(buf), mode: meta.mode || null,
    mimeType: meta.mimeType || null, width: meta.width ?? null, height: meta.height ?? null,
    servedName: meta.servedName || null, verified: meta.sizeBytes ? buf.length === meta.sizeBytes : null,
  };
}

export async function downloadAssets(page, job, assets, outDir) {
  const token = await accessToken(page);
  const jobDir = path.join(outDir, job.jobId);
  fs.mkdirSync(jobDir, { recursive: true });
  const saved = [];
  const errors = [];
  for (const [i, a] of assets.entries()) {
    try {
      const dl = await page.request.get(
        `https://chatgpt.com/backend-api/files/${a.fileId}/download`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!dl.ok()) { errors.push({ fileId: a.fileId, error: `files-download-${dl.status()}`, mode: 'api' }); continue; }
      const meta = await dl.json();
      if (!meta.download_url) { errors.push({ fileId: a.fileId, error: 'DOWNLOAD_URL_FAILED', mode: 'api' }); continue; }
      const bin = await page.request.get(meta.download_url, { headers: { Authorization: `Bearer ${token}` } });
      if (!bin.ok()) { errors.push({ fileId: a.fileId, error: `content-${bin.status()}`, mode: 'api' }); continue; }
      let served = '';
      try { served = decodeURIComponent(new URL(meta.download_url).searchParams.get('fn') || ''); } catch { /* ignore */ }
      const rec = writeImageFile(jobDir, i, await bin.body(), {
        fileId: a.fileId, mimeType: a.mimeType, width: a.width, height: a.height,
        sizeBytes: a.sizeBytes, servedName: served, mode: 'api', fallbackName: job.conversationId,
      });
      if (rec.error) { errors.push({ fileId: a.fileId, error: rec.error, bytes: rec.bytes, mode: 'api' }); continue; }
      saved.push(rec);
    } catch (e) {
      errors.push({ fileId: a.fileId, error: e.message.slice(0, 160), mode: 'api' });
    }
  }
  const meta = {
    jobId: job.jobId, conversationId: job.conversationId, url: job.url, mode: 'api',
    promptChars: job.promptChars ?? null, promptFile: job.promptFile ?? null,
    downloadedAt: new Date().toISOString(), count: saved.length, files: saved, errors,
  };
  fs.writeFileSync(path.join(jobDir, 'images.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return { jobDir, saved, errors, manifest: path.join(jobDir, 'images.json') };
}

export const downloadAssetsViaDom = (page, job, assets, outDir, opts = {}) =>
  domDownloadImpl(page, job, assets, outDir, { ...opts, writeImageFile });

export const downloadAssetsViaNative = (page, job, assets, outDir, opts = {}) =>
  nativeDownloadImpl(page, job, assets, outDir, { ...opts, safeName, sniffImage, sha256 });
