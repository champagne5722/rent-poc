// #385 的測試：擋下訊息只給修正這一次所需的內容，不列整份對照表。
// 用真實的對照表與假家目錄，不啟動 Claude Code。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { decideArtifact } from './artifact-gate-lib.mjs';
import { evaluateDispatchRoles } from './dispatch-roles.mjs';
import { evaluateDispatch, TEMPLATE_PATH } from './dispatch-rules.mjs';
import { decideDispatch, loadMap, MESSAGE_MAX } from './lib.mjs';

const map = { ...loadMap(), enforce: true };
const names = map.skills.map((e) => e.name);

/** 假家目錄：真實對照表裡每個以 ~ 開頭的 skill 都放一份 SKILL.md。 */
function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-385-'));
  const paths = {};
  for (const e of map.skills) {
    if (!e.skillMd.startsWith('~/')) continue;
    const file = path.join(home, e.skillMd.slice(2).replace(/\*/g, 'x'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${e.name}\n`);
    paths[e.name] = file;
  }
  return { home, paths };
}
const { home, paths } = makeHome();
const agent = (prompt) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt } });
const dispatch = (prompt) => evaluateDispatchRoles(agent(prompt), map, { home, logDir: fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-385-log-')) });

const countListed = (msg) => names.filter((n) => new RegExp(`(^|[^A-Za-z0-9-])${n}($|[^A-Za-z0-9-])`).test(msg)).length;
function assertKept(msg) {
  assert.ok(msg.includes(TEMPLATE_PATH), '必須含派工範本的位置');
  assert.match(msg, /skill：none，理由/);
}

test('比對到某個 skill 但缺位置：只列這個 skill 的名稱、SKILL.md 位置與判準', () => {
  const r = dispatch('skill：diagram-design\n票號：#1\n完成條件：畫圖');
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'missing-skill');
  assert.match(r.message, /diagram-design/);
  assert.ok(r.message.includes(paths['diagram-design']));
  assert.match(r.message, /判準/);
  assert.ok(countListed(r.message) <= 3, `只列比對到的 skill，實際列出 ${countListed(r.message)} 個名稱`);
  assertKept(r.message);
  assert.ok(r.message.length <= MESSAGE_MAX);
});

test('舊式比對（指令內容符合某 skill 的樣式，但沒寫名稱與位置）：只列比對到的 skill', () => {
  const r = decideDispatch(agent('幫我拆票，把 #298 拆成可實作的工作'), map, { home });
  assert.equal(r.action, 'block');
  assert.match(r.message, /to-tickets/);
  assert.ok(r.message.includes(paths['to-tickets']));
  assert.ok(countListed(r.message) <= 3);
  assert.ok(r.message.length <= MESSAGE_MAX);
});

test('沒有 skill：行：列出所有 skill 的名稱（只有名稱），給對照表與範本的位置', () => {
  const r = dispatch('查一下 #305 的內容\n完成條件：回報行數');
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-skill');
  assert.equal(countListed(r.message), names.length, '每個 skill 的名稱都要列出');
  assert.ok(r.message.includes('scripts/hooks/skill-flow/skill-map.json'));
  assert.ok(!r.message.includes(home), '不列 SKILL.md 位置');
  assert.ok(!/情境：|負責的產出物：/.test(r.message), '不列情境與產出物');
  assertKept(r.message);
  assert.ok(r.message.length <= MESSAGE_MAX);
});

test('skill 名稱不在對照表：列出最接近的名稱與所有名稱', () => {
  const r = dispatch('skill：implment\n票號：#1');
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'unknown-skill');
  assert.match(r.message, /implment/);
  assert.match(r.message, /最接近：[^\n]*implement/);
  assert.equal(countListed(r.message), names.length);
  assert.ok(!r.message.includes(home));
  assertKept(r.message);
  assert.ok(r.message.length <= MESSAGE_MAX);
});

test('其他派工違規（缺票號、沒寫 none 的理由、高風險起點）的訊息也縮短並保留範本位置', () => {
  const cases = [
    dispatch(`skill：implement\nSKILL.md：${paths.implement}\n完成條件：做完`),
    dispatch('skill：none\n完成條件：做完'),
    dispatch(`skill：implement\nSKILL.md：${paths.implement}\n票號：#1\n類別：金流\n起點：小改動`),
  ];
  for (const r of cases) {
    assert.equal(r.action, 'block', r.reason);
    assert.ok(r.message.length <= MESSAGE_MAX, `${r.reason}：${r.message.length} 字元`);
    assert.ok(countListed(r.message) <= 3, `${r.reason} 不列整份名稱`);
    assertKept(r.message);
  }
});

test('主對話限定與缺報告位置的訊息：只列比對到的 skill', () => {
  const main = dispatch(`skill：wayfinder\nSKILL.md：${paths.wayfinder ?? ''}\n票號：#1`);
  const research = dispatch(`skill：research\nSKILL.md：${paths.research ?? paths['mattpocock-skills:research'] ?? ''}`);
  for (const r of [main, research]) {
    if (r.action !== 'block') continue; // SKILL.md 位置在假家目錄不一定存在，沒擋下的不比
    assert.ok(r.message.length <= MESSAGE_MAX, r.reason);
    assert.ok(countListed(r.message) <= 3, r.reason);
    assert.ok(r.message.includes(TEMPLATE_PATH));
  }
  assert.equal(main.reason, 'main-conversation-only');
  assert.ok(main.message.length <= MESSAGE_MAX);
});

test('找不到 SKILL.md 的訊息只列這個 skill', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-385-empty-'));
  const r = evaluateDispatch(agent('skill：implement\n票號：#1'), map, { home: empty });
  assert.equal(r.reason, 'skill-md-not-found');
  assert.ok(countListed(r.message) <= 3);
  assert.ok(r.message.length <= MESSAGE_MAX);
});

test('產出物閘門的擋下訊息不列整份對照表（只有名稱）', () => {
  const ctx = { role: 'controller', hasLoaded: () => false, isCodeFile: () => true, home };
  const edit = decideArtifact({ tool_name: 'Edit', tool_input: { file_path: '/r/src/a.ts' } }, map, ctx);
  assert.equal(edit.reason, 'controller-edits-code');
  assert.ok(!/情境：|負責的產出物：/.test(edit.message));
  assert.ok(!edit.message.includes(home));
  assert.ok(edit.message.length <= MESSAGE_MAX);
  const create = decideArtifact({ tool_name: 'Bash', tool_input: { command: 'gh issue create --title t --body b' } }, map, { ...ctx, role: 'worker' });
  assert.equal(create.reason, 'skill-not-loaded');
  assert.ok(!/情境：|負責的產出物：/.test(create.message));
  assert.ok(create.message.length <= MESSAGE_MAX);
});

test('判準很長時，訊息仍不超過上限（截斷判準）', () => {
  const long = { ...map, skills: map.skills.map((e) => (e.name === 'diagram-design' ? { ...e, criteria: ['很長的判準。'.repeat(400)] } : e)) };
  const r = evaluateDispatchRoles(agent('skill：diagram-design\n票號：#1'), long, { home, logDir: fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-385-log-')) });
  assert.equal(r.action, 'block');
  assert.ok(r.message.length <= MESSAGE_MAX);
  assertKept(r.message);
});

test('MESSAGE_MAX 是 1500', () => {
  assert.equal(MESSAGE_MAX, 1500);
});
