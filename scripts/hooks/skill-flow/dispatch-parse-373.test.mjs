// #373 的單元測試：派工指令的 skill 行寫法（反引號、同一行有句號與 SKILL.md、外掛前綴），以及擋下訊息列出判準。
// 句子取自 2026-12-02 的真實派工紀錄被判成「名稱不在對照表」的寫法，路徑已換成假家目錄。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { evaluateDispatch, parseDispatch } from './dispatch-rules.mjs';
import { loadMap } from './lib.mjs';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const home = tmp('home');
const paths = {};
for (const e of loadMap().skills) {
  if (!e.skillMd.startsWith('~/')) continue;
  const file = path.join(home, e.skillMd.slice(2).replace(/\*/g, 'x'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `# ${e.name}\n`);
  paths[e.name] = file;
}
const event = (prompt) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '工作', prompt } });
const map = (enforce) => ({ ...loadMap(), enforce });

test('反引號包住的 skill 名稱：讀出名稱', () => {
  assert.deepEqual(parseDispatch('skill：`implement`、`tdd`\n票號：#1').skills, ['implement', 'tdd']);
  assert.deepEqual(parseDispatch('skill：`implement`').skills, ['implement']);
});

test('skill 與 SKILL.md 寫在同一行、用句號隔開（真實寫法 1）：只取第一句的名稱', () => {
  const line = `skill：\`implement\`。SKILL.md：\`${paths.implement}\`。開工前用 \`tdd\`、\`${paths.tdd}\``;
  assert.deepEqual(parseDispatch(`${line}\n票號：#349`).skills, ['implement']);
});

test('同一行的句號寫法（真實寫法 2）：diagram-design', () => {
  const line = `skill：\`diagram-design\`。SKILL.md：\`${paths['diagram-design']}\`。畫圖前用匯出方式 Python`;
  assert.deepEqual(parseDispatch(line).skills, ['diagram-design']);
});

test('外掛前綴與「的」：取後面的 skill 名稱', () => {
  assert.deepEqual(parseDispatch('skill：mattpocock-skills:code-review').skills, ['code-review']);
  assert.deepEqual(parseDispatch('skill：mattpocock-skills：code-review').skills, ['code-review']);
  assert.deepEqual(parseDispatch('skill：mattpocock-skills 的 code-review').skills, ['code-review']);
  assert.deepEqual(parseDispatch('skill：mattpocock-skills:code-review、tdd').skills, ['code-review', 'tdd']);
  assert.deepEqual(parseDispatch('skill：mattpocock-skills（code-review），SKILL.md 自己讀；只有文件').skills, ['code-review']);
});

test('原本的寫法不受影響：逗號、括號、none', () => {
  assert.deepEqual(parseDispatch('skill：implement, tdd, pr, writing-for-agents').skills, ['implement', 'tdd', 'pr', 'writing-for-agents']);
  assert.deepEqual(parseDispatch('skill：implement（含 tdd）').skills, ['implement']);
  assert.equal(parseDispatch('skill：none，只查一個檔案').none, true);
});

for (const enforce of [true, false]) {
  test(`enforce=${enforce}：真實寫法的派工放行，不再判成名稱不在對照表`, () => {
    const prompt = [`skill：\`implement\`。SKILL.md：\`${paths.implement}\`。開工前用 \`tdd\`、\`${paths.tdd}\``, '票號：#349', '完成條件：測試通過'].join('\n');
    assert.equal(evaluateDispatch(event(prompt), map(enforce), { home }).action, 'allow');
  });
}

test('名稱真的不在對照表時仍然擋下', () => {
  const r = evaluateDispatch(event('skill：`not-a-skill`。SKILL.md：x'), map(true), { home });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'unknown-skill');
});

test('擋下訊息列出該 skill 的判準（缺 SKILL.md 位置）', () => {
  const entry = loadMap().skills.find((e) => e.name === 'wayfinder');
  assert.ok(entry.criteria.length > 0);
  const r = evaluateDispatch(event('skill：wayfinder\n票號：#1'), map(true), { home });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'missing-skill');
  assert.match(r.message, /判準（wayfinder）/);
  for (const c of entry.criteria) assert.ok(r.message.includes(c), `訊息缺判準：${c}`);
});

test('擋下訊息列出該 skill 的判準（沒寫 skill 行，由 triggers 命中）', () => {
  const r = evaluateDispatch(event('請用 wayfinder 立地圖'), map(true), { home });
  assert.equal(r.action, 'block');
  assert.match(r.message, /判準（wayfinder）/);
});

test('沒有判準的 skill：訊息不出現判準標題', () => {
  const noCriteria = loadMap().skills.find((e) => !e.criteria?.length && e.skillMd.startsWith('~/'));
  const r = evaluateDispatch(event(`skill：${noCriteria.name}\n票號：#1`), map(true), { home });
  assert.equal(r.action, 'block');
  assert.doesNotMatch(r.message, /判準（/);
});

test('不是已知 skill 的擋下（unknown-skill）：不出現判準標題', () => {
  const r = evaluateDispatch(event('skill：nope'), map(true), { home });
  assert.doesNotMatch(r.message, /判準（/);
});
