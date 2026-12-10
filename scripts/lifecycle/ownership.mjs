// chatgpt-web · 进程归属核验、页面准备与已验连接
import { chromium } from 'playwright-core';
import { samePath } from '../procs.mjs';
import { DEFAULT_URL, GPT_URL_RE, pause, bad, ensureProxyBypass } from './config-net.mjs';

export function matchesBinding(entry, cfg) {
  return (
    !!entry && !entry.child && !!entry.pid && !!entry.startId
    && samePath(entry.userDataDir, cfg.profile)
    && entry.cdpPort === cfg.port
    && String(entry.profileDirectory || 'Default').toLowerCase() === cfg.profileDirectory.toLowerCase()
    && (!entry.executablePath || samePath(entry.executablePath, cfg.chrome))
  );
}

export function ownershipOf(scan, cfg) {
  const portHolders = scan.entries.filter((e) => !e.child && e.cdpPort === cfg.port);
  const profileHolders = scan.entries.filter((e) => !e.child && samePath(e.userDataDir, cfg.profile));
  return { portHolders, profileHolders, holder: portHolders[0] || null, profileHolder: profileHolders[0] || null };
}

export async function pageTargets(browser) {
  const s = await browser.newBrowserCDPSession();
  try {
    const r = await s.send('Target.getTargets');
    return r.targetInfos.filter((t) => t.type === 'page').map((t) => ({ id: t.targetId, url: t.url }));
  } finally {
    await s.detach().catch(() => {});
  }
}

export async function preparePage(browser, options) {
  const ctx = browser.contexts()[0];
  if (!ctx) throw new Error('NO_DEFAULT_CONTEXT');
  const match = () => ctx.pages().filter((p) => GPT_URL_RE.test(p.url()));
  let pages = match();

  if (!pages.length && options.createPage !== false) {
    const deadline = Date.now() + 20000;
    do {
      await pause(500);
      pages = match();
      if (pages.length) break;
    } while (Date.now() < deadline);
  }
  if (pages.length) {
    const page = pages[pages.length - 1];
    if (page.isClosed()) throw new Error('PAGE_CLOSED');
    return page;
  }
  if (options.createPage === false) return null;

  const page = await ctx.newPage();
  await page.goto(options.url || DEFAULT_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  return page;
}

export async function connectVerified(cfg, holder, options, state, actions) {
  let browser;
  try {
    ensureProxyBypass();
    browser = await chromium.connectOverCDP(cfg.cdpUrl, { timeout: 90000 });
    const page = await preparePage(browser, options);
    actions.push('connected-cdp', 'page-ready');
    return { ok: true, state, browser, page, pid: holder.pid, actionsTaken: actions };
  } catch (e) {
    if (browser) await browser.close().catch(() => {});
    return bad('CONNECT_FAILED', 'CONNECT_FAILED', String(e.message), actions);
  }
}
