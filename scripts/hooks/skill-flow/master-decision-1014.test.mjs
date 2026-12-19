// #1014 的測試：圖的答案接受主控定案（規格 #1012）。
// 接縫：S1-08 的 runCheck 入口（放行或擋下與訊息）、isAnswerOnlyComment（S2-02 略過補記）、R-04 的結束回合入口。
// GitHub 的查詢一律注入假的結果，不連線。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAtlasChecks, findAnswer, isAnswerOnlyComment, parseAnswerLine } from './atlas-checks.mjs';
import { runCheck } from './check-lib.mjs';
import { createDiagramDraftCheck } from './diagram-draft-checks.mjs';
import { appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-08': { status: 'block' }, 'R-04': { status: 'block' } } };
const env = { ...process.env, SKILL_FLOW_LOG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1014-')) };
const bash = (command) => ({ session_id: 's1014', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });

const DECISION = (answerLine) => ({ body: ['【定案】照建議。', answerLine, '', '依據：#600'].filter((l) => l !== null).join('\n') });
const MASTER = (answer, reason = '單一畫面的操作，文字已說清楚', impact = '影響商業走向：否') => `圖的答案：${answer}。主控定案：「${reason}」。${impact}`;
const closeWith = async (line) => {
  const { s108 } = createAtlasChecks({ fetchComments: () => [DECISION(line)], readAtlas: () => '' });
  return runCheck(s108, bash('gh issue close 700'), mapBlock, { env });
};

// ---------- 解析：回傳答案、來源、內容 ----------
test('解析：使用者回答的寫法回傳來源 user；主控定案回傳來源 master 與理由', () => {
  assert.deepEqual(parseAnswerLine('圖的答案：不畫。使用者原話：「不用」'), { answer: 'none', source: 'user', quote: '不用' });
  assert.deepEqual(parseAnswerLine(MASTER('不畫')), { answer: 'none', source: 'master', quote: '單一畫面的操作，文字已說清楚' });
  assert.equal(parseAnswerLine(MASTER('畫，不放圖冊')).answer, 'draw-no-atlas');
  assert.equal(parseAnswerLine(`- **圖的答案**：不畫。主控定案：「理由」。影響商業走向：否。`).source, 'master');
});

// ---------- S1-08 放行 ----------
test('S1-08：主控定案加「影響商業走向：否」，放行', async () => {
  for (const answer of ['不畫', '畫，不放圖冊']) assert.equal((await closeWith(MASTER(answer))).action, 'allow', answer);
});

test('S1-08：既有的使用者原話寫法照舊放行（三種答案）', async () => {
  for (const line of ['圖的答案：畫，放圖冊。使用者原話：「畫，放進去」', '圖的答案：畫，不放圖冊。使用者原話：「畫，但不要放」', '圖的答案：不畫。使用者原話：「不用畫」']) {
    assert.equal((await closeWith(line)).action, 'allow', line);
  }
});

test('S1-08：影響商業走向是「是」時，附使用者原話，放行', async () => {
  assert.equal((await closeWith('圖的答案：畫，放圖冊。使用者原話：「放」。影響商業走向：是')).action, 'allow');
});

// ---------- S1-08 擋下 ----------
test('S1-08：主控定案缺理由，擋下', async () => {
  for (const line of ['圖的答案：不畫。主控定案：「」。影響商業走向：否', '圖的答案：不畫。主控定案。影響商業走向：否']) {
    const r = await closeWith(line);
    assert.equal(r.action, 'block', line);
    assert.equal(r.reason, 'no-answer-line');
  }
});

test('S1-08：寫「影響商業走向：是」卻只有主控定案，擋下，訊息寫要使用者原話', async () => {
  const r = await closeWith(MASTER('不畫', '理由', '影響商業走向：是'));
  assert.equal(r.action, 'block');
  assert.match(r.message, /影響商業走向：是/);
  assert.match(r.message, /使用者原話/);
});

test('S1-08：主控定案沒寫影響商業走向，擋下', async () => {
  const r = await closeWith('圖的答案：不畫。主控定案：「理由」');
  assert.equal(r.action, 'block');
  assert.match(r.message, /影響商業走向/);
});

test('S1-08：影響商業走向欄位寫「是否」之外的字，擋下', async () => {
  assert.equal((await closeWith(MASTER('不畫', '理由', '影響商業走向：不一定'))).action, 'block');
});

test('S1-08：主控定案「畫，放圖冊」，擋下，訊息寫明要使用者原話', async () => {
  const r = await closeWith(MASTER('畫，放圖冊'));
  assert.equal(r.action, 'block');
  assert.match(r.message, /畫，放圖冊/);
  assert.match(r.message, /使用者原話/);
});

test('S1-08：擋下的訊息列出兩種寫法與判準的位置', async () => {
  const r = await closeWith(null);
  assert.equal(r.action, 'block');
  assert.match(r.message, /圖的答案：<答案>。使用者原話：「/);
  assert.match(r.message, /圖的答案：<答案>。主控定案：「<理由>」。影響商業走向：否/);
  assert.match(r.message, /docs\/agents\/workflow\.md/);
  assert.match(r.message, /畫圖的流程/);
});

// ---------- S2-02：只補記 ----------
const ANSWER_ONLY = (line) => ({ body: ['【定案】補記圖的答案', '', line, '', '- 這則留言只補記，不改任何決定。', '', '## 依據', '', '- #600'].join('\n') });

test('S2-02：只補記留言用主控定案寫法，仍算只補記（略過）', () => {
  assert.equal(isAnswerOnlyComment(ANSWER_ONLY(MASTER('不畫'))), true);
  assert.equal(isAnswerOnlyComment(ANSWER_ONLY(MASTER('不畫', '理由', '影響商業走向：是'))), false, '寫「是」的主控定案不合格，當成決定變更');
});

// ---------- R-04 ----------
test('R-04：主控定案「畫，不放圖冊」，沒有圖檔路徑，結束回合擋下；有存在的路徑，放行', async () => {
  const run = (comments) =>
    runStopChecks(
      { session_id: 's1014r', hook_event_name: 'Stop', cwd: '/repo' },
      mapBlock,
      [createDiagramDraftCheck({ fetchComments: () => comments, fileExists: (p) => p === 'docs/diagrams/decided/700/flow.svg' })],
      { env },
    );
  const sid = 's1014r';
  appendRecord(loadLogPath(env.SKILL_FLOW_LOG_DIR, sid), { ...baseRecord('activity', { session_id: sid, hook_event_name: 'Stop', cwd: '/repo' }), kind: 'decision-comment', issue: 700 });
  const bad = await run([DECISION(MASTER('畫，不放圖冊'))]);
  assert.equal(bad.block, true);
  const ok = await run([DECISION(`${MASTER('畫，不放圖冊')}\n圖：\`docs/diagrams/decided/700/flow.svg\``)]);
  assert.equal(ok.block, false);
  assert.equal(findAnswer(DECISION(MASTER('畫，不放圖冊')).body).answer, 'draw-no-atlas');
});

// ---------- 審查修正（#1021） ----------
test('A：沒有「主控定案：」的舊寫法照舊當使用者原話', async () => {
  const line = '圖的答案：不畫。使用者說：「照主控定案」';
  assert.equal(parseAnswerLine(line).source, 'user');
  assert.equal((await closeWith(line)).action, 'allow');
  assert.equal(parseAnswerLine('圖的答案：不畫。（主控定案）「好」').source, 'user');
});

test('B：理由引號內的「原話：」不算使用者原話，主控定案照走', async () => {
  const line = '圖的答案：不畫。主控定案：「使用者原話：沒提到圖，照判斷」。影響商業走向：否';
  assert.equal(parseAnswerLine(line).source, 'master');
  assert.equal((await closeWith(line)).action, 'allow');
});

test('B：理由引號內的「原話：」不能讓「畫，放圖冊」過關；影響商業走向加引號不算', async () => {
  const r = await closeWith('圖的答案：畫，放圖冊。主控定案：「沒有原話：先畫」。影響商業走向：「否」');
  assert.equal(r.action, 'block');
  assert.equal((await closeWith('圖的答案：畫，放圖冊。主控定案：「沒有原話：先畫」。影響商業走向：否')).action, 'block');
});

test('C：影響商業走向寫在理由引號內，不算有這一欄，擋下', async () => {
  const r = await closeWith('圖的答案：不畫。主控定案：「影響商業走向：否」');
  assert.equal(r.action, 'block');
  assert.match(r.message, /沒有寫「影響商業走向：否」/);
});
