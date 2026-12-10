// chatgpt-web · 生图兜底下载路径（前台 DOM 与原生按钮模式）
import fs from 'node:fs';
import path from 'node:path';
import { SELECTORS } from '../compose.mjs';

export async function downloadAssetsViaDom(page, job, assets, outDir, { timeoutMs = 60000, writeImageFile } = {}) {
  const jobDir = path.join(outDir, job.jobId);
  fs.mkdirSync(jobDir, { recursive: true });
  const saved = [];
  const errors = [];
  await page.bringToFront();
  await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (const [i, a] of assets.entries()) {
    let src = null;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !src) {
      src = await page.evaluate((fid) => {
        const n = [...document.querySelectorAll('img')]
          .find((x) => (x.currentSrc || x.src || '').includes(fid));
        return n ? (n.currentSrc || n.src) : null;
      }, a.fileId).catch(() => null);
      if (!src) await new Promise((r) => setTimeout(r, 2000));
    }
    if (!src) { errors.push({ fileId: a.fileId, error: 'IMAGE_ASSET_NOT_FOUND', mode: 'dom' }); continue; }
    try {
      const res = await page.request.get(src);
      if (!res.ok()) { errors.push({ fileId: a.fileId, error: `content-${res.status()}`, mode: 'dom' }); continue; }
      let served = '';
      try { served = decodeURIComponent(new URL(src).searchParams.get('fn') || ''); } catch { /* ignore */ }
      const rec = writeImageFile(jobDir, i, await res.body(), {
        fileId: a.fileId, mimeType: a.mimeType, width: a.width, height: a.height,
        sizeBytes: a.sizeBytes, servedName: served, mode: 'dom', fallbackName: job.conversationId,
      });
      if (rec.error) { errors.push({ fileId: a.fileId, error: rec.error, bytes: rec.bytes, mode: 'dom' }); continue; }
      saved.push(rec);
    } catch (e) {
      errors.push({ fileId: a.fileId, error: e.message.slice(0, 160), mode: 'dom' });
    }
  }
  const meta = {
    jobId: job.jobId, conversationId: job.conversationId, url: job.url, mode: 'dom',
    downloadedAt: new Date().toISOString(), count: saved.length, files: saved, errors,
  };
  fs.writeFileSync(path.join(jobDir, 'images.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return { jobDir, saved, errors, manifest: path.join(jobDir, 'images.json') };
}

export async function downloadAssetsViaNative(page, job, assets, outDir, { timeoutMs = 20000, safeName, sniffImage, sha256 } = {}) {
  const jobDir = path.join(outDir, job.jobId);
  fs.mkdirSync(jobDir, { recursive: true });
  const saved = [];
  const errors = [];
  await page.bringToFront();
  await page.goto(job.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const btn = page.locator(SELECTORS.imageDownloadButton).filter({ visible: true }).first();
  if (!(await btn.count())) {
    for (const a of assets) {
      errors.push({
        fileId: a.fileId, error: 'NATIVE_ACTION_UNAVAILABLE', mode: 'native',
        hint: '当前网页版 UI 没有图片下载按钮。用 --mode api 或 --mode dom。',
      });
    }
    return { jobDir, saved, errors, manifest: null };
  }
  for (const [i, a] of assets.entries()) {
    try {
      const [dl] = await Promise.all([
        page.waitForEvent('download', { timeout: timeoutMs }),
        btn.click({ force: true }),
      ]);
      const target = path.join(jobDir, `${i + 1}-${safeName(dl.suggestedFilename()) || `${job.conversationId}-${i + 1}`}`);
      await dl.saveAs(target);
      const buf = fs.readFileSync(target);
      const rec = {
        file: target, fileId: a.fileId, bytes: buf.length, format: sniffImage(buf),
        sha256: sha256(buf), mode: 'native', servedName: dl.suggestedFilename(),
        mimeType: a.mimeType, width: a.width, height: a.height,
        verified: a.sizeBytes ? buf.length === a.sizeBytes : null,
      };
      if (!rec.format) { errors.push({ fileId: a.fileId, error: 'not-an-image', mode: 'native' }); continue; }
      saved.push(rec);
    } catch (e) {
      errors.push({ fileId: a.fileId, error: /Timeout/.test(e.message) ? 'DOWNLOAD_EVENT_TIMEOUT' : e.message.slice(0, 160), mode: 'native' });
    }
  }
  const meta = {
    jobId: job.jobId, conversationId: job.conversationId, url: job.url, mode: 'native',
    downloadedAt: new Date().toISOString(), count: saved.length, files: saved, errors,
  };
  fs.writeFileSync(path.join(jobDir, 'images.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return { jobDir, saved, errors, manifest: path.join(jobDir, 'images.json') };
}
