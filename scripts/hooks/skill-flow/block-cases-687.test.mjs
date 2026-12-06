// #687 的測試：S2-09 整體測試。對照表的每一道檢查都有一個以上會被擋下的案例，CI 在每個 PR 重跑全部案例。
// 接縫是 block-cases.mjs 的 findUncoveredChecks。案例的登記表也在那個檔。
// 這張票沒有新增擋下的條件，所以沒有 log-only 與試跑。紀錄不寫進 repo。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BLOCK_CASES, findUncoveredChecks, LOG_ONLY_BY_DESIGN, testNamesOf } from './block-cases.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '../../..');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const readTestFile = (file) => fs.readFileSync(path.join(here, file), 'utf8');

// 假的測試檔：只有一個會被擋下的案例與一個放行的案例。
const FAKE_FILE = 'fake.test.mjs';
const FAKE_SOURCE = `test('FAKE-01 假操作：缺少證明，被擋下', () => {});\ntest('FAKE-01：照規則做，放行', () => {});\n`;
const fakeRead = (file) => {
  if (file === FAKE_FILE) return FAKE_SOURCE;
  throw new Error(`讀不到 ${file}`);
};
const fakeMap = (checks) => ({ checks });
const BLOCKED = { file: FAKE_FILE, name: 'FAKE-01 假操作：缺少證明，被擋下' };

test('先寫會失敗的案例：對照表加一道沒有案例的假檢查，整體測試失敗，訊息寫出檢查編號與怎麼補', () => {
  const map = { ...REAL_MAP, checks: { ...REAL_MAP.checks, 'FAKE-99': { status: 'block' } } };
  const problems = findUncoveredChecks(map, { cases: BLOCK_CASES, readTestFile });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].id, 'FAKE-99');
  assert.match(problems[0].message, /FAKE-99/);
  assert.match(problems[0].message, /block-cases\.mjs/);
});

test('對照表登記的每一道檢查，都有一個以上會被擋下的案例，案例在測試檔裡找得到', () => {
  const problems = findUncoveredChecks(REAL_MAP, { cases: BLOCK_CASES, readTestFile });
  assert.deepEqual(problems, []);
  for (const id of Object.keys(REAL_MAP.checks)) {
    assert.ok((BLOCK_CASES[id] && BLOCK_CASES[id].length > 0) || LOG_ONLY_BY_DESIGN[id], `${id} 沒有案例`);
  }
});

test('登記的案例名稱在測試檔裡找不到：失敗，訊息寫出檔名與名稱', () => {
  const cases = { 'FAKE-01': [{ file: FAKE_FILE, name: 'FAKE-01 不存在的案例，被擋下' }] };
  const problems = findUncoveredChecks(fakeMap({ 'FAKE-01': { status: 'block' } }), { cases, readTestFile: fakeRead });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /找不到/);
  assert.match(problems[0].message, /fake\.test\.mjs/);
});

test('登記的案例是放行的案例（名稱沒有「擋」）：不算會被擋下的案例', () => {
  const cases = { 'FAKE-01': [{ file: FAKE_FILE, name: 'FAKE-01：照規則做，放行' }] };
  const problems = findUncoveredChecks(fakeMap({ 'FAKE-01': { status: 'block' } }), { cases, readTestFile: fakeRead });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /擋/);
});

test('登記的測試檔讀不到：失敗，不是放行', () => {
  const cases = { 'FAKE-01': [{ file: 'missing.test.mjs', name: '被擋下' }] };
  const problems = findUncoveredChecks(fakeMap({ 'FAKE-01': { status: 'block' } }), { cases, readTestFile: fakeRead });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /missing\.test\.mjs/);
});

test('登記表有的檢查，對照表已經沒有：失敗，要求刪掉這一列', () => {
  const cases = { 'FAKE-01': [BLOCKED], 'OLD-01': [BLOCKED] };
  const problems = findUncoveredChecks(fakeMap({ 'FAKE-01': { status: 'block' } }), { cases, readTestFile: fakeRead });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].id, 'OLD-01');
});

test('照規則做：有會被擋下的案例，放行', () => {
  const problems = findUncoveredChecks(fakeMap({ 'FAKE-01': { status: 'block' } }), { cases: { 'FAKE-01': [BLOCKED] }, readTestFile: fakeRead });
  assert.deepEqual(problems, []);
});

test('設計上只記錄的檢查可以免案例，但狀態改成 block 就必須補案例', () => {
  const logOnly = { 'FAKE-02': 'FAKE-02 只記錄，沒有擋下的條件' };
  const ok = findUncoveredChecks(fakeMap({ 'FAKE-02': { status: 'log-only' } }), { cases: {}, readTestFile: fakeRead, logOnlyByDesign: logOnly });
  assert.deepEqual(ok, []);
  const bad = findUncoveredChecks(fakeMap({ 'FAKE-02': { status: 'block' } }), { cases: {}, readTestFile: fakeRead, logOnlyByDesign: logOnly });
  assert.equal(bad.length, 1);
  assert.equal(bad[0].id, 'FAKE-02');
});

test('只有 S1-01 設計上只記錄，理由是它沒有擋下的條件', () => {
  assert.deepEqual(Object.keys(LOG_ONLY_BY_DESIGN), ['S1-01']);
  assert.equal(REAL_MAP.checks['S1-01'].status, 'log-only');
});

test('測試名稱的讀取：認單引號、反引號與雙引號，縮排的 test 也認，註解不認', () => {
  const src = ["test('甲：被擋下', () => {});", '  test(`乙：${x} 被擋下`, () => {});', 'test("丙：被擋下", () => {});', "// test('丁：註解', () => {});"].join('\n');
  assert.deepEqual(testNamesOf(src), ['甲：被擋下', '乙：${x} 被擋下', '丙：被擋下']);
});

const WORKFLOW = fs.readFileSync(path.join(REPO, '.github/workflows/skill-flow-check.yml'), 'utf8');
const README = fs.readFileSync(path.join(here, 'README.md'), 'utf8');

test('CI 新增一個工作 skill-flow-tests，在 PR 執行檢查程式的全部測試（npm run test:scripts）', () => {
  assert.match(WORKFLOW, /^ {2}skill-flow-tests:/m);
  const job = WORKFLOW.split(/^ {2}skill-flow-tests:/m)[1].split(/^ {2}[a-z][\w-]*:\s*$/m)[0];
  assert.match(job, /npm run test:scripts/);
  assert.match(job, /actions\/checkout@/);
  assert.match(WORKFLOW, /^on:\s*\n\s+pull_request:/m);
});

test('原有的受保護檔案工作不變，名稱 skill-flow-protected-files 照舊', () => {
  assert.match(WORKFLOW, /^ {2}skill-flow-protected-files:/m);
  assert.match(WORKFLOW, /name: skill-flow-protected-files/);
});

test('這個工作沒有秘密，權限仍是 contents: read', () => {
  assert.match(WORKFLOW, /^permissions:\s*\n\s+contents: read/m);
  assert.doesNotMatch(WORKFLOW, /secrets\./);
});

test('README 的檢查表有 S2-09 整體測試一列，寫出登記表、工作名稱與 #689', () => {
  const line = README.split('\n').find((l) => l.startsWith('| S2-09 整體測試'));
  assert.ok(line, '沒有 S2-09 整體測試的列');
  assert.equal(line.split('|').length - 2, 5);
  for (const word of ['block-cases.mjs', 'skill-flow-tests', '#689']) assert.ok(line.includes(word), word);
});
