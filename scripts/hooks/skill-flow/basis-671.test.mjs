// #671 的測試：R-02 提案、定案與含提問的留言必須有「依據」段。
// 接縫：checkpoint-gate.mjs（PreToolUse，留言）、load-recorder.mjs（PostToolUse，Read）、trial-run.mjs。
// 紀錄與假的外掛資料夾一律放在暫存目錄。R-02 不查 GitHub，所以沒有假的查詢結果。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decisionLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKPOINT = path.join(here, 'checkpoint-gate.mjs');
const RECORDER = path.join(here, 'load-recorder.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

function setup(status = 'block') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-671-'));
  const home = path.join(root, 'home');
  const skills = path.join(home, '.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering');
  for (const [dir, files] of Object.entries({ 'ask-matt': ['SKILL.md', 'PHASE-BOUNDARIES.md'], tdd: ['SKILL.md', 'tests.md'] })) {
    fs.mkdirSync(path.join(skills, dir), { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(skills, dir, f), `# ${dir}/${f}\n`);
  }
  const logDir = path.join(root, 'logs');
  const mapPath = path.join(root, 'map.json');
  // R-01 設成 log-only，這個檔的案例只看 R-02 的結果
  fs.writeFileSync(mapPath, JSON.stringify({ ...REAL_MAP, enforce: true, checks: { 'R-01': { status: 'log-only' }, 'R-02': { status } } }));
  const file = (skill, f) => path.join(skills, skill, f);
  const env = { ...process.env, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: home, SKILL_FLOW_MAP: mapPath, HOME: home };
  delete env.CI;
  return { root, home, logDir, env, file };
}
const run = (script, event, env) => spawnSync('node', [script], { input: JSON.stringify(event), encoding: 'utf8', env });
const readEvent = (file, extra = {}) => ({ session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: file, ...extra } });
const bash = (command, extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra });
// 內文用 heredoc 傳入，與主控實際送出留言的寫法一致
const comment = (body, extra = {}) => bash(`gh issue comment 608 -R champagne5722/rent-poc --body-file - <<'EOF'\n${body}\nEOF`, extra);
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const r02 = (t) => readJsonl(decisionLogPath(t.logDir, 's1')).filter((d) => d.check === 'R-02');

// 真實事件：#608【回顧】第 2 項。第一輪提案沒有查 Matt 就提了四題，留言沒有「依據」段。
const R608_FIRST_ROUND = '提案：對話長度的管理\n\n**Q1** 要不要用壓縮？\n**Q2** 上限設多少？\n**Q3** 誰來提醒？\n**Q4** 要不要自動開新對話？\n\n## 做法\n照目前的流程做。';
const WITH_BASIS = (basis) => `提案：對話長度的管理\n\n## 依據\n${basis}\n\n## 做法\n照目前的流程做。`;

test('#608 回顧第 2 項：以「提案」開頭、含 Q1 到 Q4、沒有「依據」段的留言被擋下，訊息寫出缺什麼與怎麼補', () => {
  const t = setup();
  const r = run(CHECKPOINT, comment(R608_FIRST_ROUND), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /R-02/);
  assert.match(r.stderr, /依據/);
  assert.match(r.stderr, /Matt 沒有規定/);
  assert.match(r.stderr, /整個指令沒有執行/);
  assert.equal(r02(t)[0].action, 'block');
  assert.equal(r02(t)[0].reason, 'no-basis-section');
});

test('定案留言沒有「依據」段：被擋下', () => {
  const t = setup();
  assert.equal(run(CHECKPOINT, comment('【定案】用 handoff 文件\n\n## 文件\n不需要改，因為沒有新詞。'), t.env).status, 2);
});

test('含提問、沒有提案或定案標記的留言，沒有「依據」段：被擋下。提問段落的 Q 與數字是定義', () => {
  const t = setup();
  assert.equal(run(CHECKPOINT, comment('進度更新\n\n**Q1** 要不要加欄位？'), t.env).status, 2);
  assert.equal(run(CHECKPOINT, comment('進度更新\n\n### Q2：要不要加欄位？'), t.env).status, 2);
  assert.equal(run(CHECKPOINT, comment('進度更新\n\n## Q3. 要不要加欄位？'), t.env).status, 2);
});

test('不屬於三種的留言放行：進度更新、句中提到 Q 的文字、不是 Q 加數字', () => {
  const t = setup();
  for (const body of ['已完成 #670 的合併', '我們的 Q4 目標已達成。\n\n另有 FAQ 一節。', '提案已被接受，見 #600。', 'Qa 不是提問']) {
    assert.equal(run(CHECKPOINT, comment(body), t.env).status, 0, body);
  }
  assert.ok(r02(t).every((d) => d.action === 'allow' && d.reason === 'not-covered'));
});

test('試跑誤擋 #604（e4dbd35b）與 #622（103f9993）：記錄使用者回答的清單項目「- Q3 照建議」不是提問，放行', () => {
  const t = setup();
  for (const body of ['使用者的回答：\n\n- Q3 照建議\n- Q4：12 項照上一則留言表上的建議', '回答\n\n* Q1 照建議', '回答\n\n1. Q2 照建議', '回答\n\n  - **Q5** 照建議']) {
    assert.equal(run(CHECKPOINT, comment(body), t.env).status, 0, body);
  }
  assert.ok(r02(t).every((d) => d.action === 'allow' && d.reason === 'not-covered'));
});

test('提問只認粗體 **Q1** 與標題 ### Q2', () => {
  const t = setup();
  for (const body of ['**Q1** 要不要？', '### Q2 要不要？', '## **Q3** 要不要？']) {
    assert.equal(run(CHECKPOINT, comment(body), t.env).status, 2, body);
  }
});

test('照規則做：提案有「依據」段，引用 Matt 的檔且讀過全文，放行', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md')), t.env);
  const r = run(CHECKPOINT, comment(WITH_BASIS('照 ask-matt/SKILL.md 的判斷樹。主控自己加的部分：交接文件的格式。')), t.env);
  assert.equal(r.status, 0);
  assert.equal(r02(t)[0].action, 'allow');
  assert.equal(r02(t)[0].reason, 'basis-ok');
});

test('「依據」段引用 Matt 的檔而沒讀過全文：套用 R-01，被擋下並列出缺的檔', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md'), { limit: 40 }), t.env);
  const r = run(CHECKPOINT, comment(WITH_BASIS('照 ask-matt/SKILL.md 與 tdd/tests.md')), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /缺：[^\n]*ask-matt\/SKILL\.md/);
  assert.match(r.stderr, /缺：[^\n]*tdd\/tests\.md/);
  assert.equal(r02(t)[0].reason, 'basis-matt-file-not-read-in-full');
});

test('Matt 的檔寫在「依據」段之外：R-02 不管（R-01 另管），只要有依據段就放行', () => {
  const t = setup();
  const r = run(CHECKPOINT, comment('提案：A\n\n## 依據\n專案的 docs/agents/implementing.md\n\n## 其他\n參考 ask-matt/SKILL.md'), t.env);
  assert.equal(r.status, 0);
});

test('「依據」段寫「Matt 沒有規定」而沒有列檔名：被擋下', () => {
  const t = setup();
  const r = run(CHECKPOINT, comment(WITH_BASIS('Matt 沒有規定這件事，主控自己加的。')), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /檔名/);
  assert.equal(r02(t)[0].reason, 'no-searched-files');
});

test('「依據」段寫「Matt 沒有規定」並列出查過的檔，檔都讀過全文：放行', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md')), t.env);
  run(RECORDER, readEvent(t.file('ask-matt', 'PHASE-BOUNDARIES.md')), t.env);
  const r = run(CHECKPOINT, comment(WITH_BASIS('Matt 沒有規定留言的長度。查過：ask-matt/SKILL.md、ask-matt/PHASE-BOUNDARIES.md。')), t.env);
  assert.equal(r.status, 0);
  assert.equal(r02(t)[0].reason, 'basis-ok');
});

test('「依據」段寫「Matt 沒有規定」並列出查過的檔，其中一個沒讀全文：被擋下，只列缺的那個', () => {
  const t = setup();
  run(RECORDER, readEvent(t.file('ask-matt', 'SKILL.md')), t.env);
  const r = run(CHECKPOINT, comment(WITH_BASIS('Matt 沒有規定留言的長度。查過：ask-matt/SKILL.md、tdd/tests.md。')), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /缺：[^\n]*tdd\/tests\.md/);
  assert.doesNotMatch(r.stderr, /缺：[^\n]*ask-matt\/SKILL\.md/);
});

test('「依據」段的寫法：標題、粗體標籤、「依據：」同行、「依據」段是空的', () => {
  const t = setup();
  for (const [body, expected] of [
    ['提案：X\n\n**依據**\n照 #600 的定案。', 0],
    ['提案：X\n\n依據：照 #600 的定案。\n\n## 文件\n不改', 0],
    ['提案：X\n\n### 依據\n\n## 文件\n不改', 2],
    ['提案：X\n\n## 依據\n', 2],
    ['提案：X\n\n## 依據說明\n照 #600', 2],
  ]) {
    assert.equal(run(CHECKPOINT, comment(body), t.env).status, expected, body);
  }
});

test('留言內文用 --body-file 指向同一個指令先寫好的檔：讀檔判斷', () => {
  const t = setup();
  const f = path.join(t.root, 'body.md');
  const cmd = (body) => `cat > ${f} <<'EOF'\n${body}\nEOF\ngh issue comment 608 --body-file ${f}`;
  assert.equal(run(CHECKPOINT, bash(cmd(R608_FIRST_ROUND)), t.env).status, 2);
  assert.equal(run(CHECKPOINT, bash(cmd(WITH_BASIS('照 #600'))), t.env).status, 0);
});

test('內文讀不到時（變數當內文），由檢查點閘門擋下，R-02 不留紀錄（#1270）', () => {
  const t = setup();
  const r = run(CHECKPOINT, bash('gh issue comment 608 --body "$BODY"'), t.env);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /讀不到這則留言的內文/);
  assert.equal(r02(t).length, 0);
});

test('不是留言的指令不檢查，也不留 R-02 紀錄', () => {
  const t = setup();
  assert.equal(run(CHECKPOINT, bash('gh issue view 608 # 提案 Q1'), t.env).status, 0);
  assert.equal(r02(t).length, 0);
});

test('狀態是「只記錄」：同樣的違規放行，留一筆 warn 的判斷紀錄', () => {
  const t = setup('log-only');
  assert.equal(run(CHECKPOINT, comment(R608_FIRST_ROUND), t.env).status, 0);
  assert.equal(r02(t)[0].action, 'warn');
  assert.equal(r02(t)[0].status, 'log-only');
});

test('使用者寫了 [skip-flow]：放行這一次', () => {
  const t = setup();
  run(path.join(here, 'skip-flow.mjs'), { session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '[skip-flow] 放行' }, t.env);
  assert.equal(run(CHECKPOINT, comment(R608_FIRST_ROUND), t.env).status, 0);
});

test('對照表登記 R-02，狀態是 block（試跑 10 筆都該擋，2 筆清單項目的誤擋已修）', () => {
  assert.equal(REAL_MAP.checks['R-02']?.status, 'block');
});

test('試跑：沒有「依據」段的提案算一筆會被擋下，有依據段的不算', async () => {
  const { trialRun } = await import('./trial-run.mjs');
  const { default: r02check } = await import('./basis-checks.mjs');
  const t = setup();
  const dir = path.join(t.root, 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const line = (sessionId, command) => JSON.stringify({ type: 'assistant', sessionId, timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
  fs.writeFileSync(path.join(dir, 'a.jsonl'), `${line('sa', comment(R608_FIRST_ROUND).tool_input.command)}\n`);
  fs.writeFileSync(path.join(dir, 'b.jsonl'), `${line('sb', comment(WITH_BASIS('照 #600')).tool_input.command)}\n`);
  const before = process.env.SKILL_FLOW_HOME;
  process.env.SKILL_FLOW_HOME = t.home;
  try {
    const r = await trialRun(r02check, { dir, map: REAL_MAP });
    assert.equal(r.blocked, 1);
    assert.deepEqual(r.byReason, { 'no-basis-section': 1 });
    assert.equal(r.blocks[0].session, 'sa');
  } finally {
    if (before === undefined) delete process.env.SKILL_FLOW_HOME;
    else process.env.SKILL_FLOW_HOME = before;
  }
});

test('試跑誤擋（#674）：行首是 Q 加數字、但不加粗也不是標題的狀態回報與確認句是引用，不算提問', () => {
  const t = setup();
  for (const body of ['Q1 的選項圖已送上。我打開 PNG 逐格對過。', 'Q3、Q4 與「專案進度用現有兩個成品」已記到票上。', 'Q5 的兩張圖畫好了，我檢查後發現…', 'Q1 照建議選「選項二」嗎？', 'Q1 選兩份、Q2 選 C，都照建議嗎？']) {
    assert.equal(run(CHECKPOINT, comment(`進度更新\n\n${body}`), t.env).status, 0, body);
  }
});
