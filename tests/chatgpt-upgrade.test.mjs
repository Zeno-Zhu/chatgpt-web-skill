import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { matchModelOption, normalizeEffort } from '../scripts/chatgpt/commands-model.mjs';
import { projectIdOf, parseProjectSourceLines } from '../scripts/chatgpt/commands-project.mjs';
import { convIds, classifyProbe } from '../scripts/chatgpt/wait-completion.mjs';
import { attachmentNameRe, SELECTORS } from '../scripts/compose.mjs';
import { routeDecision, methodRoute } from '../scripts/chatgpt/commands-route.mjs';

const cli = fileURLToPath(new URL('../scripts/chatgpt.mjs', import.meta.url));
const rootDir = path.dirname(path.dirname(cli));

test('model matcher prefers exact name so GPT-6 does not match GPT-6.2', () => {
  const models = [
    { index: 0, name: 'GPT-6.2', raw: 'GPT-6.2', selected: true },
    { index: 1, name: 'GPT-6', raw: 'GPT-6', selected: false },
    { index: 2, name: 'GPT-5.6', raw: 'GPT-5.6 | Leaving on December 23', selected: false },
  ];
  assert.equal(matchModelOption(models, 'GPT-6')?.name, 'GPT-6');
  assert.equal(matchModelOption(models, 'gpt-6.2')?.name, 'GPT-6.2');
  assert.equal(matchModelOption(models, '5.6')?.name, 'GPT-5.6');
  // 坏样本：不存在的模型不静默降级
  assert.equal(matchModelOption(models, 'GPT-99'), null);
});

test('reasoning effort normalization handles English status text and Chinese aliases', () => {
  assert.equal(normalizeEffort('High, 3 of 3.'), 'high');
  assert.equal(normalizeEffort('Standard'), 'medium');
  assert.equal(normalizeEffort('低'), 'low');
  assert.equal(normalizeEffort('深度'), 'high');
  assert.equal(normalizeEffort('max'), 'max');
});

test('project URL and source row parsing handles both English and Chinese UI', () => {
  assert.equal(projectIdOf('https://chatgpt.com/g/g-p-6abe772872f48191aa0aae6c5a721099/project'), 'g-p-6abe772872f48191aa0aae6c5a721099');
  assert.equal(projectIdOf('https://chatgpt.com/g/g-p-6ad8e0179268819190d7a75acc86b8d4-hai-wai-ju-ben-1/c/6ad8e5cc-3bec-83ea-abdb-baf6039775db'), 'g-p-6ad8e0179268819190d7a75acc86b8d4');
  assert.equal(projectIdOf('https://chatgpt.com/c/6b1a1796-8c24-83e8-8fd7-03f6efadf285'), null);

  assert.deepEqual(
    parseProjectSourceLines('AI时代的产品思维与需求表达-Lesson01.html\nFile\nNov 28'),
    { name: 'AI时代的产品思维与需求表达-Lesson01.html', type: 'File', date: 'Nov 28' },
  );
  assert.deepEqual(
    parseProjectSourceLines('Z00-短剧最高创作原则.md\n文件\n10月22日'),
    { name: 'Z00-短剧最高创作原则.md', type: '文件', date: '10月22日' },
  );
  assert.equal(parseProjectSourceLines('   \n  '), null);
});

test('convIds distinguishes temporary URLs (WEB and local-chatgpt) from permanent UUIDs', () => {
  assert.deepEqual(convIds('https://chatgpt.com/c/local-chatgpt%3Acb661cd4-e40c-42c3-b328-b6e74cd1c6a5?temporary-chat=true'), {
    projectId: null, conversationId: 'local-chatgpt%3Acb661cd4-e40c-42c3-b328-b6e74cd1c6a5', temporary: true,
  });
  assert.deepEqual(convIds('https://chatgpt.com/c/WEB:3785019b-b736-43ea-a7b6-6538be70c20d'), {
    projectId: null, conversationId: 'WEB:3785019b-b736-43ea-a7b6-6538be70c20d', temporary: true,
  });
  assert.deepEqual(convIds('https://chatgpt.com/c/6b1a19b4-7d94-83e8-a2b2-14d40760057b'), {
    projectId: null, conversationId: '6b1a19b4-7d94-83e8-a2b2-14d40760057b', temporary: false,
  });
});

test('probe classifier blocks bad states and passes valid replies', () => {
  assert.equal(classifyProbe({ authWall: true, rateLimit: false }, { sawStop: false, sawTarget: false, text: '', errorText: null }), 'auth_required');
  assert.equal(classifyProbe({ authWall: false, rateLimit: true }, { sawStop: true, sawTarget: true, text: 'hi', errorText: null }), 'rate_limit');
  assert.equal(classifyProbe({ authWall: false, rateLimit: false }, { sawStop: true, sawTarget: true, text: 'hi', errorText: '信息流回答错误' }), 'network_error');
  assert.equal(classifyProbe({ authWall: false, rateLimit: false }, { sawStop: false, sawTarget: false, text: '', errorText: null }), 'ui_changed');
  assert.equal(classifyProbe({ authWall: false, rateLimit: false }, { sawStop: true, sawTarget: true, text: '', errorText: null }), 'empty_response');
  assert.equal(classifyProbe({ authWall: false, rateLimit: false }, { sawStop: true, sawTarget: true, text: 'Log in instructions', errorText: null }), null);
});

test('attachment regex tolerates dedup suffix and SELECTORS include upgraded attributes', () => {
  const re = attachmentNameRe('spec.md');
  assert.equal(re.test('spec.md'), true);
  assert.equal(re.test('spec(2).md'), true);
  assert.equal(re.test('other.md'), false);
  assert.match(SELECTORS.assistant, /data-response-body/);
  assert.match(SELECTORS.modelTrigger, /data-composer-model-picker/);
});

test('routeDecision and methodRoute reject invalid scores and enforce gates', () => {
  assert.equal(routeDecision({ impact: 5, uncertainty: 0, gap: 0 }).ok, false);
  assert.equal(routeDecision({ impact: 0, uncertainty: 1, gap: 1 }).mode, 'LOCAL');
  assert.equal(routeDecision({ impact: 1, uncertainty: 1, gap: 1 }).mode, 'LOCAL_FIRST');
  assert.equal(routeDecision({ impact: 2, uncertainty: 1, gap: 2 }).mode, 'CONSULT');
  assert.equal(routeDecision({ mode: 'generation' }).mode, 'GENERATION');

  assert.equal(methodRoute({ f: 2, v: 2 }).blocked, true);
  assert.equal(methodRoute({ a: 2, v: 2 }).operator, 'M4');
  assert.equal(methodRoute({ v: 2, p: 2 }).action, 'decompose');
});

test('CLI entry wires state, route, method and rejects unknown commands', () => {
  const stateOut = JSON.parse(execFileSync(process.execPath, [cli, 'state', '--json'], { cwd: rootDir, encoding: 'utf8' }));
  assert.equal(stateOut.ok, true);
  assert.equal(stateOut.protocol_version, 1);

  const routeOut = JSON.parse(execFileSync(process.execPath, [cli, 'route', '--impact', '2', '--uncertainty', '1', '--gap', '2', '--json'], { cwd: rootDir, encoding: 'utf8' }));
  assert.equal(routeOut.mode, 'CONSULT');

  assert.throws(() => execFileSync(process.execPath, [cli, 'nonexistent-cmd'], { cwd: rootDir, stdio: 'pipe' }));
});
