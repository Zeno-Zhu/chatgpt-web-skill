// chatgpt-web · 项目空间（Projects）进入与来源读取
import { sleep } from '../lib.mjs';
import { withEnsuredPage } from '../lifecycle-adapter.mjs';
import { SELECTORS } from '../compose.mjs';

const RE_PROJECT_REF = /(g-p-[0-9a-f]{8,})/i;
const RE_PROJECT_URL = /^https?:\/\//i;
const RE_SOURCE_DATE = /\d+\s*月\s*\d+\s*日|^\d{4}-\d{1,2}-\d{1,2}$|^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?$/i;

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

export function projectIdOf(url) {
  const m = String(url || '').match(/\/g\/(g-p-[0-9a-f]+)(?:-[^/]*)?(?:\/|$)/i);
  return m ? m[1] : null;
}

export function parseProjectSourceLines(txt) {
  const lines = String(txt || '').split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  const date = lines.find((l) => RE_SOURCE_DATE.test(l)) || null;
  const type = lines.find((l) => l !== lines[0] && l !== date && l.length <= 12) || null;
  return { name: lines[0], type, date };
}

export async function waitForProject(page, { timeoutMs = 20000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  do {
    const hasComposer = await page.locator(SELECTORS.composer).filter({ visible: true }).first().count().catch(() => 0);
    if (projectIdOf(page.url()) && hasComposer) return true;
    if (Date.now() < deadline) await sleep(400);
  } while (Date.now() < deadline);
  return false;
}

// 打开项目：优先直接读取侧边栏项目行的 data-app-action-sidebar-project-id 跳转（跨语言稳定），
// 回退到悬停点「New chat in <名>」/「在 <名> 中开启新聊天」/「打开项目首页」。
export async function openProject(page, ref) {
  const idInRef = String(ref).match(RE_PROJECT_REF);
  if (idInRef) {
    await page.goto(`https://chatgpt.com/g/${idInRef[1]}/project`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForProject(page);
    return { via: RE_PROJECT_URL.test(ref) ? 'url' : 'id' };
  }

  await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const name = String(ref).trim();
  const exact = new RegExp(`^\\s*${escapeRe(name)}\\s*$`);
  let row = null;
  let directId = null;
  const rowDeadline = Date.now() + 15000;
  do {
    directId = await page.evaluate((targetName) => {
      const rows = [...document.querySelectorAll('[data-app-action-sidebar-project-row][data-app-action-sidebar-project-id]')];
      const hit = rows.find((el) => {
        const lbl = (el.getAttribute('data-app-action-sidebar-project-label') || el.innerText || '').trim();
        return lbl === targetName;
      });
      return hit ? hit.getAttribute('data-app-action-sidebar-project-id') : null;
    }, name).catch(() => null);
    if (directId) break;

    row = page.locator('div[role="button"]', { hasText: exact }).first();
    if (await row.count().catch(() => 0)) break;
    row = page.locator('div.__menu-item', { hasText: name }).first();
    if (await row.count().catch(() => 0)) break;
    row = null;
    if (Date.now() < rowDeadline) await sleep(400);
  } while (Date.now() < rowDeadline);

  if (directId) {
    await page.goto(`https://chatgpt.com/g/${directId}/project`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForProject(page);
    return { via: 'sidebar-project-id', projectId: directId };
  }
  if (!row) return { via: null, notFound: true };

  await row.hover();
  await sleep(700);
  const labels = await page.locator('button[aria-label]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  const hit = labels.find((l) => l && (l.includes('中开启新聊天') || l.includes('New chat in')) && l.includes(name))
    || labels.find((l) => l && (l.includes('打开项目首页') || l.includes('Open project')));
  if (hit) {
    await page.locator(`button[aria-label="${hit}"]`).first().click({ force: true }).catch(() => {});
  } else {
    await row.click();
  }
  await waitForProject(page);
  return { via: hit ? 'project-action-button' : 'row-click', entryLabel: hit || null };
}

export async function cmdProject(args) {
  const ref = args._[0] || args.name;
  if (!ref) return { ok: false, error: 'usage: project <项目名|项目URL|g-p-id>' };
  return withEnsuredPage(async (page) => {
    const r = await openProject(page, ref);
    if (r.notFound) return { ok: false, error: 'project-not-found', name: String(ref) };
    const ph = await page.locator(SELECTORS.composer).filter({ visible: true }).first().getAttribute('aria-label').catch(() => null);
    const projectId = projectIdOf(page.url());
    if (!projectId) {
      return {
        ok: false, error: 'not-in-project', url: page.url(), via: r.via,
        hint: 'URL 里没有 projectId：说明没进项目。可直接传项目 URL 或 g-p-id 跳过侧边栏查找',
      };
    }
    return {
      ok: true, url: page.url(), projectUrl: `https://chatgpt.com/g/${projectId}/project`,
      placeholder: ph, inProject: true, projectId, via: r.via,
      nextHints: ['sources 列出项目已挂载的来源（无需重复上传）', 'send 在此上下文发消息 → 自动在项目内新建会话'],
    };
  });
}

async function readProjectSources(page) {
  let rows = page.locator('li[class*="project-source"]');
  if (!(await rows.count().catch(() => 0))) {
    rows = page.locator('[class*="project-source"]').filter({ hasText: /\.(md|docx?|pdf|txt|xlsx|pptx|csv|json|html?)\b/i });
  }
  const n = await rows.count();
  const out = [];
  for (let i = 0; i < n; i++) {
    const txt = (await rows.nth(i).innerText().catch(() => '')) || '';
    const parsed = parseProjectSourceLines(txt);
    if (parsed) out.push(parsed);
  }
  return out;
}

export async function cmdSources(args) {
  const ref = args._[0] || args.name || null;
  return withEnsuredPage(async (page) => {
    let via = 'current-page';
    if (ref) {
      const r = await openProject(page, ref);
      if (r.notFound) return { ok: false, error: 'project-not-found', name: String(ref) };
      via = r.via;
    }
    const projectId = projectIdOf(page.url());
    if (!projectId) {
      return {
        ok: false, error: 'not-in-project', url: page.url(),
        hint: '先 project <项目名>（或直接传项目 URL / g-p-id）',
      };
    }
    const tab = page.locator('[role="tab"]', { hasText: /^\s*(Sources|来源|Files|文件)\s*$/i }).first();
    if (await tab.count()) {
      const selected = await tab.getAttribute('aria-selected').catch(() => null);
      if (selected !== 'true') { await tab.click(); await sleep(1200); }
    }
    const deadline = Date.now() + 12000;
    let sources = [];
    do {
      sources = await readProjectSources(page);
      if (sources.length) break;
      if (Date.now() < deadline) await sleep(600);
    } while (Date.now() < deadline);
    const tabUrl = `https://chatgpt.com/g/${projectId}/project?tab=sources`;
    return {
      ok: true, url: page.url(), projectUrl: `https://chatgpt.com/g/${projectId}/project`, tabUrl,
      projectId, count: sources.length, sources, via,
      note: sources.length
        ? '这些来源已挂在项目里：prompt 里点名文件名即可让 GPT 直接读，不要重复上传'
        : '没读到来源行：项目可能为空，或列表尚未渲染（可再跑一次 / 用 goto 打开 tabUrl）',
    };
  });
}
