// #704 的測試：開場檢查的旗標檢查（規格 #699 的「開場檢查」）。
// 縫：真實的 session-start-check.mjs 跑在假家目錄上。測試用子行程執行，設定 SKILL_FLOW_HOME、SKILL_FLOW_LOG_DIR，
// 再檢查輸出與結束碼。紀錄一律寫進暫存資料夾，不寫進 repo 的 .claude/skill-flow-loads/。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { markWorker } from './artifact-gate-lib.mjs';
import { buildWarning, MAX_CONTEXT_CHARS } from './session-start-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, 'session-start-check.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-704-${name}-`));
const START = { session_id: 's704', hook_event_name: 'SessionStart', source: 'startup' };

const NAMES = ['to-spec', 'to-tickets', 'wayfinder', 'handoff'];

/** 在假家目錄放某個外掛版本的某個 skill。回傳 SKILL.md 路徑。 */
function plant(home, { version = '1.3.1', category = 'engineering', skill, text, market = 'some-market' }) {
  const dir = path.join(home, '.claude/plugins/cache', market, 'mattpocock-skills', version, 'skills', category, skill);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, text);
  return file;
}
const flagged = (name) => `---\nname: ${name}\ndescription: "說明 ${name}"\ndisable-model-invocation: true\n---\n\n# ${name}\n`;
const clean = (name) => `---\nname: ${name}\ndescription: "說明 ${name}"\n---\n\n# ${name}\n`;

/**
 * 一個測試的環境：假家目錄、紀錄資料夾、對照表（只有旗標名單與指定的 skills）、沒有卡的說明檔。
 * 工作對話不交付流程第一步卡，所以輸出只剩警告。
 */
function setup({ flagSkills = NAMES, skills = [], worker = true } = {}) {
  const home = tmp('home');
  const logDir = tmp('log');
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify({ enforce: true, flagSkills, skills }));
  if (worker) markWorker(logDir, { sessionId: START.session_id, source: 'session' });
  return { home, logDir, mapFile };
}

function run(env, extraEnv = {}, event = START) {
  const r = spawnSync('node', [SCRIPT], {
    input: JSON.stringify(event),
    encoding: 'utf8',
    env: {
      ...process.env,
      SKILL_FLOW_HOME: env.home,
      SKILL_FLOW_ROOT: env.home,
      SKILL_FLOW_LOG_DIR: env.logDir,
      SKILL_FLOW_MAP: env.mapFile,
      ...extraEnv,
    },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ctx: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '' };
}

const REAPPLY = 'npm run skill-flow:reapply-flags';
const count = (text, needle) => text.split(needle).length - 1;

test('有一個旗標被蓋回來：開場內容有警告，列出 skill 名稱、版本與重套指令', () => {
  const env = setup();
  plant(env.home, { skill: 'to-spec', text: clean('to-spec') });
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  const r = run(env);
  assert.equal(r.status, 0);
  assert.match(r.ctx, /\[skill-flow 警告\]/);
  assert.match(r.ctx, /to-tickets/);
  assert.match(r.ctx, /1\.3\.1/);
  assert.ok(r.ctx.includes(REAPPLY));
  assert.ok(!r.ctx.includes('to-spec'), '乾淨的 skill 不列出');
});

test('警告要求主控在第一則回覆轉述給使用者', () => {
  const env = setup();
  plant(env.home, { skill: 'wayfinder', text: flagged('wayfinder') });
  assert.match(run(env).ctx, /主控必須在第一則回覆[^\n]*轉述給使用者/);
});

test('警告寫明：重套之前改讀原檔全文做事，工作不停，主控不自己執行重套指令除非使用者要求', () => {
  const env = setup();
  plant(env.home, { skill: 'wayfinder', text: flagged('wayfinder') });
  const ctx = run(env).ctx;
  assert.match(ctx, /重套之前[^\n]*改讀 skill 原檔全文[^\n]*工作不停/);
  assert.match(ctx, /主控不自己執行重套指令[^\n]*除非使用者要求/);
});

test('多個外掛版本並存：每個仍有旗標的版本都列出，乾淨的版本不列出', () => {
  const env = setup();
  plant(env.home, { version: '1.3.1', skill: 'to-tickets', text: flagged('to-tickets') });
  plant(env.home, { version: '1.4.0', skill: 'to-tickets', text: flagged('to-tickets') });
  plant(env.home, { version: '1.5.0', skill: 'to-tickets', text: clean('to-tickets') });
  const ctx = run(env).ctx;
  assert.match(ctx, /1\.3\.1/);
  assert.match(ctx, /1\.4\.0/);
  assert.ok(!ctx.includes('1.5.0'));
});

test('一個 skill 在不同分類資料夾找到時照樣檢查；in-progress 資料夾與名單外的 skill 不檢查', () => {
  const env = setup();
  plant(env.home, { category: 'productivity', skill: 'handoff', text: flagged('handoff') });
  plant(env.home, { skill: 'setup-matt-pocock-skills', text: flagged('setup-matt-pocock-skills') });
  plant(env.home, { category: 'in-progress', skill: 'to-spec', text: flagged('to-spec') });
  const ctx = run(env).ctx;
  assert.match(ctx, /handoff/);
  assert.ok(!ctx.includes('setup-matt-pocock-skills'));
  assert.ok(!ctx.includes('to-spec'));
});

test('旗標值不是 true 時不警告', () => {
  const env = setup();
  plant(env.home, { skill: 'to-spec', text: flagged('to-spec').replace('disable-model-invocation: true', 'disable-model-invocation: false') });
  const r = run(env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('全部乾淨：沒有輸出，結束碼 0', () => {
  const env = setup();
  for (const skill of NAMES) plant(env.home, { skill, text: clean(skill) });
  const r = run(env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('一個外掛版本都找不到：不另外警告旗標，沒有輸出', () => {
  const env = setup();
  const r = run(env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('外掛目錄不存在時不報錯，也不留錯誤紀錄', () => {
  const env = setup();
  fs.rmSync(env.home, { recursive: true, force: true });
  const r = run(env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(fs.existsSync(path.join(env.logDir, 'errors.jsonl')), false);
});

test('外掛版本裝了，但名單內的 skill 都找不到：沒有旗標警告', () => {
  const env = setup();
  plant(env.home, { skill: 'something-else', text: flagged('something-else') });
  assert.equal(run(env).stdout, '');
});

test('旗標警告與位置警告合成同一則，只有一個警告標頭，兩邊的內容都在', () => {
  const env = setup({ skills: [{ name: 'x', skillMd: '~/nope/*/SKILL.md' }] });
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  const ctx = run(env).ctx;
  assert.equal(count(ctx, '[skill-flow 警告]'), 1);
  assert.match(ctx, /x：找不到，樣式 ~\/nope\/\*\/SKILL\.md/);
  assert.match(ctx, /to-tickets/);
  assert.ok(ctx.includes(REAPPLY));
  assert.ok(ctx.length <= MAX_CONTEXT_CHARS);
});

test('主控的開場：旗標警告與流程第一步卡同時交付', () => {
  const env = setup({ worker: false });
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  const ctx = run(env).ctx;
  assert.match(ctx, /\[skill-flow 警告\]/);
  assert.match(ctx, /流程第一步卡/);
});

test('位置警告很長又有旗標：總長不超過 9000 字元，旗標警告完整保留，寫出位置警告未列出的筆數', () => {
  const skills = Array.from({ length: 400 }, (_, i) => ({ name: `skill-${i}`, skillMd: `~/nope-${i}/*/SKILL.md` }));
  const env = setup({ skills });
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  const ctx = run(env).ctx;
  assert.ok(ctx.length <= MAX_CONTEXT_CHARS, `長度 ${ctx.length}`);
  assert.ok(ctx.includes(REAPPLY));
  assert.match(ctx, /to-tickets/);
  assert.match(ctx, /另有 \d+ 項未列出/);
});

test('旗標清單很長：總長不超過 9000 字元，寫出旗標警告未列出的筆數', () => {
  const flagSkills = Array.from({ length: 300 }, (_, i) => `skill-with-a-rather-long-name-${i}`);
  const env = setup({ flagSkills });
  for (const skill of flagSkills) plant(env.home, { skill, text: flagged(skill) });
  const ctx = run(env).ctx;
  assert.ok(ctx.length <= MAX_CONTEXT_CHARS, `長度 ${ctx.length}`);
  assert.ok(ctx.includes(REAPPLY));
  assert.match(ctx, /另有 \d+ 筆旗標未列出/);
});

test('buildWarning 只有位置警告時，內容與舊版相同（沒有旗標段落）', () => {
  const text = buildWarning([{ skill: 'grilling', pattern: '~/x/SKILL.md', via: null }]);
  assert.match(text, /^\[skill-flow 警告\] 對照表內有 SKILL\.md 位置找不到。/);
  assert.ok(!text.includes(REAPPLY));
});

test('程式出錯時結束碼仍是 0：有一個檔案讀不到，其他旗標照常警告並留錯誤紀錄', (t) => {
  const env = setup();
  const bad = plant(env.home, { skill: 'to-spec', text: flagged('to-spec') });
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  fs.chmodSync(bad, 0o000);
  t.after(() => fs.chmodSync(bad, 0o644));
  // 以 root 執行時 chmod 擋不住讀取，這個案例沒有意義。
  if (process.getuid?.() === 0) return t.skip('root 讀得到 000 的檔案');
  const r = run(env);
  assert.equal(r.status, 0);
  assert.match(r.ctx, /to-tickets/);
  const errors = fs.readFileSync(path.join(env.logDir, 'errors.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(errors.some((e) => e.hook === 'session-start-check'));
});

test('程式出錯時結束碼仍是 0：旗標名單格式不對、壞輸入、對照表壞掉', () => {
  const env = setup();
  fs.writeFileSync(env.mapFile, JSON.stringify({ enforce: true, flagSkills: 'to-tickets', skills: [] }));
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  const r = run(env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  fs.writeFileSync(env.mapFile, '{ not json');
  assert.equal(run(env).status, 0);
  const bad = spawnSync('node', [SCRIPT], { input: 'not json', encoding: 'utf8', env: { ...process.env, SKILL_FLOW_HOME: env.home, SKILL_FLOW_LOG_DIR: env.logDir } });
  assert.equal(bad.status, 0);
});

test('名單內有非字串項目或空名單：不警告，結束碼 0', () => {
  const env = setup({ flagSkills: [] });
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  assert.equal(run(env).stdout, '');
  fs.writeFileSync(env.mapFile, JSON.stringify({ enforce: true, flagSkills: [42, null, ''], skills: [] }));
  const r = run(env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('這份測試沒有寫進 repo 內的 .claude/skill-flow-loads/', () => {
  const repoLogs = path.resolve(here, '../../../.claude/skill-flow-loads');
  const before = fs.existsSync(repoLogs) ? fs.readdirSync(repoLogs).sort() : [];
  const env = setup();
  plant(env.home, { skill: 'to-tickets', text: flagged('to-tickets') });
  run(env);
  const after = fs.existsSync(repoLogs) ? fs.readdirSync(repoLogs).sort() : [];
  assert.deepEqual(after, before);
});
