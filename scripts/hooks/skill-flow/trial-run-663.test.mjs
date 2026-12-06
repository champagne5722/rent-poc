// #663 的測試：上線前試跑的程式。只用假的紀錄檔，寫在暫存目錄。不讀真實的對話紀錄，不寫進 repo 的 .claude/skill-flow-loads/。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatReport, main, trialRun } from './trial-run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoLoads = path.join(here, '..', '..', '..', '.claude', 'skill-flow-loads');
const NOW = Date.parse('2026-12-06T12:00:00Z');
const SECRET = '絕不能出現在輸出的對話內容';

/** 示範用的檢查：工具呼叫的內容含「危險」就違規。只存在這個測試裡。 */
const demo = {
  id: 'DEMO-02',
  evaluate: (event) =>
    JSON.stringify(event.tool_input ?? '').includes('危險')
      ? { violation: true, reason: 'demo-danger', message: '示範擋下' }
      : { violation: false, reason: 'demo-ok' },
};

const assistant = (sessionId, ts, content) => JSON.stringify({ type: 'assistant', sessionId, timestamp: ts, message: { role: 'assistant', content } });
const tool = (input) => ({ type: 'tool_use', name: 'Bash', input: { command: input } });

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-663-'));
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  const lines = [
    assistant('sess-a', '2026-12-05T10:00:00Z', [{ type: 'text', text: `${SECRET} 好的` }, tool(`echo ${SECRET} 危險`)]),
    assistant('sess-a', '2026-12-05T10:01:00Z', [tool('ls')]),
    'not json',
    assistant('sess-a', '2026-11-01T10:00:00Z', [tool('危險 太舊')]),
  ];
  fs.writeFileSync(path.join(proj, 'sess-a.jsonl'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(proj, 'sess-b.jsonl'), `${assistant('sess-b', '2026-12-06T09:00:00Z', [tool('危險')])}\n`);
  const old = path.join(proj, 'sess-old.jsonl');
  fs.writeFileSync(old, `${assistant('sess-old', '2026-11-01T09:00:00Z', [tool('危險')])}\n`);
  fs.utimesSync(old, new Date('2026-11-01'), new Date('2026-11-01'));
  return dir;
}

test('假紀錄檔加示範檢查：算得出會被擋下的筆數，略過超過 7 天的內容', async () => {
  const dir = fixture();
  const r = await trialRun(demo, { dir, days: 7, now: NOW });
  assert.equal(r.transcripts, 2);
  assert.equal(r.blocked, 2);
  assert.deepEqual(r.byReason, { 'demo-danger': 2 });
  assert.deepEqual(r.blocks.map((b) => b.session).sort(), ['sess-a', 'sess-b']);
  assert.equal(r.events, 4);
});

test('輸出的欄位只有次數、原因代號、對話的識別碼與時間，不含對話內容與路徑', async () => {
  const dir = fixture();
  const r = await trialRun(demo, { dir, days: 7, now: NOW });
  for (const b of r.blocks) assert.deepEqual(Object.keys(b).sort(), ['reason', 'session', 'ts']);
  assert.deepEqual(Object.keys(r).sort(), ['blocked', 'blocks', 'byReason', 'events', 'transcripts']);
  const text = formatReport(demo.id, r);
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes(dir));
  assert.match(text, /會被擋下的筆數：2/);
  assert.match(text, /擋下 對話 sess-a 時間 2026-12-05T10:00:00.000Z 原因 demo-danger/);
});

test('Skill 的載入會讓 ctx.hasLoaded 在之後的呼叫成立', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-663-'));
  const needsSkill = { id: 'DEMO-03', evaluate: (e, ctx) => (e.tool_name === 'Bash' && !ctx.hasLoaded('tdd') ? { violation: true, reason: 'no-tdd' } : { violation: false, reason: 'ok' }) };
  fs.writeFileSync(
    path.join(dir, 's.jsonl'),
    [assistant('s1', '2026-12-06T09:00:00Z', [tool('a')]), assistant('s1', '2026-12-06T09:01:00Z', [{ type: 'tool_use', name: 'Skill', input: { skill: 'tdd' } }]), assistant('s1', '2026-12-06T09:02:00Z', [tool('b')])].join('\n'),
  );
  const r = await trialRun(needsSkill, { dir, now: NOW });
  assert.equal(r.blocked, 1);
});

test('CI 不執行試跑，也不寫進 repo 的紀錄資料夾', async () => {
  const before = fs.existsSync(repoLoads) ? fs.readdirSync(repoLoads).sort() : [];
  assert.equal(await main(['--check', 'x.mjs'], { CI: 'true' }), 1);
  await trialRun(demo, { dir: fixture(), now: NOW });
  const after = fs.existsSync(repoLoads) ? fs.readdirSync(repoLoads).sort() : [];
  assert.deepEqual(after, before);
});

test('說明文件寫明三條限制與 Evidence 的三項', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  const part = readme.split('## 上線前試跑（#663）')[1]?.split('\n## ')[0] ?? '';
  assert.match(part, /紀錄檔只由這個程式讀/);
  assert.match(part, /只為了判斷是不是誤擋/);
  assert.match(part, /不作為決定或進度的依據/);
  for (const s of ['試跑的筆數', '會被擋下的筆數', '每一筆的判斷']) assert.ok(part.includes(s), s);
  assert.match(part, /CI 不執行試跑/);
  assert.match(part, /Read 讀對照表裡的 SKILL\.md/);
  assert.match(part, /斜線/);
  assert.match(part, /子代理的載入只算子代理自己的/);
});

// 載入判斷與正式的 hook 一致（#663 補修）。
const needsTdd = { id: 'DEMO-04', evaluate: (e, ctx) => (e.tool_name === 'Bash' && !ctx.hasLoaded('tdd') ? { violation: true, reason: 'no-tdd' } : { violation: false, reason: 'ok' }) };
const userLine = (sessionId, ts, content, extra = {}) => JSON.stringify({ type: 'user', sessionId, timestamp: ts, message: { role: 'user', content }, ...extra });
const write = (dir, name, lines) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), `${lines.join('\n')}\n`);
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-663-'));
const skillLine = (ts) => assistant('s1', ts, [{ type: 'tool_use', name: 'Skill', input: { skill: 'tdd' } }]);
const sub = (ts, content) => JSON.stringify({ type: 'assistant', sessionId: 's1', agentId: 'ag1', isSidechain: true, timestamp: ts, message: { content } });

test('用 Read 讀對照表裡的 SKILL.md 算一次載入', async () => {
  const dir = tmpDir();
  const skillMd = path.join(os.homedir(), '.claude/plugins/cache/x/mattpocock-skills/1.0.0/skills/engineering/tdd/SKILL.md');
  write(dir, 's.jsonl', [
    assistant('s1', '2026-12-06T09:00:00Z', [tool('a')]),
    assistant('s1', '2026-12-06T09:01:00Z', [{ type: 'tool_use', name: 'Read', input: { file_path: skillMd } }]),
    assistant('s1', '2026-12-06T09:02:00Z', [tool('b')]),
  ]);
  assert.equal((await trialRun(needsTdd, { dir, now: NOW })).blocked, 1);
});

test('使用者親自送出的斜線提示算一次載入，含 command-name 包裝', async () => {
  for (const prompt of ['/mattpocock-skills:tdd 做這張票', '<command-message>tdd</command-message>\n<command-name>/mattpocock-skills:tdd</command-name>']) {
    const dir = tmpDir();
    write(dir, 's.jsonl', [userLine('s1', '2026-12-06T09:00:00Z', prompt), assistant('s1', '2026-12-06T09:02:00Z', [tool('b')])]);
    assert.equal((await trialRun(needsTdd, { dir, now: NOW })).blocked, 0, prompt);
  }
});

test('不是使用者親自送出的斜線文字不算載入：工具結果、子代理的提示、轉送的訊息', async () => {
  const dir = tmpDir();
  write(dir, 's.jsonl', [
    userLine('s1', '2026-12-06T09:00:00Z', [{ type: 'tool_result', content: '/tdd' }]),
    userLine('s1', '2026-12-06T09:00:30Z', '/tdd', { isSidechain: true }),
    userLine('s1', '2026-12-06T09:00:40Z', '<task-notification>/tdd</task-notification>'),
    assistant('s1', '2026-12-06T09:02:00Z', [tool('b')]),
  ]);
  assert.equal((await trialRun(needsTdd, { dir, now: NOW })).blocked, 1);
});

test('子代理的載入只算子代理自己的，主控的只算主控的', async () => {
  const dir = tmpDir();
  // 主控載入 tdd，子代理載入前的操作被擋，載入後放行；主控的操作放行
  write(dir, 's.jsonl', [skillLine('2026-12-06T09:00:00Z'), assistant('s1', '2026-12-06T09:01:00Z', [tool('a')])]);
  write(dir, 's/subagents/agent-ag1.jsonl', [sub('2026-12-06T09:02:00Z', [tool('b')]), sub('2026-12-06T09:03:00Z', [{ type: 'tool_use', name: 'Skill', input: { skill: 'tdd' } }]), sub('2026-12-06T09:04:00Z', [tool('c')])]);
  assert.equal((await trialRun(needsTdd, { dir, now: NOW })).blocked, 1);
  // 子代理的載入不能讓主控放行
  const dir2 = tmpDir();
  write(dir2, 's/subagents/agent-ag1.jsonl', [sub('2026-12-06T09:03:00Z', [{ type: 'tool_use', name: 'Skill', input: { skill: 'tdd' } }])]);
  write(dir2, 'z.jsonl', [assistant('s1', '2026-12-06T09:05:00Z', [tool('d')])]);
  assert.equal((await trialRun(needsTdd, { dir: dir2, now: NOW })).blocked, 1);
});
