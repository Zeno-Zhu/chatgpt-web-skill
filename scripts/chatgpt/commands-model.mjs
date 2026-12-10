// chatgpt-web · 模型与推理档位（Reasoning Effort）查看与切换
// 适配新版 composer 内的 [data-composer-model-picker]：同菜单含模型单选与 Power 滑块。
import { sleep } from '../lib.mjs';
import { withEnsuredPage } from '../lifecycle-adapter.mjs';
import { SELECTORS } from '../compose.mjs';

const EFFORT_ALIASES = {
  low: 'low', light: 'low', instant: 'low', '低': 'low', '轻': 'low', '快速': 'low',
  medium: 'medium', standard: 'medium', balanced: 'medium', normal: 'medium', '中': 'medium', '标准': 'medium',
  high: 'high', extended: 'high', deep: 'high', '高': 'high', '深度': 'high',
  max: 'max', heavy: 'max', pro: 'max', ultra: 'max', '最高': 'max', '最大': 'max',
};

export function normalizeEffort(val) {
  const s = String(val || '').trim().toLowerCase();
  if (!s) return '';
  if (EFFORT_ALIASES[s]) return EFFORT_ALIASES[s];
  const firstWord = s.split(/[\s,，(（]/)[0];
  return EFFORT_ALIASES[firstWord] || firstWord;
}

export function matchModelOption(items, want) {
  const q = String(want || '').trim().toLowerCase();
  if (!q || !Array.isArray(items) || !items.length) return null;
  const exact = items.find((it) => it.name.toLowerCase() === q);
  if (exact) return exact;
  const exactRaw = items.find((it) => it.raw.toLowerCase() === q);
  if (exactRaw) return exactRaw;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundary = new RegExp(`(^|[^a-z0-9.])${escaped}($|[^a-z0-9.])`, 'i');
  const byBoundary = items.find((it) => boundary.test(it.name));
  if (byBoundary) return byBoundary;
  return items.find((it) => it.name.toLowerCase().includes(q) || it.raw.toLowerCase().includes(q)) || null;
}

async function visibleTrigger(page) {
  const loc = page.locator(SELECTORS.modelTrigger).filter({ visible: true });
  const n = await loc.count();
  if (n > 0) return loc.last();
  const any = page.locator(SELECTORS.modelTrigger);
  return (await any.count()) ? any.last() : null;
}

async function readTriggerMeta(trigger) {
  return trigger.evaluate((el) => ({
    text: (el.innerText || '').trim(),
    ariaLabel: el.getAttribute('aria-label') || null,
    effort: el.getAttribute('data-selected-reasoning-effort') || null,
    expanded: el.getAttribute('aria-expanded') === 'true',
  }));
}

async function readMenuSnapshot(page) {
  return page.evaluate(() => {
    const menus = [...document.querySelectorAll('[role="menu"], [role="listbox"]')];
    const menu = menus.find((m) => m.getClientRects().length > 0) || menus[menus.length - 1] || null;
    if (!menu) return { open: false, models: [], options: [], effortStatus: null, hasReasoningSlider: false };
    const radios = [...menu.querySelectorAll('[role="menuitemradio"]')].map((el, index) => {
      const raw = (el.innerText || '').trim().replace(/\n+/g, ' | ');
      const name = ((el.innerText || '').split('\n')[0] || '').trim();
      return { index, name, raw, selected: el.getAttribute('aria-checked') === 'true' };
    }).filter((x) => x.name);
    const fallback = [...menu.querySelectorAll('[role="menuitem"], [role="option"]')]
      .map((el) => (el.innerText || '').trim().replace(/\n+/g, ' | '))
      .filter(Boolean);
    const statusEl = menu.querySelector('[role="status"]');
    const sliderEl = menu.querySelector('[data-reasoning-slider="true"]');
    return {
      open: true,
      models: radios,
      options: radios.length ? radios.map((r) => r.raw) : fallback,
      effortStatus: statusEl ? (statusEl.innerText || '').trim() : null,
      hasReasoningSlider: !!sliderEl,
    };
  });
}

async function ensureMenuOpen(page, trigger) {
  const meta = await readTriggerMeta(trigger);
  if (!meta.expanded) {
    await trigger.click();
    await sleep(700);
  }
  return readMenuSnapshot(page);
}

async function adjustReasoningEffort(page, trigger, wantEffort) {
  const wantNorm = normalizeEffort(wantEffort);
  const wantRaw = String(wantEffort).trim().toLowerCase();
  const isMatch = (effortAttr, statusTxt) => {
    const cand = [effortAttr, statusTxt].filter(Boolean);
    return cand.some((c) => normalizeEffort(c) === wantNorm || String(c).toLowerCase().includes(wantRaw));
  };

  let meta = await readTriggerMeta(trigger);
  let snap = await ensureMenuOpen(page, trigger);
  if (isMatch(meta.effort, snap.effortStatus)) {
    return { ok: true, changed: false, currentEffort: meta.effort, effortStatus: snap.effortStatus };
  }
  if (!snap.hasReasoningSlider) {
    return { ok: false, error: 'effort-control-not-found', currentEffort: meta.effort, effortStatus: snap.effortStatus };
  }

  const slider = page.locator('[role="menu"] [data-reasoning-slider="true"]').first();
  await slider.focus().catch(() => {});
  await slider.hover().catch(() => {});

  const observed = new Set();
  const record = (m, s) => {
    if (m.effort) observed.add(m.effort);
    if (s.effortStatus) observed.add(s.effortStatus);
  };
  record(meta, snap);

  // 先向左归到最低档，再向右逐档扫描并匹配目标档位
  let prev = `${meta.effort}|${snap.effortStatus}`;
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('ArrowLeft');
    await sleep(250);
    meta = await readTriggerMeta(trigger);
    snap = await readMenuSnapshot(page);
    record(meta, snap);
    if (isMatch(meta.effort, snap.effortStatus)) {
      return { ok: true, changed: true, currentEffort: meta.effort, effortStatus: snap.effortStatus, observedEfforts: [...observed] };
    }
    const cur = `${meta.effort}|${snap.effortStatus}`;
    if (cur === prev) break;
    prev = cur;
  }
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('ArrowRight');
    await sleep(250);
    meta = await readTriggerMeta(trigger);
    snap = await readMenuSnapshot(page);
    record(meta, snap);
    if (isMatch(meta.effort, snap.effortStatus)) {
      return { ok: true, changed: true, currentEffort: meta.effort, effortStatus: snap.effortStatus, observedEfforts: [...observed] };
    }
    const cur = `${meta.effort}|${snap.effortStatus}`;
    if (cur === prev) break;
    prev = cur;
  }
  return {
    ok: false, error: 'effort-not-available', wantEffort,
    currentEffort: meta.effort, effortStatus: snap.effortStatus, observedEfforts: [...observed],
  };
}

// 查看或切换模型 / 推理档位：不静默降级，找不到即如实返回可见选项
export async function cmdModel(args) {
  const want = args._[0] || args.name || null;
  const wantEffort = typeof args.effort === 'string' ? args.effort : null;
  return withEnsuredPage(async (page) => {
    const trigger = await visibleTrigger(page);
    if (!trigger) return { ok: false, error: 'model-trigger-not-found', url: page.url() };
    const beforeMeta = await readTriggerMeta(trigger);
    const snap = await ensureMenuOpen(page, trigger);
    const currentModel = snap.models.find((m) => m.selected)?.name || null;

    if (!want && !wantEffort) {
      await page.keyboard.press('Escape').catch(() => {});
      return {
        ok: true,
        currentModel,
        currentEffort: beforeMeta.effort,
        effortStatus: snap.effortStatus,
        triggerText: beforeMeta.text,
        hasReasoningSlider: snap.hasReasoningSlider,
        models: snap.models.map((m) => ({ name: m.name, selected: m.selected, raw: m.raw })),
        options: snap.options,
      };
    }

    let selectedModel = currentModel;
    if (want) {
      const candidates = snap.models.length
        ? snap.models
        : snap.options.map((raw, index) => ({ index, name: raw.split('|')[0].trim(), raw, selected: false }));
      const hit = matchModelOption(candidates, want);
      if (!hit) {
        await page.keyboard.press('Escape').catch(() => {});
        return {
          ok: false, error: 'model-not-available', want,
          currentModel, currentEffort: beforeMeta.effort, options: snap.options,
        };
      }
      if (snap.models.length) {
        await page.locator('[role="menu"] [role="menuitemradio"]').nth(hit.index).click();
      } else {
        await page.locator("[role='menuitem'], [role='option']", { hasText: hit.name }).first().click();
      }
      await sleep(800);
      selectedModel = hit.name;
    }

    let effortRes = null;
    if (wantEffort) {
      effortRes = await adjustReasoningEffort(page, trigger, wantEffort);
      await page.keyboard.press('Escape').catch(() => {});
      if (!effortRes.ok) return { ...effortRes, selectedModel, options: snap.options };
    } else {
      await page.keyboard.press('Escape').catch(() => {});
    }

    const afterMeta = await readTriggerMeta(trigger);
    return {
      ok: true,
      selected: selectedModel,
      currentModel: selectedModel,
      currentEffort: afterMeta.effort,
      effortStatus: effortRes?.effortStatus ?? snap.effortStatus,
      triggerText: afterMeta.text,
      options: snap.options,
    };
  });
}
