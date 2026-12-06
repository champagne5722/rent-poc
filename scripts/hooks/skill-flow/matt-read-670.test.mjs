// #670 的測試：R-01 引用 Matt 的 skill 檔之前必須讀過全文。
// 接縫：checkpoint-gate.mjs（PreToolUse，留言）、load-recorder.mjs（PostToolUse，Read 與 Skill）、skip-flow.mjs（斜線指令）、recordDelivery（程式交付）。
// 紀錄與假的外掛資料夾一律放在暫存目錄。R-01 不查 GitHub，所以沒有假的查詢結果。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decisionLogPath, extractLoad, extractSlashLoad, loadLogPath, loadMap } from './lib.mjs';
import { recordDelivery } from './skill-deliver.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKPOINT = path.join(here, 'checkpoint-gate.mjs');
const RECORDER = path.join(here, 'load-recorder.mjs');
const PROMPT_HOOK = path.join(here, 'skip-flow.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

/** 假的家目錄：放一份 Matt 外掛的資料夾，檔名與真的外掛一致。 */
function setup(status = 'block') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-670-'));
  const home = path.join(root, 'home');
  const skills = path.join(home, '.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering');
  for (const [dir, files] of Object.entries({ 'ask-matt': ['SKILL.md', 'PHASE-BOUNDARIES.md'], tdd: ['SKILL.md', 'tests.md'] })) {
    fs.mkdirSync(path.join(skills, dir), { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(skills, dir, f), `# ${dir}/${f}\n`);
  }
  const logDir = path.join(root, 'logs');
  const mapPath = path.join(root, 'map.json');
  fs.writeFileSync(mapPath, JSON.stringify({ ...REAL_MAP, enforce: true, checks: { 'R-01': { status } } }));
  const file = (skill, f) => path.join(skills, skill, f);
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapPath, HOME: home };
  delete env.CI;
  return { root, home, logDir, mapPath, env, file };
}
const run = (script, event, env) => spawnSync('node', [script], { input: JSON.stringify(event), encoding: 'utf8', env });
const readEvent = (file, extra = {}, response = undefined) => ({
  session_id: 's1',
  hook_event_name: 'PostToolUse',
  tool_name: 'Read',
  tool_input: { file_path: file, ...extra },
  ...(response ? { tool_response: response } : {}),
});
const comment = (body, extra = {}) => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command: `gh issue comment 608 -R champagne5722/rent-poc --body "${body}"` },
  ...extra,
});
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// 真實事件：#608 第二輪。留言引用 ask-matt/SKILL.md，當時只讀了片段。
const R608 = '第二輪的做法整理：照 ask-matt/SKILL.md，規格與拆票留在同一個對話';

test('#608 第二輪：留言引用 ask-matt/SKILL.md，只讀了片段，被擋下並寫出缺哪一項與怎麼補', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md'), { limit: 40 }), t.env);
  const r = run(CHECKPOINT, comment(R608), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /ask-matt\/SKILL\.md/);
  assert.match(r.stderr, /全文/);
  assert.match(r.stderr, /offset/);
  assert.match(r.stderr, /斜線/);
  assert.match(r.stderr, /整個指令沒有執行/);
  const rec = readJsonl(decisionLogPath(t.logDir, 's1')).find((d) => d.check === 'R-01');
  assert.equal(rec.action, 'block');
  assert.equal(rec.reason, 'matt-file-not-read-in-full');
});

test('完全沒讀：被擋下。用 sed 讀片段也不算', () => {
  const t = setup();
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 2);
  const bash = { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: `sed -n 1,30p ${t.file('ask-matt', 'SKILL.md')}` } };
  assert.equal(run(RECORDER, bash, t.env).status, 0);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 2);
});

test('照規則做：用 Read 從頭讀到尾之後，同一則留言放行', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md')), t.env);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 0);
  const rec = readJsonl(decisionLogPath(t.logDir, 's1')).find((d) => d.check === 'R-01');
  assert.equal(rec.action, 'allow');
  assert.equal(rec.reason, 'matt-file-read-in-full');
});

test('先讀片段、後讀全文：放行。offset 是 1 且沒有 limit 也算全文', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md'), { offset: 20 }), t.env);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 2);
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md'), { offset: 1 }), t.env);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 0);
});

test('工具回報只讀到一部分（行數少於總行數）：不算全文', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md'), {}, { type: 'text', file: { startLine: 1, numLines: 2000, totalLines: 2600 } }), t.env);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 2);
});

test('skill 資料夾裡的其他 .md 檔：要各自讀過全文，SKILL.md 的全文不能代替', () => {
  const t = setup();
  const body = '依據 ask-matt/PHASE-BOUNDARIES.md：只在階段的邊界決定下一步';
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md')), t.env);
  const blocked = run(CHECKPOINT, comment(body), t.env);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /ask-matt\/PHASE-BOUNDARIES\.md/);
  run(RECORDER, readEvent(t.file('ask-matt', 'PHASE-BOUNDARIES.md')), t.env);
  assert.equal(run(CHECKPOINT, comment(body), t.env).status, 0);
});

test('一則留言引用兩個檔：只缺一個時，訊息只列缺的那一個', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md')), t.env);
  const r = run(CHECKPOINT, comment('照 ask-matt/SKILL.md 與 tdd/tests.md'), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /缺：[^\n]*tdd\/tests\.md/);
  assert.doesNotMatch(r.stderr, /缺：[^\n]*ask-matt\/SKILL\.md/);
});

test('斜線指令啟動 skill 算全文：含外掛前綴，不必讀檔。只代表 SKILL.md', () => {
  const t = setup();
  run(PROMPT_HOOK, { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '/mattpocock-skills:ask-matt' }, t.env);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 0);
  assert.equal(run(CHECKPOINT, comment('照 ask-matt/PHASE-BOUNDARIES.md'), t.env).status, 2);
});

test('斜線指令：包裝寫法也認得。句中提到、子代理的提示不算', () => {
  for (const [text, extra, expected] of [
    ['<command-message>ask-matt</command-message>\n<command-name>/ask-matt</command-name>', {}, 0],
    ['請用 /ask-matt 看看', {}, 2],
    ['/ask-matt', { agent_id: 'a1' }, 2],
  ]) {
    const t = setup();
    run(PROMPT_HOOK, { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: text, ...extra }, t.env);
    assert.equal(run(CHECKPOINT, comment(R608), t.env).status, expected, text);
  }
});

test('程式交付全文算全文，載入紀錄的 full 是 true', () => {
  const t = setup();
  recordDelivery(t.logDir, { session_id: 's1' }, [{ skill: 'tdd', outcome: 'delivered', path: t.file('tdd', 'SKILL.md'), chars: 100 }]);
  assert.equal(run(CHECKPOINT, comment('照 tdd/SKILL.md 的紅綠循環'), t.env).status, 0);
  const rec = readJsonl(loadLogPath(t.logDir, 's1')).find((r) => r.type === 'load');
  assert.equal(rec.full, true);
});

test('子代理的讀取不算主控的', () => {
  const t = setup();
  run(RECORDER, { ...readEvent(t.file('tdd', 'SKILL.md')), agent_id: 'w1' }, t.env);
  assert.equal(run(CHECKPOINT, comment('照 tdd/SKILL.md'), t.env).status, 2);
  assert.equal(run(CHECKPOINT, comment('照 tdd/SKILL.md', { agent_id: 'w1' }), t.env).status, 0);
});

test('Skill 工具載入外掛的 skill 算全文', () => {
  const t = setup();
  run(RECORDER, { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'mattpocock-skills:tdd' } }, t.env);
  assert.equal(run(CHECKPOINT, comment('照 tdd/SKILL.md'), t.env).status, 0);
});

test('不是 Matt 的檔、專案自己的 skill 檔、沒有提到檔名的留言：放行，不留違規紀錄', () => {
  const t = setup();
  for (const body of ['照 docs/agents/implementing.md 做', '專案的 .claude/skills/wayfinder/SKILL.md 包裝檔', '照 ask-matt 的流程做，沒有寫檔名', '照 tdd/not-a-file.md']) {
    assert.equal(run(CHECKPOINT, comment(body), t.env).status, 0, body);
  }
  assert.equal(readJsonl(decisionLogPath(t.logDir, 's1')).filter((d) => d.check === 'R-01' && d.action !== 'allow').length, 0);
});

test('不是留言的指令（例如 gh issue view）不檢查', () => {
  const t = setup();
  const view = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue view 608 # ask-matt/SKILL.md' } };
  assert.equal(run(CHECKPOINT, view, t.env).status, 0);
  assert.equal(readJsonl(decisionLogPath(t.logDir, 's1')).filter((d) => d.check === 'R-01').length, 0);
});

test('留言內文用 --body-file 傳入：讀檔判斷', () => {
  const t = setup();
  const f = path.join(t.root, 'body.md');
  fs.writeFileSync(f, R608);
  const event = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `gh issue comment 608 --body-file ${f}` } };
  assert.equal(run(CHECKPOINT, event, t.env).status, 2);
});

test('狀態是「只記錄」：同樣的違規放行，留一筆 warn 的判斷紀錄', () => {
  const t = setup('log-only');
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 0);
  const rec = readJsonl(decisionLogPath(t.logDir, 's1')).find((d) => d.check === 'R-01');
  assert.equal(rec.action, 'warn');
  assert.equal(rec.status, 'log-only');
});

test('使用者寫了 [skip-flow]：放行這一次', () => {
  const t = setup();
  run(PROMPT_HOOK, { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '[skip-flow] 放行' }, t.env);
  assert.equal(run(CHECKPOINT, comment(R608), t.env).status, 0);
});

test('對照表登記 R-01，而且還沒改成 block（第二段由主控判斷試跑結果後才改）', () => {
  assert.equal(REAL_MAP.checks['R-01']?.status, 'log-only');
});

test('載入紀錄多記一項 full：Read 全文是 true，帶 limit 或 offset 是 false，斜線與 Skill 工具是 true，包裝 skill 是 false', () => {
  const map = loadMap();
  const home = '/h';
  const p = '/h/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/tdd/SKILL.md';
  assert.equal(extractLoad({ tool_name: 'Read', tool_input: { file_path: p } }, map, { home }).full, true);
  assert.equal(extractLoad({ tool_name: 'Read', tool_input: { file_path: p, limit: 10 } }, map, { home }).full, false);
  assert.equal(extractLoad({ tool_name: 'Read', tool_input: { file_path: p, offset: 5 } }, map, { home }).full, false);
  assert.equal(extractLoad({ tool_name: 'Skill', tool_input: { skill: 'mattpocock-skills:tdd' } }, map, { home }).full, true);
  assert.equal(extractLoad({ tool_name: 'Skill', tool_input: { skill: 'wayfinder' } }, map, { home }).full, false);
  assert.equal(extractSlashLoad('/mattpocock-skills:tdd', map).full, true);
});

test('試跑：讀片段後引用的留言算一筆會被擋下，讀全文後引用的不算', async () => {
  const { trialRun } = await import('./trial-run.mjs');
  const { default: r01 } = await import('./matt-files.mjs');
  const t = setup();
  const dir = path.join(t.root, 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const line = (sessionId, ...blocks) => JSON.stringify({ type: 'assistant', sessionId, timestamp: new Date().toISOString(), message: { content: blocks } });
  const read = (input) => ({ type: 'tool_use', name: 'Read', input: { file_path: t.file('ask-matt', 'SKILL.md'), ...input } });
  const post = { type: 'tool_use', name: 'Bash', input: { command: `gh issue comment 608 --body "${R608}"` } };
  fs.writeFileSync(path.join(dir, 'a.jsonl'), `${line('sa', read({ limit: 40 }), post)}\n`);
  fs.writeFileSync(path.join(dir, 'b.jsonl'), `${line('sb', read({}), post)}\n`);
  const before = process.env.SKILL_FLOW_HOME;
  process.env.SKILL_FLOW_HOME = t.home;
  try {
    const r = await trialRun(r01, { dir, map: REAL_MAP });
    assert.equal(r.blocked, 1);
    assert.deepEqual(r.byReason, { 'matt-file-not-read-in-full': 1 });
    assert.equal(r.blocks[0].session, 'sa');
  } finally {
    if (before === undefined) delete process.env.SKILL_FLOW_HOME;
    else process.env.SKILL_FLOW_HOME = before;
  }
});
