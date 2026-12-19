// #666 的測試：S1-08、S1-09、S1-10 圖的答案與設計圖冊。接縫是 runCheck 的入口。
// GitHub 的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAtlasChecks, parseAnswerLine, parseAtlasDirectory } from './atlas-checks.mjs';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { decisionLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { 'S1-08': { status: 'block' }, 'S1-09': { status: 'block' }, 'S1-10': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { 'S1-08': { status: 'log-only' }, 'S1-09': { status: 'log-only' }, 'S1-10': { status: 'log-only' } } };

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-666-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const bash = (command) => ({ session_id: 's666', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });

const ATLAS = (rows) =>
  ['# rent-poc 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, '', '來源檔欄寫的是不含副檔名的路徑。'].join('\n');
const ROW = (id, basis) => `| ${id} | 工作流程 | 標題 | 問題 | 定案 2026-12-06 | \`docs/design-atlas/diagrams/x\` | ${basis} |`;

const DECISION = (answerLine) => ({ body: ['【定案】照建議。', answerLine, '', '依據：#600'].filter((l) => l !== null).join('\n') });
const ANSWER_ATLAS = '圖的答案：畫，放圖冊。使用者原話：「畫，放進去」';
const ANSWER_NO_ATLAS = '圖的答案：畫，不放圖冊。使用者原話：「畫，但不要放」';
const ANSWER_NONE = '圖的答案：不畫。使用者原話：「不用畫」';

const make = ({ comments = {}, atlas = ATLAS([]), atlasChanged = true, unavailable = false } = {}) => {
  const fetched = [];
  const checks = createAtlasChecks({
    fetchComments: (n) => {
      fetched.push(n);
      if (unavailable) throw new GithubUnavailable();
      if (!(n in comments)) throw new GithubUnavailable('沒有假資料');
      return comments[n];
    },
    readAtlas: ({ mode }) => (mode === 'commit' && !atlasChanged ? null : atlas),
  });
  return { ...checks, fetched };
};

// ---------- 解析 ----------
test('解析答案行：三種答案、原話必須有', () => {
  assert.deepEqual(parseAnswerLine('圖的答案：不畫。使用者原話：「不用」'), { answer: 'none', source: 'user', quote: '不用' });
  assert.equal(parseAnswerLine('- 圖的答案：畫，不放圖冊。使用者原話：「畫，但不要放」').answer, 'draw-no-atlas');
  assert.equal(parseAnswerLine('**圖的答案**：畫，放圖冊。使用者原話：「對，放」').answer, 'draw-atlas');
  assert.equal(parseAnswerLine('圖的答案：畫,放圖冊。原話：「好」').answer, 'draw-atlas');
  assert.equal(parseAnswerLine('圖的答案：畫，放圖冊。'), null, '沒有原話');
  assert.equal(parseAnswerLine('圖的答案：畫，放圖冊。使用者原話：「」'), null, '原話是空的');
  assert.equal(parseAnswerLine('圖的答案：看情況。使用者原話：「嗯」'), null, '答案不在三種之內');
});

test('解析目錄：取出每一列的編號與依據的票號', () => {
  const rows = parseAtlasDirectory(ATLAS([ROW('D-07', '#604、#633'), ROW('D-13', '#622')]));
  assert.deepEqual(rows, [
    { id: 'D-07', source: 'docs/design-atlas/diagrams/x', basis: [604, 633] },
    { id: 'D-13', source: 'docs/design-atlas/diagrams/x', basis: [622] },
  ]);
});

// ---------- S1-08 ----------
test('S1-08：假操作，定案留言沒有圖的答案那一行，關票被擋下，訊息寫出缺什麼與怎麼補', async () => {
  const { dir, env } = setup();
  const { s108 } = make({ comments: { 700: [DECISION(null)] } });
  const r = await runCheck(s108, bash('gh issue close 700'), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-answer-line');
  assert.match(r.message, /圖的答案/);
  assert.match(r.message, /原話/);
  assert.match(r.message, /畫，放圖冊/);
  const rec = readJsonl(decisionLogPath(dir, 's666'));
  assert.equal(rec[0].check, 'S1-08');
  assert.ok(!JSON.stringify(rec).includes('照建議'), '紀錄不含留言內容');
});

test('S1-08：答案行沒有使用者原話也擋下', async () => {
  const { env } = setup();
  const { s108 } = make({ comments: { 700: [DECISION('圖的答案：畫，放圖冊。')] } });
  assert.equal((await runCheck(s108, bash('gh issue close 700'), mapBlock, { env })).action, 'block');
});

test('S1-08：照規則做，定案留言有答案與原話，放行', async () => {
  const { env } = setup();
  for (const line of [ANSWER_ATLAS, ANSWER_NO_ATLAS, ANSWER_NONE]) {
    const { s108 } = make({ comments: { 700: [DECISION(line)] } });
    const r = await runCheck(s108, bash('gh issue close 700 --comment "done"'), mapBlock, { env });
    assert.equal(r.action, 'allow', line);
  }
});

test('S1-08：沒有定案留言的票（例如實作票）放行', async () => {
  const { env } = setup();
  const { s108 } = make({ comments: { 701: [{ body: '進度留言' }] } });
  const r = await runCheck(s108, bash('gh issue close 701'), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'no-decision-comment');
});

test('S1-08：狀態是只記錄時，同樣的違規放行並留 warn', async () => {
  const { dir, env } = setup();
  const { s108 } = make({ comments: { 700: [DECISION(null)] } });
  const r = await runCheck(s108, bash('gh issue close 700'), mapLog, { env });
  assert.equal(r.action, 'warn');
  assert.equal(readJsonl(decisionLogPath(dir, 's666'))[0].action, 'warn');
});

test('S1-08：查不到 GitHub 時放行並留紀錄', async () => {
  const { dir, env } = setup();
  const { s108 } = make({ unavailable: true });
  const r = await runCheck(s108, bash('gh issue close 700'), mapBlock, { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(readJsonl(decisionLogPath(dir, 's666'))[0].reason, 'github-unavailable');
});

test('S1-08：不是關票的指令放行，不查 GitHub', async () => {
  const { env } = setup();
  const m = make({});
  assert.equal((await runCheck(m.s108, bash('ls -la'), mapBlock, { env })).action, 'allow');
  assert.deepEqual(m.fetched, []);
});

// ---------- S1-09 ----------
test('S1-09：取自關 #605 時，答「畫，放圖冊」的定案圖不在圖冊的目錄，關票被擋下', async () => {
  const { env } = setup();
  const { s109 } = make({ comments: { 605: [DECISION(ANSWER_ATLAS)] }, atlas: ATLAS([ROW('D-07', '#604')]) });
  const r = await runCheck(s109, bash('gh issue close 605'), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'not-in-atlas');
  assert.match(r.message, /#605/);
  assert.match(r.message, /docs\/design-atlas\/README\.md/);
  assert.match(r.message, /依據/);
});

test('S1-09：照規則做，目錄有一列的依據含這張票，放行', async () => {
  const { env } = setup();
  const { s109 } = make({ comments: { 605: [DECISION(ANSWER_ATLAS)] }, atlas: ATLAS([ROW('D-10', '#605')]) });
  assert.equal((await runCheck(s109, bash('gh issue close 605'), mapBlock, { env })).action, 'allow');
});

test('S1-09：票號 #60 不會對到依據 #605', async () => {
  const { env } = setup();
  const { s109 } = make({ comments: { 60: [DECISION(ANSWER_ATLAS)] }, atlas: ATLAS([ROW('D-10', '#605')]) });
  assert.equal((await runCheck(s109, bash('gh issue close 60'), mapBlock, { env })).action, 'block');
});

test('S1-09：不擋「不畫」與「畫，不放圖冊」', async () => {
  const { env } = setup();
  for (const line of [ANSWER_NO_ATLAS, ANSWER_NONE]) {
    const { s109 } = make({ comments: { 605: [DECISION(line)] }, atlas: ATLAS([]) });
    assert.equal((await runCheck(s109, bash('gh issue close 605'), mapBlock, { env })).action, 'allow', line);
  }
});

test('S1-09：目錄讀不到時放行並留紀錄', async () => {
  const { env } = setup();
  const checks = createAtlasChecks({
    fetchComments: () => [DECISION(ANSWER_ATLAS)],
    readAtlas: () => {
      throw new Error('讀不到');
    },
  });
  const r = await runCheck(checks.s109, bash('gh issue close 605'), mapBlock, { env });
  assert.equal(r.action, 'note');
});

// ---------- S1-10 ----------
test('S1-10：取自 #622，定案圖被主控自己放進圖冊，沒有「畫，放圖冊」的答案，提交被擋下', async () => {
  const { env } = setup();
  const { s110 } = make({ comments: { 622: [DECISION(null)] }, atlas: ATLAS([ROW('D-13', '#622')]) });
  const r = await runCheck(s110, bash('git commit -m "新增 D-13"'), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-atlas-answer');
  assert.match(r.message, /D-13/);
  assert.match(r.message, /#622/);
  assert.match(r.message, /畫，放圖冊/);
});

test('S1-10：答案是「畫，不放圖冊」的票也不能放進圖冊', async () => {
  const { env } = setup();
  const { s110 } = make({ comments: { 622: [DECISION(ANSWER_NO_ATLAS)] }, atlas: ATLAS([ROW('D-13', '#622')]) });
  assert.equal((await runCheck(s110, bash('git commit -m x'), mapBlock, { env })).action, 'block');
});

test('S1-10：照規則做，依據的票有「畫，放圖冊」的答案，放行', async () => {
  const { env } = setup();
  const { s110 } = make({ comments: { 700: [DECISION(ANSWER_ATLAS)] }, atlas: ATLAS([ROW('D-14', '#700')]) });
  assert.equal((await runCheck(s110, bash('git commit -m x'), mapBlock, { env })).action, 'allow');
});

test('S1-10：依據是空的列擋下', async () => {
  const { env } = setup();
  const { s110 } = make({ atlas: ATLAS([ROW('D-14', '')]) });
  const r = await runCheck(s110, bash('git commit -m x'), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'row-without-basis');
});

test('S1-10：現有九張圖的編號寫在對照表，程式不向票查它們', async () => {
  const legacy = REAL_MAP.atlasLegacy;
  assert.deepEqual(legacy.ids, ['D-01', 'D-02', 'D-03', 'D-07', 'D-08', 'D-09', 'D-10', 'D-11', 'D-12']);
  assert.match(legacy.basis, /#624/);
  const { env } = setup();
  const m = make({ atlas: ATLAS(legacy.ids.map((id) => ROW(id, '#585'))) });
  const r = await runCheck(m.s110, bash('git commit -m x'), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.deepEqual(m.fetched, []);
});

test('S1-10：這次提交沒有改圖冊目錄時放行，不查 GitHub', async () => {
  const { env } = setup();
  const m = make({ atlasChanged: false, atlas: ATLAS([ROW('D-13', '#622')]) });
  const r = await runCheck(m.s110, bash('git commit -m x'), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.deepEqual(m.fetched, []);
});

test('S1-10：查不到 GitHub 時放行並留紀錄；只記錄狀態時違規也放行', async () => {
  const { env } = setup();
  const a = make({ unavailable: true, atlas: ATLAS([ROW('D-13', '#622')]) });
  assert.equal((await runCheck(a.s110, bash('git commit -m x'), mapBlock, { env })).reason, 'github-unavailable');
  const b = make({ comments: { 622: [DECISION(null)] }, atlas: ATLAS([ROW('D-13', '#622')]) });
  assert.equal((await runCheck(b.s110, bash('git commit -m x'), mapLog, { env })).action, 'warn');
});

test('S1-10：不是 git commit 的指令放行', async () => {
  const { env } = setup();
  const m = make({ atlas: ATLAS([ROW('D-13', '#622')]) });
  assert.equal((await runCheck(m.s110, bash('git status'), mapBlock, { env })).action, 'allow');
});

// ---------- 同一個指令先留言再關票（主控試跑時發現：留言還沒上票） ----------
const OLD_DECISION = { body: '【定案】舊的定案，沒有答案行。' };
const LINE = '圖的答案：畫，放圖冊。使用者原話：「畫，放進去」';
const FORMS = {
  '--body': `gh issue comment 700 --body "【定案】照建議。\n${LINE}" && gh issue close 700`,
  heredoc: `gh issue comment 700 --body-file - <<'EOF'\n【定案】照建議。\n${LINE}\nEOF\ngh issue close 700`,
  'command substitution': `gh issue comment 700 --body "$(cat <<'EOF'\n【定案】照建議。\n${LINE}\nEOF\n)"\ngh issue close 700`,
  '--body-file': `cat > /tmp/body.md <<'EOF'\n【定案】照建議。\n${LINE}\nEOF\ngh issue comment 700 --body-file /tmp/body.md && gh issue close 700`,
  'close --comment': `gh issue close 700 --comment "【定案】照建議。\n${LINE}"`,
};

for (const [name, command] of Object.entries(FORMS)) {
  test(`S1-08：同一個指令先送含答案行的定案留言再關票（${name}），票上舊的定案沒有答案行，放行`, async () => {
    const { env } = setup();
    const { s108 } = make({ comments: { 700: [OLD_DECISION] } });
    assert.equal((await runCheck(s108, bash(command), mapBlock, { env })).action, 'allow');
  });

  test(`S1-09：同一個指令送出答「畫，放圖冊」的定案留言再關票（${name}），圖冊目錄沒有這張票，擋下`, async () => {
    const { env } = setup();
    const { s109 } = make({ comments: { 700: [] }, atlas: ATLAS([ROW('D-07', '#604')]) });
    const r = await runCheck(s109, bash(command), mapBlock, { env });
    assert.equal(r.action, 'block');
    assert.equal(r.reason, 'not-in-atlas');
  });
}

test('S1-08：同一個指令的定案留言沒有答案行，照樣擋下', async () => {
  const { env } = setup();
  const { s108 } = make({ comments: { 700: [] } });
  const r = await runCheck(s108, bash('gh issue comment 700 --body "【定案】照建議。" && gh issue close 700'), mapBlock, { env });
  assert.equal(r.action, 'block');
});

test('S1-08：留言送到別張票，或排在關票之後，不算', async () => {
  const { env } = setup();
  const { s108 } = make({ comments: { 700: [OLD_DECISION], 701: [] } });
  assert.equal((await runCheck(s108, bash(`gh issue comment 701 --body "【定案】x\n${LINE}" && gh issue close 700`), mapBlock, { env })).action, 'block');
  assert.equal((await runCheck(s108, bash(`gh issue close 700 && gh issue comment 700 --body "【定案】x\n${LINE}"`), mapBlock, { env })).action, 'block');
});

test('S1-08：不是定案的留言碰巧提到【定案】，不算定案', async () => {
  const { env } = setup();
  const { s108 } = make({ comments: { 700: [OLD_DECISION] } });
  assert.equal((await runCheck(s108, bash(`gh issue comment 700 --body "進度：不是【定案】\n${LINE}" && gh issue close 700`), mapBlock, { env })).action, 'block');
});

// ---------- 閘門的入口：假的 gh 放在 PATH 前面，不連線 ----------
const GATE = path.join(here, 'atlas-gate.mjs');
const runGate = (command, { ghBody, map }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-666-gate-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const script = ghBody === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ comments: [{ body: ghBody }] })}\nJSON\n`;
  fs.writeFileSync(path.join(bin, 'gh'), script, { mode: 0o755 });
  const mapFile = path.join(dir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(map));
  const logs = path.join(dir, 'logs');
  const r = spawnGate(GATE, { session_id: 'sg', tool_name: 'Bash', tool_input: { command }, cwd: dir }, { PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logs, SKILL_FLOW_MAP: mapFile });
  return { ...r, logs };
};
const spawnGate = (script, event, env) => spawnSync(process.execPath, [script], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, ...env } });

test('閘門：關票時定案留言沒有圖的答案，狀態是擋下，結束碼 2 並寫出訊息', () => {
  const r = runGate('gh issue close 700', { ghBody: '【定案】照建議。', map: mapBlock });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /S1-08/);
  assert.equal(readJsonl(decisionLogPath(r.logs, 'sg'))[0].action, 'block');
});

test('閘門：同樣的操作狀態是只記錄時放行，留一筆 warn', () => {
  const r = runGate('gh issue close 700', { ghBody: '【定案】照建議。', map: mapLog });
  assert.equal(r.status, 0);
  assert.equal(readJsonl(decisionLogPath(r.logs, 'sg'))[0].action, 'warn');
});

test('閘門：照規則做的關票放行；不相干的指令放行且不留紀錄；gh 查不到時放行', () => {
  assert.equal(runGate('gh issue close 700', { ghBody: `【定案】照建議。\n${ANSWER_NONE}`, map: mapBlock }).status, 0);
  const other = runGate('npm test', { ghBody: null, map: mapBlock });
  assert.equal(other.status, 0);
  assert.equal(fs.existsSync(decisionLogPath(other.logs, 'sg')), false);
  const down = runGate('gh issue close 700', { ghBody: null, map: mapBlock });
  assert.equal(down.status, 0);
  assert.equal(readJsonl(decisionLogPath(down.logs, 'sg'))[0].reason, 'github-unavailable');
});

// ---------- 對照表 ----------
test('對照表登記三道檢查，狀態是擋下', () => {
  for (const id of ['S1-08', 'S1-09', 'S1-10']) assert.equal(REAL_MAP.checks[id]?.status, 'block', id);
});
