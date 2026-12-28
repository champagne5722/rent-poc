// 已定事項對照表（docs/decisions/register.json）的檢查（#1723）。
// 這裡故意弄錯幾種，確認擋得住；最後幾項檢查現役的表與排程設定。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as register_ from './decision-register.mjs';

const { SEED_IDS, checkBaseline, checkRegister, checkSeed, checkTickets, parseRegister, readBase, run } = register_;
const REPO = new URL('../..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, REPO), 'utf8');

const quote = (over = {}) => ({ text: '不做進後台，他只在前台找房源', date: '2026-12-05', level: '逐字', source: '#561', ...over });
const settled = (over = {}) => ({
  id: 'S01',
  content: '承租人不進後台',
  kind: '原話',
  quotes: [quote()],
  sources: ['#561'],
  status: '已定還沒做',
  gaps: [{ ticket: 1630, what: '登入頁還在' }],
  ...over,
});
const inferred = (over = {}) => ({
  id: 'I01',
  content: '第四種連結',
  kind: '主控解讀',
  date: '2026-12-25',
  sources: ['#1588'],
  status: '已定還沒做',
  gaps: [{ ticket: 1629, what: '還沒做' }],
  ...over,
});
const done = (over = {}) => settled({ status: '已做到', gaps: [], evidence: ['AGENTS.md'], reach: '登入頁按寄送驗證碼', ...over });
const register = (...items) => ({
  timezone: 'Asia/Taipei',
  report_issue: 900,
  umbrella_tickets: [1583],
  items: items.length ? items : [settled(), inferred()],
});
const problems = (...items) => checkRegister(register(...items)).join('\n');

const notFound = () => Object.assign(new Error('not found'), { status: 404 });
const BOT = 'github-actions[bot]';
/** comments：議題號 → 留言陣列；留言的 id 沒寫就自動給。 */
function fakeGithub({ issues = {}, comments = {}, fail } = {}) {
  let nextId = 5000;
  const all = () =>
    Object.entries(comments).flatMap(([issue, list]) =>
      list.map((comment) => {
        comment.id ??= nextId++;
        comment.issue_url = `https://api.github.com/repos/o/r/issues/${issue}`;
        return comment;
      }),
    );
  return async (path, payload, method) => {
    if (fail) throw fail;
    const one = /^issues\/comments\/(\d+)$/.exec(path);
    if (one) {
      const found = all().find((comment) => comment.id === Number(one[1]));
      if (!found) throw notFound();
      if (method === 'PATCH') Object.assign(found, payload);
      return found;
    }
    const post = /^issues\/(\d+)\/comments$/.exec(path);
    if (post && payload) {
      (comments[post[1]] ??= []).push({ ...payload, user: { login: BOT } });
      return {};
    }
    const issue = /^issues\/(\d+)$/.exec(path);
    if (issue) {
      const found = issues[issue[1]];
      if (!found) throw notFound();
      return found;
    }
    const list = /^issues\/(\d+)\/comments\?/.exec(path);
    if (list) {
      all();
      return comments[list[1]] ?? [];
    }
    throw notFound();
  };
}
const open = { state: 'open', body: '' };
const closed = { state: 'closed', body: '' };
const source = { state: 'closed', body: '使用者說：不做進後台，他只在前台找房源' };
const tickets = async (items, github) => (await checkTickets(register(...items), fakeGithub(github))).problems.join('\n');

test('正確的表沒有問題', () => {
  assert.deepEqual(checkRegister(register()), []);
  assert.deepEqual(checkRegister(register(done(), inferred())), []);
});

test('沒有狀態或狀態不在清單內，擋下', () => {
  assert.match(problems(settled({ status: undefined })), /S01.*沒有狀態/);
  assert.match(problems(settled({ status: '快好了' })), /S01.*沒有狀態/);
});

test('還沒做到卻沒有缺口與票，擋下', () => {
  assert.match(problems(settled({ gaps: [] })), /S01.*沒寫缺口/);
  assert.match(problems(settled({ gaps: [{ what: '登入頁還在' }] })), /S01.*票號/);
  assert.match(problems(settled({ gaps: [{ ticket: 1630, what: '' }] })), /S01.*缺口.*沒寫/);
  assert.match(problems(settled({ gaps: [{ ticket: 1583, what: '登入頁還在' }] })), /S01.*#1583.*總表/);
  assert.match(problems(settled({ gap: '舊欄位', tickets: [1] })), /S01.*gaps/);
});

test('解讀被標成原話，擋下', () => {
  assert.match(problems(settled(), inferred({ kind: '原話', quotes: [quote({ source: '#1588' })] })), /I01.*主控解讀/);
  assert.match(problems(settled(), inferred({ quotes: [quote({ source: '#1588' })] })), /I01.*不得附原話/);
  assert.match(problems(settled({ quotes: [] })), /S01.*原話/);
  assert.match(problems(settled({ kind: '轉述' })), /S01.*不得附原話/);
});

test('原話要分級、記日期與單一出處；短回答要連提問記', () => {
  assert.match(problems(settled({ quotes: [quote({ level: undefined })] })), /S01.*逐字.*轉寫/);
  assert.match(problems(settled({ quotes: [quote({ date: undefined })] })), /S01.*日期/);
  assert.match(problems(settled({ quotes: [quote({ date: '2026-99-99' })] })), /S01.*日期/);
  assert.match(problems(settled({ quotes: [quote({ source: '#999' })] })), /S01.*出處/);
  assert.match(problems(settled({ quotes: [quote({ text: 'Yes' })] })), /S01.*提問/);
  assert.deepEqual(checkRegister(register(settled({ quotes: [quote({ text: 'Yes', context: '要開票嗎？' })] }))), []);
  assert.match(checkRegister({ ...register(), timezone: undefined }).join('\n'), /Asia\/Taipei/);
});

test('照舊卻有缺口、空白出處、無效日期、畸形資料，擋下而且指得出位置', () => {
  assert.match(problems(settled({ status: '照舊', evidence: ['AGENTS.md'] })), /S01.*照舊.*缺口/);
  assert.match(problems(settled({ sources: [''] })), /S01.*出處/);
  assert.match(problems(settled({ sources: [] })), /S01.*出處/);
  assert.match(problems(settled(), inferred({ date: '2026-02-30' })), /I01.*日期/);
  assert.match(problems(settled(), null), /第 2 個條目/);
  assert.match(problems(settled({ quotes: [null] })), /S01/);
  assert.match(problems(settled({ gaps: [null] })), /S01/);
  assert.match(problems(settled({ gaps: 'x' })), /S01/);
  assert.match(problems(settled({ history: [null] })), /S01/);
  assert.doesNotThrow(() => checkRegister({ items: 'x' }));
});

test('已做到沒有證據，擋下；沒驗到要寫沒驗到什麼', () => {
  assert.match(problems(done({ evidence: [] })), /S01.*證據/);
  assert.match(problems(done({ evidence: ['src/不存在.ts'] })), /S01.*不存在/);
  assert.match(problems(done({ evidence: ['#561'] })), /S01.*程式或測試/);
  assert.match(problems(settled({ status: '照舊', gaps: [] })), /S01.*證據/);
  assert.match(problems(settled({ status: '沒驗到', gaps: [] })), /S01.*沒驗到什麼/);
  assert.match(problems(done({ unverified: '畫面沒看' })), /S01.*已做到/);
  assert.match(problems(settled({ status: '作廢', gaps: [] })), /S01.*作廢/);
});

test('同一條有兩種互相矛盾的狀態，擋下', () => {
  assert.match(problems(settled(), done()), /S01.*重複/);
  assert.match(problems(settled(), done({ id: 'S02' })), /S02.*內容.*S01/);
  assert.match(problems(done({ gaps: [{ ticket: 1630, what: '登入頁還在' }] })), /S01.*已做到.*缺口/);
});

test('互相指到的條目只寫一邊，擋下', () => {
  assert.match(problems(settled({ related: ['I01'] }), inferred()), /I01.*S01/);
  assert.match(problems(settled({ related: ['S09'] }), inferred()), /S01.*S09/);
  assert.deepEqual(checkRegister(register(settled({ related: ['I01'] }), inferred({ related: ['S01'] }))), []);
});

test('同一條寫兩次 status 鍵，擋下（JSON.parse 只會默默留後面那個）', () => {
  const raw = '{"items":[{"id":"S01","status":"已定還沒做","status":"已做到"}]}';
  assert.match(parseRegister(raw).problems.join('\n'), /重複的鍵.*status/);
  assert.deepEqual(parseRegister('{"items":[{"status":"a"},{"status":"b \\" status"}]}').problems, []);
});

// 和基準（dev 上的版本）比對
const base = () =>
  register(settled(), inferred(), settled({ id: 'S02', content: '另一件', gaps: [{ ticket: 1, what: '甲' }, { ticket: 2, what: '乙' }] }));
const against = (change) => {
  const current = base();
  change(current);
  return checkBaseline(current, base()).join('\n');
};
const reason = (field) => ({ date: '2026-12-29', field, reason: '已確認', evidence: '#1630 comment 1' });

test('刪條目被擋：最後一條、刪舊補新', () => {
  assert.match(against((d) => d.items.pop()), /S02.*刪掉/);
  assert.match(against((d) => (d.items[2] = settled({ id: 'S03', content: '新的' }))), /S02.*刪掉/);
});

test('改內容、改原話、改成已做到、拿掉缺口，沒有理由就擋', () => {
  assert.match(against((d) => (d.items[2].content = '無關的事')), /S02.*content/);
  assert.match(against((d) => (d.items[0].quotes[0].text = '可以進後台')), /S01.*quotes/);
  assert.match(against((d) => (d.items[1].kind = '轉述')), /I01.*kind/);
  for (const status of ['已做到', '照舊', '沒驗到', '作廢']) {
    assert.match(against((d) => (d.items[0].status = status)), /S01.*status/);
  }
  assert.match(against((d) => d.items[2].gaps.pop()), /S02.*gaps/);
  assert.match(against((d) => (d.items[2].gaps[0].what = '改寫')), /S02.*gaps/);
  assert.match(against((d) => (d.report_issue = 1)), /report_issue/);
  assert.match(against((d) => (d.umbrella_tickets = [])), /umbrella_tickets/);
});

test('寫了理由與證據的修改放行；正常更新不誤擋', () => {
  assert.equal(
    against((d) => {
      d.items[2].gaps.pop();
      d.items[2].history = [reason('gaps')];
    }),
    '',
  );
  assert.equal(
    against((d) => {
      Object.assign(d.items[0], { status: '已做到', gaps: [], history: [reason('status'), reason('gaps')] });
    }),
    '',
  );
  assert.equal(
    against((d) => {
      d.items[0].status = '做了一部分';
      d.items[0].note = '補記';
      d.items[0].sources.push('#1630');
      d.items[0].gaps.push({ ticket: 3, what: '新缺口' });
      d.items.push(settled({ id: 'S03', content: '新的' }));
    }),
    '',
  );
});

test('舊的修改紀錄不能拿掉，也不能拿舊理由放行新的修改', () => {
  const before = base();
  before.items[0].history = [reason('status')];
  assert.match(checkBaseline(base(), before).join('\n'), /S01.*history/);
  const reused = structuredClone(before);
  reused.items[0].status = '已做到';
  assert.match(checkBaseline(reused, before).join('\n'), /S01.*status/);
});

// 查 GitHub
test('缺口各綁各的票：一張關、一張開，關掉的那個缺口被抓出來', async () => {
  const item = settled({ gaps: [{ ticket: 1625, what: '看合約的連結' }, { ticket: 1630, what: '登入頁還在' }] });
  const result = await tickets([item], { issues: { 561: source, 1625: open, 1630: closed } });
  assert.match(result, /S01.*#1630.*已關.*登入頁還在/);
  assert.doesNotMatch(result, /#1625/);
  assert.equal(await tickets([item], { issues: { 561: source, 1625: open, 1630: open } }), '');
});

test('票不存在、指到 PR、指到地圖，擋下', async () => {
  assert.match(await tickets([settled()], { issues: { 561: source } }), /S01.*#1630.*不存在/);
  assert.match(await tickets([settled()], { issues: { 561: source, 1630: { ...open, pull_request: {} } } }), /S01.*#1630.*PR/);
  assert.match(
    await tickets([settled()], { issues: { 561: source, 1630: { ...open, labels: [{ name: 'wayfinder:map' }] } } }),
    /S01.*#1630.*地圖/,
  );
});

test('出處的留言必須屬於寫的那張票', async () => {
  const comments = { 700: [{ id: 42, body: '主控說：不做進後台，他只在前台找房源' }] };
  const item = settled({ sources: ['#561 comment 42'], quotes: [quote({ source: '#561 comment 42' })] });
  assert.match(await tickets([item], { issues: { 561: source, 1630: open }, comments }), /S01.*42.*#700/);
});

test('原話只在寫明的那一則出處裡找，別的出處有不算', async () => {
  const item = settled({ sources: ['#561', '#562'], quotes: [quote({ source: '#562' })] });
  const github = { issues: { 561: source, 562: { state: 'closed', body: '' }, 1630: open } };
  assert.match(await tickets([item], github), /S01.*原話.*#562.*找不到/);
  // 寫「#561」只算本文，不算它底下的留言
  const inComment = { issues: { 561: { state: 'closed', body: '' }, 1630: open }, comments: { 561: [{ body: source.body }] } };
  assert.match(await tickets([settled()], inComment), /S01.*原話.*找不到/);
});

test('短回答的提問必須在同一則出處', async () => {
  const item = settled({ quotes: [quote({ text: 'Yes', context: '要開票嗎？' })] });
  assert.match(await tickets([item], { issues: { 561: { state: 'open', body: '回答：Yes' }, 1630: open } }), /S01.*提問.*找不到/);
  assert.equal(await tickets([item], { issues: { 561: { state: 'open', body: '問：要開票嗎？回答：Yes' }, 1630: open } }), '');
});

test('出處寫明是語音或簡轉繁，不能標逐字', async () => {
  for (const body of [
    '使用者的原話（語音，轉成繁體）：\n\n- 「不做進後台，他只在前台找房源」',
    '使用者原話（原文是簡體的轉成繁體）：\n\n> 不做進後台，他只在前台找房源',
    '原話：「不做進後台，他只在前台找房源」（語音轉文字）',
  ]) {
    const github = { issues: { 561: { state: 'open', body }, 1630: open } };
    assert.match(await tickets([settled()], github), /S01.*逐字/);
    assert.equal(await tickets([settled({ quotes: [quote({ level: '轉寫' })] })], github), '');
  }
  // 清單裡別句的註記不算到這一句
  const body = '使用者原話：\n\n- 語音，轉成繁體：「別句」\n- 「不做進後台，他只在前台找房源」';
  assert.equal(await tickets([settled()], { issues: { 561: { state: 'open', body }, 1630: open } }), '');
});

test('連不到 GitHub 時說沒有檢查，結束碼 2，不當成通過', async () => {
  const lines = [];
  const code = await run({
    required: [],
    raw: JSON.stringify(register(settled())),
    tickets: true,
    fetchJson: fakeGithub({ fail: new TypeError('fetch failed') }),
    log: (line) => lines.push(line),
  });
  assert.equal(code, 2);
  assert.match(lines.join('\n'), /S01.*沒有檢查/);
  assert.doesNotMatch(lines.join('\n'), /通過/);
});

// 每日排程的留言
const daily = (items, comments, issues = { 561: source, 1630: closed }, raw) =>
  run({
    required: [],
    raw: raw ?? JSON.stringify(register(...items)),
    tickets: true,
    report: true,
    fetchJson: fakeGithub({ issues, comments }),
    log: () => {},
  });

test('失敗時在指定的票留一則，之後更新同一則，恢復後標明', async () => {
  const comments = {};
  assert.equal(await daily([settled()], comments), 1);
  assert.equal(comments[900].length, 1);
  assert.match(comments[900][0].body, /S01.*#1630.*已關.*登入頁還在/);
  const second = settled({ id: 'S02', content: '另一件', gaps: [{ ticket: 1631, what: '乙' }] });
  assert.equal(await daily([settled(), second], comments), 1);
  assert.equal(comments[900].length, 1);
  assert.match(comments[900][0].body, /S02.*#1631.*不存在/);
  assert.equal(await daily([settled()], comments, { 561: source, 1630: open }), 0);
  assert.equal(comments[900].length, 1);
  assert.match(comments[900][0].body, /已恢復/);
  assert.doesNotMatch(comments[900][0].body, /S02/);
});

test('沒檢查到的也要留言', async () => {
  const comments = {};
  const github = fakeGithub({ comments });
  const flaky = async (path, payload, method) => {
    if (/^issues\/\d+$/.test(path)) throw Object.assign(new Error('x'), { status: 502 });
    return github(path, payload, method);
  };
  const code = await run({ required: [], raw: JSON.stringify(register(settled())), tickets: true, report: true, fetchJson: flaky, log: () => {} });
  assert.equal(code, 2);
  assert.match(comments[900][0].body, /S01.*沒有檢查.*502/);
});

test('表壞到讀不出來也留言', async () => {
  const comments = {};
  assert.equal(await daily([], comments, {}, '{'), 1);
  assert.match(comments[1723][0].body, /JSON/);
});

test('別人貼的記號不能被當成排程的留言', async () => {
  const forged = { 900: [{ body: '<!-- decision-register-report -->\n沒事', user: { login: 'someone' } }] };
  await daily([settled()], forged);
  assert.equal(forged[900].length, 2);
  assert.equal(forged[900][0].body, '<!-- decision-register-report -->\n沒事');
});

test('排程自己留的言不能當成原話的出處', async () => {
  const comments = { 561: [{ id: 7, body: `<!-- decision-register-report -->\n${source.body}`, user: { login: BOT } }] };
  const item = settled({ sources: ['#561 comment 7'], quotes: [quote({ source: '#561 comment 7' })] });
  assert.match(await tickets([item], { issues: { 1630: open }, comments }), /S01.*找不到/);
});

test('沒有失敗過也留一則，寫通過和時間；再跑一次還是通過，不寫已恢復', async () => {
  const comments = {};
  for (let i = 0; i < 2; i += 1) assert.equal(await daily([settled()], comments, { 561: source, 1630: open }), 0);
  assert.equal(comments[900].length, 1);
  assert.match(comments[900][0].body, /狀態：通過（\d{4}-\d{2}-\d{2}/);
});

test('開始查之前先把舊的通過改成檢查中，再查票', async () => {
  const comments = {};
  await daily([settled()], comments, { 561: source, 1630: open });
  const seen = [];
  const github = fakeGithub({ issues: { 561: source, 1630: open }, comments });
  const spy = (at, payload, method) => {
    if (at === 'issues/1630') seen.push(comments[900][0].body);
    return github(at, payload, method);
  };
  await run({ required: [], raw: JSON.stringify(register(settled())), tickets: true, report: true, fetchJson: spy, log: () => {} });
  assert.match(seen[0], /狀態：檢查中/);
  assert.doesNotMatch(seen[0], /狀態：(通過|已恢復)/);
});

test('送結果失敗：留言停在檢查中，結束碼 2，不告訴排程已回報；下次成功寫已恢復', async () => {
  const comments = {};
  await daily([settled()], comments, { 561: source, 1630: open });
  const github = fakeGithub({ issues: { 561: source, 1630: open }, comments });
  const broken = (at, payload, method) => {
    if (method === 'PATCH' && !payload.body.includes('檢查中')) throw Object.assign(new Error('x'), { status: 500 });
    return github(at, payload, method);
  };
  const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-')), 'output');
  fs.writeFileSync(output, '');
  const options = { required: [], raw: JSON.stringify(register(settled())), tickets: true, report: true, log: () => {}, output };
  assert.equal(await run({ ...options, fetchJson: broken }), 2);
  assert.match(comments[900][0].body, /狀態：檢查中/);
  assert.equal(fs.readFileSync(output, 'utf8'), '');
  assert.equal(await run({ ...options, fetchJson: github }), 0);
  assert.match(comments[900][0].body, /已恢復/);
  assert.equal(fs.readFileSync(output, 'utf8'), 'reported=true\n');
});

test('盤點清單固定：少任何一條就擋，第一次匯入也一樣', async () => {
  assert.equal(SEED_IDS.length, 70);
  assert.match(checkSeed(register(settled()), ['S01', 'S04']).join('\n'), /S04.*盤點清單/);
  const data = real().data;
  assert.deepEqual(checkSeed(data), []);
  for (const id of ['S04', 'S57', 'I13']) {
    const without = { ...data, items: data.items.filter((item) => item.id !== id) };
    const lines = [];
    // 不給 required，走指令實際用的清單；dev 上還沒有表（base.raw 是 null）
    assert.equal(await run({ raw: JSON.stringify(without), base: { raw: null }, log: (line) => lines.push(line) }), 1, id);
    assert.match(lines.join('\n'), new RegExp(`${id}.*盤點清單`));
  }
});

test('逐字要連空白與標點都一樣；轉寫可以不同', async () => {
  const github = (body) => ({ issues: { 561: { state: 'open', body }, 1630: open } });
  for (const body of ['不做進後台,他只在前台找房源', '不做進後台，他只在前台　找房源', '不做進後台，\n他只在前台找房源']) {
    assert.match(await tickets([settled()], github(body)), /S01.*空白或標點/, body);
    assert.equal(await tickets([settled({ quotes: [quote({ level: '轉寫' })] })], github(body)), '', body);
  }
  assert.equal(await tickets([settled({ quotes: [quote({ text: '第一行\n第二行很長' })] })], github('第一行\r\n第二行很長')), '');
});

test('出處不得指到 PR 留言', async () => {
  assert.match(problems(settled({ sources: ['PR 1724 comment 1'], quotes: [quote({ source: 'PR 1724 comment 1' })] })), /S01.*PR 留言/);
  assert.match(problems(done({ evidence: ['AGENTS.md', 'PR 9 comment 1'] })), /S01.*PR 留言/);
  const comments = { 700: [{ id: 42, body: source.body }] };
  const item = settled({ sources: ['#700 comment 42'], quotes: [quote({ source: '#700 comment 42' })] });
  assert.match(await tickets([item], { issues: { 700: { ...open, pull_request: {} }, 1630: open }, comments }), /S01.*PR 留言/);
});

test('已做到要寫使用者怎麼走到；沒驗到要綁去驗的票', () => {
  assert.match(problems(done({ reach: undefined })), /S01.*怎麼走到/);
  assert.match(problems(settled({ status: '沒驗到', gaps: [], unverified: '畫面沒走' })), /S01.*沒寫缺口/);
  assert.deepEqual(checkRegister(register(settled({ status: '沒驗到', unverified: '畫面沒走' }))), []);
});

test('結束碼：有問題 1，沒問題 0，基準比對不到 2', async () => {
  const quiet = () => {};
  const raw = JSON.stringify(register());
  const more = JSON.stringify(register(settled(), inferred(), done({ id: 'S02', content: '舊' })));
  assert.equal(await run({ required: [], raw, base: { raw }, log: quiet }), 0);
  assert.equal(await run({ required: [], raw: JSON.stringify(register(settled({ gaps: [] }))), log: quiet }), 1);
  assert.equal(await run({ required: [], raw, base: { raw: more }, log: quiet }), 1);
  assert.equal(await run({ required: [], raw, base: { error: '沒有 origin/dev' }, log: quiet }), 2);
  assert.equal(await run({ required: [], raw: '{', log: quiet }), 1);
});

// 現役的表與設定
const real = () => parseRegister(read('docs/decisions/register.json'));
const byId = (id) => real().data.items.find((item) => item.id === id);

test('現役的對照表通過離線檢查，盤點的條目都在', () => {
  const { data, problems: parse } = real();
  assert.deepEqual(parse, []);
  assert.deepEqual(checkRegister(data), []);
  assert.ok(data.items.filter((item) => item.id.startsWith('S')).length >= 41);
  assert.ok(data.items.filter((item) => item.id.startsWith('I')).length >= 10);
});

test('現役的對照表和 dev 上的版本比對', (t) => {
  const before = readBase();
  if (before.error) {
    // CI 有完整歷史，比對不到就是壞了；本機沒抓 origin/dev 時明說沒檢查。
    assert.ok(!process.env.CI, before.error);
    return t.skip(before.error);
  }
  if (before.raw === null) return t.skip('dev 上還沒有對照表');
  assert.deepEqual(checkBaseline(real().data, parseRegister(before.raw).data), []);
});

test('盲審指出的條目：時區、轉寫、範圍與衝突', () => {
  assert.equal(byId('S15').quotes[0].date, '2026-12-25');
  assert.equal(byId('S15').quotes[0].level, '轉寫');
  assert.ok(byId('I11').related.includes('S15'));
  for (const id of ['S32', 'S33', 'S35', 'S36']) assert.ok(byId(id).quotes.every((q) => q.level === '轉寫'), id);
  assert.match(byId('S21').content, /自租.*書面同意/);
  assert.ok(byId('S38').related.includes('I04'));
  assert.notEqual(byId('I04').status, '已做到');
  assert.ok(byId('S41').quotes.some((q) => q.source.startsWith('#616')));
});

test('查票放在每日排程，不掛在 PR 上；排程沒跑起來也留言；AGENTS.md 指到對照表', () => {
  const workflow = read('.github/workflows/decision-register.yml');
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /decision-register\.mjs --tickets --report/);
  assert.match(workflow, /always\(\) && steps\.check\.outcome != 'success' && steps\.check\.outputs\.reported != 'true'/);
  assert.match(workflow, /timeout-minutes: 6\n\s+run: node scripts\/ci\/decision-register\.mjs/);
  assert.match(workflow, /issues: write/);
  assert.doesNotMatch(workflow, /pull_request:/);
  assert.match(read('AGENTS.md'), /docs\/decisions\/register\.json/);
  assert.match(read('AGENTS.md'), /先查台灣法規與租賃規定/);
  assert.match(read('docs/decisions/README.md'), /Potato 每天早上.*執行紀錄/);
});

/** 把排程裡補報那一步的腳本取出來，用假的 gh 實際跑。 */
function fallback(existingId) {
  const workflow = read('.github/workflows/decision-register.yml');
  const script = workflow.slice(workflow.lastIndexOf('run: |') + 'run: |\n'.length).replace(/^ {10}/gm, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-gh-'));
  const calls = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/bash\nif [[ "$*" == *--paginate* ]]; then printf '%s' '${existingId}'; else printf '%s\\n' "$*" >> '${calls}'; fi\n`, { mode: 0o755 });
  execFileSync('bash', ['-e', '-c', script], {
    env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', RUN_URL: 'https://example.invalid/run/1' },
  });
  return fs.readFileSync(calls, 'utf8');
}

test('排程沒跑完時的補報：有舊留言就改掉，沒有就新增，寫未解決與執行紀錄', () => {
  const patched = fallback('77');
  assert.match(patched, /-X PATCH repos\/o\/r\/issues\/comments\/77/);
  assert.match(patched, /狀態：未解決/);
  assert.match(patched, /example\.invalid\/run\/1/);
  assert.match(fallback(''), /-X POST repos\/o\/r\/issues\/1723\/comments/);
});

test('這次退回改過的條目', () => {
  assert.equal(byId('S53').status, '做了一部分');
  for (const id of ['S13', 'S51', 'S52']) assert.equal(byId(id).status, '沒驗到', id);
  for (const id of ['S16', 'S17', 'S55', 'S56']) assert.ok(byId(id).quotes.some((q) => q.source === '#1723 comment 8142203647'), id);
  assert.ok(byId('S56').quotes[0].text.includes('都不要再問我'));
  const sources = real().data.items.flatMap((item) => [...item.sources, ...(item.evidence ?? [])]);
  assert.deepEqual(sources.filter((at) => /^PR \d+ comment/.test(at)), []);
});

test('第三次盲審退回改過的條目', () => {
  const tickets = (id) => byId(id).gaps.map((gap) => gap.ticket);
  // S22：催告的法定例外與界線寫清楚，有票；主控定的界線不得寫成原話
  assert.equal(byId('S22').status, '做了一部分');
  assert.match(byId('S22').note, /第 12 條第 1 項.*屋裡還有人住就不解除.*主控定/);
  assert.ok(tickets('S22').includes(1736));
  assert.equal(byId('I13').kind, '主控解讀');
  // S18：原話與整理出的五種業務分開
  assert.doesNotMatch(byId('S18').content, /五種/);
  assert.equal(byId('S57').kind, '轉述');
  // 規格沒有驗收條件，缺口指到實作票；I08 講的就是那五份規格，除外
  const specs = [461, 1478, 1553, 1554, 1584, 1585, 1586, 1587, 1588];
  const onSpec = real().data.items.filter((item) => item.id !== 'I08' && (item.gaps ?? []).some((gap) => specs.includes(gap.ticket)));
  assert.deepEqual(onSpec.map((item) => item.id), []);
});
