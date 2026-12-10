// chatgpt-web · 路由 Gate（该不该问）与方法论 Router（用哪套思维）

export const BUDGET = {
  promptSoft: 6000,
  promptHard: 12000,
  readDefault: 4000,
  output: { decision: 1200, review: 2000, generation: null, evidence: 2000 },
};

export function routeDecision({ impact, uncertainty, gap, mode = 'auto' }) {
  const dims = { impact, uncertainty, gap };
  if (mode === 'generation') {
    return {
      ok: true, mode: 'GENERATION', action: 'delegate', score: null, dimensions: dims,
      outputBudget: BUDGET.output.generation,
      reason: '能力委托：产出量或领域非所长，不需要评分',
    };
  }
  if (mode === 'evidence') {
    return {
      ok: true, mode: 'EXTERNAL_EVIDENCE', action: 'delegate', score: null, dimensions: dims,
      outputBudget: BUDGET.output.evidence,
      reason: '外部事实：结论依赖本地没有可靠来源的当前事实',
    };
  }
  for (const [k, v] of Object.entries(dims)) {
    if (!Number.isInteger(v) || v < 0 || v > 2) {
      return { ok: false, error: `dimension-out-of-range: ${k}=${v}（必须是 0/1/2；委托类请用 --mode generation|evidence）` };
    }
  }
  const score = impact + uncertainty + gap;
  if (score >= 4) {
    return {
      ok: true, mode: 'CONSULT', action: 'consult', score, dimensions: dims,
      outputBudget: BUDGET.output[gap >= 2 ? 'review' : 'decision'],
      consultType: gap >= 2 ? 'SEMANTIC_REVIEW' : 'DECISION',
      reason: `A+U+V=${score} >= 4：影响大或不确定性高或缺少客观验证器`,
    };
  }
  if (score <= 2) {
    return {
      ok: true, mode: 'LOCAL', action: 'proceed', score, dimensions: dims,
      outputBudget: 0,
      reason: `A+U+V=${score} <= 2：本地可判定，调用 GPT 属浪费`,
    };
  }
  return {
    ok: true, mode: 'LOCAL_FIRST', action: 'verify_then_decide', score, dimensions: dims,
    outputBudget: 0,
    reason: `A+U+V=${score} = 3：先做一次廉价本地验证（跑测试/查文档/grep），再复算本 Gate`,
  };
}

export async function cmdRoute(args) {
  const pick = (v) => (v === undefined ? undefined : Number(v));
  const r = routeDecision({
    impact: pick(args.impact), uncertainty: pick(args.uncertainty), gap: pick(args.gap),
    mode: args.mode || 'auto',
  });
  if (!r.ok) return r;
  return {
    ...r,
    rubric: {
      impact: '0=单点易撤销 / 1=多文件或影响后续步骤 / 2=架构、用户可见行为、外部副作用、难回滚',
      uncertainty: '0=已有明确答案 / 1=有两个合理方案 / 2=证据冲突或不知哪条路对',
      gap: '0=测试或编译器可完整证明 / 1=只能部分证明 / 2=主要靠语义、产品、架构、审美判断',
    },
    budgets: {
      promptCharsSoft: BUDGET.promptSoft, promptCharsHard: BUDGET.promptHard,
      readCharsDefault: BUDGET.readDefault, outputChars: r.outputBudget,
    },
  };
}

export function methodRoute(sig) {
  const g = (k) => (sig[k] === undefined ? 0 : Number(sig[k]));
  const keys = ['f', 'v', 'e', 'p', 'a', 'm', 'x'];
  for (const k of keys) {
    const v = Number(sig[k] ?? 0);
    if (!Number.isInteger(v) || v < 0 || v > 2) {
      return { ok: false, error: `signal-out-of-range: ${k}=${sig[k]}（必须是 0/1/2）` };
    }
  }
  const F = g('f'), V = g('v'), E = g('e'), P = g('p'), A = g('a'), M = g('m');
  const domains = [];
  if (V === 2) domains.push('M1');
  if (E === 2) domains.push('M2');
  if (M === 2 && E >= 1) domains.push('M2');
  if (P === 2) domains.push('M3');

  if (F === 2) {
    return {
      ok: true, primary: 'NONE', blocked: true, action: 'verify_first',
      reason: 'F=2：结论高度依赖未验证事实。先 verify/research/experiment，更新事实后重新 Router。',
      guards: [
        '防"垃圾进 M2"：从幸存者样本萃取出漂亮方法论',
        '防"过早进 M1"：事实没搞清，却被解释成价值冲突',
      ],
      signals: sig,
    };
  }
  if (A === 2) {
    return {
      ok: true, primary: 'NONE', operator: 'M4', action: 'ask_user_then_reroute',
      reason: 'A=2：关键答案只能由用户提供，模型无权替代。用 M4 追问技法补齐 Authority 后重新 Router。',
      note: 'Authority-bound 未知不得用假设替代（不得"先假设增长优先继续"）',
      signals: sig,
    };
  }
  if (P === 2 && !domains.length) {
    return {
      ok: true, primary: 'GATE', gate: 'prompt-solvability', action: 'classify_then_route',
      reason: 'P=2：先判断是否真属于提示词/上下文/调用结构问题。资料、工具、模型能力、流程问题 → NONE / 返回流程修复',
      signals: sig,
    };
  }
  const uniq = [...new Set(domains)];
  if (!uniq.length) {
    return {
      ok: true, primary: 'NONE', action: 'proceed',
      reason: '无信号达到主导（或方法论不会改变后续行动）——不用方法论是默认',
      signals: sig,
    };
  }
  if (uniq.length > 1) {
    return {
      ok: true, primary: null, conflict: uniq, action: 'decompose',
      reason: '多个方法论同时达主导：禁止揉成一个"大方法论"，按依赖顺序拆阶段、逐阶段路由；一条 Atomic Action 只允许一个 Primary Method',
      forbidden: uniq.includes('M1') && uniq.includes('M3')
        ? 'M1+M3 同步：一个允许"清晰但无解"，一个面向任务求解，Acceptance 天然冲突' : null,
      signals: sig,
    };
  }
  const primary = uniq[0];
  const reasons = { M1: 'V=2 价值/目标冲突', M2: 'E/M=2 需提炼可迁移机制', M3: 'P=2 提示词或调用结构杠杆' };
  return {
    ok: true, primary, action: 'apply',
    operator: primary === 'M1' ? 'M4' : null,
    reason: reasons[primary], signals: sig,
    acceptance: primary === 'M1'
      ? '核心矛盾已明确 + 关键价值与假设已显性化 + 知道哪些部分无法靠推理消除 + 得到 Decision Boundary 或 end: unresolved-but-clarified'
      : null,
    orderNote: primary === 'M1' ? null : '事实/机制未清时先 M2 → M1；只要可迁移规则则 M2 完成后结束，不为了"深度"追加 M1',
  };
}

export async function cmdMethod(args) {
  const r = methodRoute(args);
  if (!r.ok) return r;
  return {
    ...r,
    rubric: {
      f: '0=事实充足 / 1=部分依赖未验证 / 2=结论高度依赖未验证的外部事实或证据质量',
      v: '0=无冲突 / 1=存在但非主导 / 2=价值或目标冲突主导，补事实无法消除',
      e: '0=无需萃取 / 1=部分 / 2=输入主要是案例/经验/流程/失败记录',
      p: '0=无关 / 1=部分 / 2=问题可能靠改提示词或调用结构显著改善',
      a: '0=可自决 / 1=部分 / 2=关键答案只能由用户提供，模型无权替代',
      m: '0=机制清楚 / 1=部分 / 2=知道现象但不知道为什么',
      x: '0=一次性 / 1=可能复用 / 2=结果要跨执行者/跨轮/跨版本继续使用',
    },
    gates: ['G1 Problem Validity（能不能开始）', 'G2 Decision Delta（值不值得继续）', 'G3 Commit（能不能生效）'],
  };
}
