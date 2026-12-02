// 驗收者的測試（#309）。執行：node --test scripts/hooks/skill-flow/
// 縫有四個：buildVerifierInput（輸入只准 SKILL.md 與產出物）、parseVerdict、formatComment、main（命令列，含 enforce 的 true 與 false）。
// 讀 issue 與留言的函式一律用假的，不呼叫 GitHub。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { SPEC_SECTIONS } from './completion-checks.mjs';
import { buildVerifierInput, formatComment, main, parseVerdict, RejectedInput, stripSelfReport } from './verifier.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-verifier-'));
const issue = (number, over = {}) => ({ number, body: '', labels: [], parent: null, blockedBy: [], blocking: [], ...over });
const specBody = SPEC_SECTIONS.map((s) => `## ${s}\n\n內容`).join('\n\n');
const fakeFetch = (issues) => async (_repo, n) => issues.find((i) => i.number === n) ?? null;
const skillMdFile = path.join(tmp(), 'SKILL.md');
fs.writeFileSync(skillMdFile, 'SKILL 全文');
const mapFile = (enforce, skills) => {
  const f = path.join(tmp(), 'skill-map.json');
  const entries = skills ?? ['to-spec', 'to-tickets'].map((name) => ({ name, scenario: 's', artifact: 'a', triggers: [], skillMd: skillMdFile }));
  fs.writeFileSync(f, JSON.stringify({ enforce, skills: entries }));
  return f;
};
const readJsonl = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('輸入只有 SKILL.md 與產出物時，提示含兩者，並寫明只讀不修', () => {
  const { prompt, stripped } = buildVerifierInput({
    skill: 'to-spec',
    skillMdText: 'SKILL 全文 ABC',
    artifacts: [issue(400, { body: specBody, labels: ['ready-for-agent'] })],
  });
  assert.match(prompt, /SKILL 全文 ABC/);
  assert.match(prompt, /### 產出物 #400/);
  assert.match(prompt, /不修改任何產出物/);
  assert.deepEqual(stripped, []);
});

test('輸入混入自我報告欄位時整份拒絕', () => {
  for (const key of ['report', 'selfReport', 'workerReport', 'summary']) {
    assert.throws(
      () => buildVerifierInput({ skill: 'to-spec', skillMdText: 'S', artifacts: [issue(1)], [key]: '我都做完了' }),
      (e) => e instanceof RejectedInput && e.message.includes(key),
    );
  }
});

test('產出物文字夾帶自我報告章節時剔除，其他章節保留', () => {
  const body = ['## Problem Statement', '問題', '## 工人回報', '我已經全部做完，全部通過', '### 細節', '很完美', '## Solution', '解法'].join('\n');
  const { prompt, stripped } = buildVerifierInput({ skill: 'to-spec', skillMdText: 'S', artifacts: [issue(7, { body })] });
  assert.doesNotMatch(prompt, /全部通過/);
  assert.doesNotMatch(prompt, /很完美/);
  assert.match(prompt, /## Problem Statement/);
  assert.match(prompt, /## Solution/);
  assert.deepEqual(stripped, ['#7：工人回報']);
});

test('stripSelfReport 遇到同級標題才結束剔除', () => {
  const r = stripSelfReport('# A\n## Self-Report\nx\n## B\ny');
  assert.equal(r.text, '# A\n## B\ny');
});

test('只准用在 to-spec 與 to-tickets，缺 SKILL.md 或缺產出物時拒絕', () => {
  assert.throws(() => buildVerifierInput({ skill: 'tdd', skillMdText: 'S', artifacts: [issue(1)] }), RejectedInput);
  assert.throws(() => buildVerifierInput({ skill: 'to-spec', skillMdText: '', artifacts: [issue(1)] }), RejectedInput);
  assert.throws(() => buildVerifierInput({ skill: 'to-spec', skillMdText: 'S', artifacts: [] }), RejectedInput);
});

test('拆票：提示列出每張票的父 issue 與阻擋關係', () => {
  const { prompt } = buildVerifierInput({
    skill: 'to-tickets',
    skillMdText: 'S',
    source: 298,
    artifacts: [issue(309, { parent: 298, blockedBy: [307] }), issue(310, { parent: null })],
  });
  assert.match(prompt, /來源 issue：#298/);
  assert.match(prompt, /父 issue：#298\n被這些 issue 阻擋（blocked-by）：#307/);
  assert.match(prompt, /父 issue：無/);
});

test('parseVerdict：通過、缺少，以及看不懂的輸出不算通過', () => {
  assert.deepEqual(parseVerdict('結果：通過'), { ok: true, missing: [] });
  assert.deepEqual(parseVerdict('結果：缺少\n- #1 缺章節 A\n- #2 沒有阻擋關係'), { ok: false, missing: ['#1 缺章節 A', '#2 沒有阻擋關係'] });
  assert.throws(() => parseVerdict('看起來不錯'));
  assert.throws(() => parseVerdict('結果：缺少'));
  assert.throws(() => parseVerdict('結果：通過\n- 其實有缺項'));
  assert.throws(() => parseVerdict('結果：也許'));
});

test('formatComment：缺項只列出，並聲明不修改產出物', () => {
  const c = formatComment({ skill: 'to-tickets', ok: false, missing: ['#5 不是子 issue'] });
  assert.match(c, /缺少的項目：\n- #5 不是子 issue/);
  assert.match(c, /驗收者不修改產出物/);
  assert.match(formatComment({ skill: 'to-spec', ok: true, missing: [] }), /：通過$/);
});

function run(argv, { enforce, issues = [], skills } = {}) {
  const logDir = tmp();
  const posted = [];
  const out = [];
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = () => true;
  const env = { SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: mapFile(enforce, skills) };
  return main(argv, env, {
    fetchIssue: fakeFetch(issues),
    postComment: (repo, n, body) => posted.push({ repo, n, body }),
  }).then(
    (code) => ({ code, posted, out: out.join(''), logDir }),
  ).finally(() => {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  });
}

const verdictFile = (text) => {
  const f = path.join(tmp(), 'verdict.txt');
  fs.writeFileSync(f, text);
  return f;
};

test('prompt：輸入是 SKILL.md 與產出物，輸出不含任何報告', async () => {
  const r = await run(['prompt', '--skill', 'to-spec', '--issues', '400'], { enforce: false, issues: [issue(400, { body: specBody, labels: ['ready-for-agent'] })] });
  assert.equal(r.code, 0);
  assert.match(r.out, /SKILL 全文/);
  assert.match(r.out, /### 產出物 #400/);
});

test('prompt：讀不到 issue 時結束碼 1 並留錯誤紀錄', async () => {
  const r = await run(['prompt', '--skill', 'to-spec', '--issues', '404'], { enforce: false });
  assert.equal(r.code, 1);
  assert.match(readJsonl(path.join(r.logDir, 'errors.jsonl'))[0].message, /讀不到 issue #404/);
});

for (const enforce of [false, true]) {
  test(`comment：缺項寫成票上的留言（enforce=${enforce}）`, async () => {
    const f = verdictFile('結果：缺少\n- #5 不是子 issue');
    const r = await run(['comment', '--skill', 'to-tickets', '--issue', '298', '--verdict-file', f], { enforce });
    assert.equal(r.posted.length, 1);
    assert.equal(r.posted[0].n, 298);
    assert.match(r.posted[0].body, /- #5 不是子 issue/);
    assert.equal(r.code, enforce ? 3 : 0);
    const rec = readJsonl(path.join(r.logDir, 'verifier.jsonl'))[0];
    assert.equal(rec.ok, false);
    assert.equal(rec.enforce, enforce);
  });

  test(`comment：通過時結束碼 0（enforce=${enforce}）`, async () => {
    const f = verdictFile('結果：通過');
    const r = await run(['comment', '--skill', 'to-spec', '--issue', '298', '--verdict-file', f], { enforce });
    assert.equal(r.code, 0);
    assert.equal(r.posted.length, 1);
  });
}

test('comment：看不懂的輸出不留言，結束碼 1', async () => {
  const f = verdictFile('一切都好');
  const r = await run(['comment', '--skill', 'to-spec', '--issue', '298', '--verdict-file', f], { enforce: true });
  assert.equal(r.code, 1);
  assert.equal(r.posted.length, 0);
});

test('comment：skill 不在清單時拒絕，結束碼 2', async () => {
  const f = verdictFile('結果：通過');
  const r = await run(['comment', '--skill', 'tdd', '--issue', '298', '--verdict-file', f], { enforce: false });
  assert.equal(r.code, 2);
  assert.equal(r.posted.length, 0);
});

test('prompt：SKILL.md 位置從對照表查（測試用的對照表指到暫存檔）', async () => {
  const r = await run(['prompt', '--skill', 'to-tickets', '--issues', '9'], { enforce: false, issues: [issue(9, { parent: 1 })] });
  assert.equal(r.code, 0);
  assert.match(r.out, /SKILL 全文/);
});

test('prompt：對照表查不到該 skill 時結束碼 1 並留錯誤紀錄', async () => {
  const r = await run(['prompt', '--skill', 'to-spec', '--issues', '9'], { enforce: false, issues: [issue(9)], skills: [] });
  assert.equal(r.code, 1);
  assert.match(readJsonl(path.join(r.logDir, 'errors.jsonl'))[0].message, /對照表沒有 to-spec/);
});

test('prompt：對照表指到的檔案不存在時結束碼 1 並留錯誤紀錄', async () => {
  const skills = [{ name: 'to-spec', scenario: 's', artifact: 'a', triggers: [], skillMd: '/nonexistent/dir/SKILL.md' }];
  const r = await run(['prompt', '--skill', 'to-spec', '--issues', '9'], { enforce: true, issues: [issue(9)], skills });
  assert.equal(r.code, 1);
  assert.match(readJsonl(path.join(r.logDir, 'errors.jsonl'))[0].message, /找不到 to-spec 的 SKILL\.md/);
});
