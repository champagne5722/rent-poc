// 已定事項對照表（docs/decisions/register.json）的檢查（#1723）。
// 這裡故意弄錯幾種，確認擋得住；最後兩項檢查現役的表與排程設定。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { checkRegister, checkTickets, parseRegister, run } from './decision-register.mjs';

const REPO = new URL('../..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, REPO), 'utf8');

const settled = (over = {}) => ({
  id: 'S01',
  content: '承租人不進後台',
  kind: '原話',
  quotes: [{ text: '不做進後台', date: '2026-12-05' }],
  sources: ['#561'],
  status: '已定還沒做',
  gap: '登入頁還在',
  tickets: [1630],
  ...over,
});
const inferred = (over = {}) => ({
  id: 'I01',
  content: '第四種連結',
  kind: '主控解讀',
  quotes: [],
  sources: ['#1588'],
  status: '已定還沒做',
  gap: '還沒做',
  tickets: [1629],
  ...over,
});
const register = (...items) => ({ umbrella_tickets: [1583], items: items.length ? items : [settled(), inferred()] });
const problems = (...items) => checkRegister(register(...items)).join('\n');

const notFound = () => Object.assign(new Error('not found'), { status: 404 });
function fakeGithub({ issues = {}, comments = {}, fail } = {}) {
  return async (path, payload) => {
    if (fail) throw fail;
    if (payload) {
      const target = /^issues\/(\d+)\/comments$/.exec(path)[1];
      (comments[target] ??= []).push({ ...payload, user: { login: 'github-actions[bot]' } });
      return {};
    }
    const issue = /^issues\/(\d+)$/.exec(path);
    if (issue) {
      const found = issues[issue[1]];
      if (!found) throw notFound();
      return found;
    }
    const list = /^issues\/(\d+)\/comments\?/.exec(path);
    if (list) return comments[list[1]] ?? [];
    throw notFound();
  };
}
const open = { state: 'open', body: '' };
const closed = { state: 'closed', body: '' };
const source = { state: 'closed', body: '使用者說：不做進後台，他只在前台找房源' };

test('正確的表沒有問題', () => {
  assert.deepEqual(checkRegister(register()), []);
});

test('沒有狀態或狀態不在清單內，擋下', () => {
  assert.match(problems(settled({ status: undefined })), /S01.*沒有狀態/);
  assert.match(problems(settled({ status: '快好了' })), /S01.*沒有狀態/);
});

test('還沒做到卻沒有票或沒寫差在哪，擋下', () => {
  assert.match(problems(settled({ tickets: [] })), /S01.*沒有票/);
  assert.match(problems(settled({ status: '做了一部分', tickets: [] })), /S01.*沒有票/);
  assert.match(problems(settled({ gap: '' })), /S01.*差在哪/);
});

test('解讀被標成原話，擋下', () => {
  assert.match(problems(settled(), inferred({ kind: '原話', quotes: [{ text: '可以', date: '2026-12-25' }] })), /I01.*主控解讀/);
  assert.match(problems(settled(), inferred({ quotes: [{ text: '可以', date: '2026-12-25' }] })), /I01.*不得附原話/);
  assert.match(problems(settled({ quotes: [] })), /S01.*原話/);
  assert.match(problems(settled({ quotes: [{ text: '不做進後台' }] })), /S01.*日期/);
  assert.match(problems(settled({ sources: [] })), /S01.*出處/);
});

test('同一條有兩種互相矛盾的狀態，擋下', () => {
  assert.match(problems(settled(), settled({ status: '已做到', gap: '' })), /S01.*重複/);
  assert.match(problems(settled(), settled({ id: 'S02', status: '照舊', gap: '' })), /S02.*內容.*S01/);
  assert.match(problems(settled({ status: '已做到' })), /S01.*已做到.*差在哪/);
});

test('同一條寫兩次 status 鍵，擋下（JSON.parse 只會默默留後面那個）', () => {
  const raw = '{"items":[{"id":"S01","status":"已定還沒做","status":"已做到"}]}';
  assert.match(parseRegister(raw).problems.join('\n'), /重複的鍵.*status/);
  assert.deepEqual(parseRegister('{"items":[{"status":"a"},{"status":"b \\" status"}]}').problems, []);
});

test('編號跳號（中間的條目被刪掉），擋下', () => {
  assert.match(problems(settled(), settled({ id: 'S03', content: '另一件' })), /S02.*缺/);
});

test('票已關但狀態還是沒做到，擋下', async () => {
  const fetchJson = fakeGithub({ issues: { 561: source, 1630: closed } });
  const result = await checkTickets(register(settled()), fetchJson);
  assert.match(result.problems.join('\n'), /S01.*#1630.*已關/);
  assert.deepEqual(result.unchecked, []);
});

test('總表還開著不能掩蓋實作票已關', async () => {
  const fetchJson = fakeGithub({ issues: { 561: source, 1583: open, 1630: closed } });
  const result = await checkTickets(register(settled({ tickets: [1583, 1630] })), fetchJson);
  assert.match(result.problems.join('\n'), /S01.*已關/);
});

test('還有一張實作票開著就通過', async () => {
  const fetchJson = fakeGithub({ issues: { 561: source, 1625: closed, 1630: open } });
  const result = await checkTickets(register(settled({ tickets: [1625, 1630] })), fetchJson);
  assert.deepEqual(result, { problems: [], unchecked: [] });
});

test('票不存在或指到 PR，擋下', async () => {
  const missing = await checkTickets(register(settled()), fakeGithub({ issues: { 561: source } }));
  assert.match(missing.problems.join('\n'), /S01.*#1630.*不存在/);
  const pull = await checkTickets(register(settled()), fakeGithub({ issues: { 561: source, 1630: { ...open, pull_request: {} } } }));
  assert.match(pull.problems.join('\n'), /S01.*#1630.*PR/);
});

test('原話在出處裡找不到，擋下', async () => {
  const fetchJson = fakeGithub({ issues: { 561: { state: 'closed', body: '主控整理：承租人改用連結' }, 1630: open } });
  const result = await checkTickets(register(settled()), fetchJson);
  assert.match(result.problems.join('\n'), /S01.*原話.*找不到/);
});

test('原話在出處的留言裡也算找到', async () => {
  const fetchJson = fakeGithub({ issues: { 561: { state: 'closed', body: '' }, 1630: open }, comments: { 561: [{ body: '回：「不做進後台」' }] } });
  assert.deepEqual((await checkTickets(register(settled()), fetchJson)).problems, []);
});

test('連不到 GitHub 時說沒有檢查，結束碼 2，不當成通過', async () => {
  const lines = [];
  const code = await run({
    raw: JSON.stringify(register(settled())),
    tickets: true,
    fetchJson: fakeGithub({ fail: new TypeError('fetch failed') }),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.match(lines.join('\n'), /沒有檢查/);
  assert.doesNotMatch(lines.join('\n'), /通過/);
});

const daily = (items, comments, issues = { 561: source, 1630: closed }) =>
  run({
    raw: JSON.stringify({ ...register(...items), report_issue: 900 }),
    tickets: true,
    report: true,
    fetchJson: fakeGithub({ issues, comments }),
    log: () => {},
  });

test('每日排程查到不一致，在指定的票留言；同一個問題不重複留', async () => {
  const comments = {};
  assert.equal(await daily([settled()], comments), 1);
  assert.equal(comments[900].length, 1);
  assert.match(comments[900][0].body, /S01.*#1630.*已關/);
  assert.equal(await daily([settled()], comments), 1);
  assert.equal(comments[900].length, 1);
  // 多了新問題：只留新的那一條
  assert.equal(await daily([settled(), settled({ id: 'S02', content: '另一件', quotes: [{ text: '沒說過', date: '2026-12-05' }] })], comments), 1);
  assert.equal(comments[900].length, 2);
  assert.match(comments[900][1].body, /S02/);
  assert.doesNotMatch(comments[900][1].body, /S01/);
});

test('別人貼的記號不能讓問題消音', async () => {
  const comments = {};
  await daily([settled()], comments);
  const forged = { 900: [{ body: comments[900][0].body, user: { login: 'someone' } }] };
  await daily([settled()], forged);
  assert.equal(forged[900].length, 2);
});

test('排程自己留的言不能當成原話的出處', async () => {
  const comments = { 561: [{ body: '<!-- decision-register:000000000000 -->\n原話「不做進後台」在出處裡找不到', user: { login: 'github-actions[bot]' } }] };
  const result = await checkTickets(register(settled()), fakeGithub({ issues: { 561: { state: 'closed', body: '' }, 1630: open }, comments }));
  assert.match(result.problems.join('\n'), /S01.*原話.*找不到/);
});

test('沒有不一致時不留言；沒指定留言的票就說沒有留言', async () => {
  const comments = {};
  assert.equal(await daily([settled()], comments, { 561: source, 1630: open }), 0);
  assert.deepEqual(comments, {});
  const lines = [];
  const code = await run({
    raw: JSON.stringify(register(settled())),
    tickets: true,
    report: true,
    fetchJson: fakeGithub({ issues: { 561: source, 1630: closed } }),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 1);
  assert.match(lines.join('\n'), /沒有留言/);
});

test('結束碼：有問題 1，沒問題 0', async () => {
  const quiet = () => {};
  assert.equal(await run({ raw: JSON.stringify(register()), log: quiet }), 0);
  assert.equal(await run({ raw: JSON.stringify(register(settled({ tickets: [] }))), log: quiet }), 1);
  assert.equal(await run({ raw: '{', log: quiet }), 1);
});

test('現役的對照表通過離線檢查，盤點的條目都在', () => {
  const { data, problems: parse } = parseRegister(read('docs/decisions/register.json'));
  assert.deepEqual(parse, []);
  assert.deepEqual(checkRegister(data), []);
  assert.ok(data.items.filter((item) => item.id.startsWith('S')).length >= 41);
  assert.ok(data.items.filter((item) => item.id.startsWith('I')).length >= 10);
  assert.ok(Number.isInteger(data.report_issue));
});

test('查票放在每日排程，不掛在 PR 上；AGENTS.md 指到對照表', () => {
  const workflow = read('.github/workflows/decision-register.yml');
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /decision-register\.mjs --tickets --report/);
  assert.match(workflow, /issues: write/);
  assert.doesNotMatch(workflow, /pull_request/);
  assert.match(read('AGENTS.md'), /docs\/decisions\/register\.json/);
  assert.match(read('AGENTS.md'), /先查台灣法規與租賃規定/);
  assert.match(read('docs/decisions/README.md'), /主控當天必須/);
});
