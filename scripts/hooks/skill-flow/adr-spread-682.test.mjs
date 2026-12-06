// #682 的測試：S2-06 決策紀錄變更後，列出引用它的規格與票並逐一處理。
// 接縫：runCheck 加 createSpreadCheck（檢查入口）、adr-spread.mjs 的 main（列出指令）、checkpoint-gate.mjs（閘門入口）。
// GitHub 查詢一律注入假的結果，不連線。閘門入口的案例用假的 gh 執行檔。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main as listMain } from './adr-spread.mjs';
import { changedAdrIds, checkSpreadList, mentionsAdr, referencingIssues } from './adr-spread-lib.mjs';
import { createSpreadCheck } from './adr-spread-checks.mjs';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { decisionLogPath } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-06': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-06': { status: 'log-only' } } };

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-682-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const bash = (command) => ({ session_id: 's682', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });

const ADR_FILE = { path: 'docs/adr/0009-design-tokens.md', status: 'modified' };
const OTHER_FILE = { path: 'src/app/page.tsx', status: 'modified' };
const ISSUES = [
  { number: 700, title: 'S3-01 色彩改用新 token', state: 'OPEN', body: '依據的決定：ADR-0009' },
  { number: 701, title: 'Spec：後台色彩', state: 'CLOSED', body: '依據的決定：#650、ADR-0009' },
  { number: 702, title: '已結案的一般票', state: 'CLOSED', body: '依據的決定：ADR-0009' },
  { number: 703, title: '無關的票', state: 'OPEN', body: '依據的決定：ADR-0101' },
  { number: 704, title: '本文提到 ADR 0009 的票', state: 'OPEN', body: '見 ADR 0009 第二點' },
];
const prWith = (body, files = [ADR_FILE, OTHER_FILE]) => ({ number: 900, body, files });
const make = (pr, { issues = ISSUES, onIssues } = {}) =>
  createSpreadCheck({
    fetchPr: async () => pr,
    fetchIssues: async (id) => {
      onIssues?.(id);
      return issues;
    },
  });
const run = (pr, { map = mapBlock, command = 'gh pr merge 900 --merge', ...rest } = {}) => {
  const { env } = setup();
  return runCheck(make(pr, rest), bash(command), map, { env });
};

const FULL = [
  '## 摘要',
  '改了 ADR-0009',
  '## 擴散清單',
  '- #700 S3-01 色彩改用新 token：已改',
  '- #701 Spec：後台色彩：不受影響：這份規格只引用 ADR-0009 的命名，沒有用到被改的那一節',
  '- #704 本文提到 ADR 0009 的票：已改',
  '## 測試',
].join('\n');

// ---------- 會被擋下的案例（先寫） ----------
test('S2-06 驗收條件 5（假操作，無真實案例）：改到 ADR、PR 本文沒有擴散清單的合併，擋下並寫出缺哪一項與怎麼補', async () => {
  const r = await run(prWith('## 摘要\n改了 ADR-0009'));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-spread-list');
  assert.match(r.message, /ADR-0009/);
  assert.match(r.message, /擴散清單/);
  assert.match(r.message, /adr-spread\.mjs --pr 900/);
  assert.match(r.message, /已改/);
});

test('S2-06 驗收條件 3（假操作）：清單漏了一項引用的票，擋下並指出漏的票號', async () => {
  const body = FULL.replace('- #704 本文提到 ADR 0009 的票：已改\n', '');
  const r = await run(prWith(body));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'item-missing');
  assert.match(r.message, /#704/);
});

test('S2-06 驗收條件 2（假操作）：有一項沒有處理結果，擋下', async () => {
  const r = await run(prWith(FULL.replace('#700 S3-01 色彩改用新 token：已改', '#700 S3-01 色彩改用新 token：待確認')));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'item-no-result');
  assert.match(r.message, /#700/);
});

test('S2-06 驗收條件 2（假操作）：寫「不受影響」但沒有理由，擋下', async () => {
  const r = await run(prWith(FULL.replace(/不受影響：這份規格.*$/m, '不受影響')));
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'unaffected-no-reason');
  assert.match(r.message, /#701/);
});

test('S2-06（假操作）：範本的「待填」沒有改掉就合併，擋下', async () => {
  const r = await run(prWith('## 擴散清單\n- #700 S3-01：待填（已改，或「不受影響：理由」）\n'));
  assert.equal(r.action, 'block');
});

test('S2-06（假操作）：合併 API 也查', async () => {
  const r = await run(prWith('沒有清單'), { command: 'gh api -X PUT repos/champagne5722/rent-poc/pulls/900/merge' });
  assert.equal(r.action, 'block');
});

// ---------- 照規則做而放行的案例 ----------
test('S2-06 驗收條件 7：照規則做（每一項都有處理結果）放行', async () => {
  const r = await run(prWith(FULL));
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'spread-ok');
});

test('S2-06：沒有票引用這份 ADR 時，擴散清單寫「沒有」放行', async () => {
  const r = await run(prWith('## 擴散清單\n沒有引用這份決策紀錄的規格與開著的票。'), { issues: [] });
  assert.equal(r.action, 'allow');
});

test('S2-06：已關的一般票與無關的票不必列', async () => {
  const body = ['## 擴散清單', '- #700 x：已改', '- #701 y：已改', '- #704 z：已改'].join('\n');
  assert.equal((await run(prWith(body))).action, 'allow');
});

test('S2-06：沒有改到 ADR 的合併放行，也不查票', async () => {
  let queried = 0;
  const r = await run(prWith('沒有清單', [OTHER_FILE, { path: 'docs/adr/README.md', status: 'modified' }]), { onIssues: () => (queried += 1) });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'no-adr-change');
  assert.equal(queried, 0);
});

test('S2-06：新增 ADR（還沒有人引用）不要求擴散清單', async () => {
  const r = await run(prWith('沒有清單', [{ path: 'docs/adr/0102-new.md', status: 'added' }]));
  assert.equal(r.action, 'allow');
});

test('S2-06：不是合併的指令放行，不查 GitHub', async () => {
  const { env } = setup();
  const check = createSpreadCheck({
    fetchPr: async () => {
      throw new Error('不該被呼叫');
    },
  });
  for (const cmd of ['git status', 'gh pr view 900', 'gh pr merge 900 --disable-auto', 'echo "gh pr merge 900"']) {
    const r = await runCheck(check, bash(cmd), mapBlock, { env });
    assert.equal(r.action, 'allow', cmd);
  }
});

// ---------- 查不到、狀態、紀錄 ----------
test('S2-06 驗收條件 8：查不到 GitHub 時放行並留 github-unavailable', async () => {
  const { dir, env } = setup();
  const check = createSpreadCheck({
    fetchPr: async () => {
      throw new GithubUnavailable();
    },
  });
  const r = await runCheck(check, bash('gh pr merge 900'), mapBlock, { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(readJsonl(decisionLogPath(dir, 's682'))[0].reason, 'github-unavailable');
});

test('S2-06 驗收條件 9：狀態是 log-only 時，同樣的合併放行並留 warn 紀錄', async () => {
  const { dir, env } = setup();
  const r = await runCheck(make(prWith('沒有清單')), bash('gh pr merge 900'), mapLog, { env });
  assert.equal(r.action, 'warn');
  const recs = readJsonl(decisionLogPath(dir, 's682'));
  assert.equal(recs[0].check, 'S2-06');
  assert.equal(recs[0].status, 'log-only');
});

test('S2-06：紀錄不含 PR 本文與指令全文', async () => {
  const { dir, env } = setup();
  await runCheck(make(prWith('秘密本文')), bash('gh pr merge 900 # 秘密備註'), mapBlock, { env });
  const raw = fs.readFileSync(decisionLogPath(dir, 's682'), 'utf8');
  assert.ok(!raw.includes('秘密'));
});

test('S2-06 取自 PR #641：只改檔案路徑的 ADR 變更沒有清單擋下，每項寫「不受影響：只改檔案路徑」放行', async () => {
  assert.equal((await run(prWith('Closes #628\n指標改指 docs/research/'))).action, 'block');
  const body = ['## 擴散清單', '- #700 x：不受影響：只改檔案路徑', '- #701 y：不受影響：只改檔案路徑', '- #704 z：不受影響：只改檔案路徑'].join('\n');
  assert.equal((await run(prWith(body))).action, 'allow');
});

// ---------- 純函式 ----------
test('changedAdrIds：只算修改與改名的 ADR，新增與非 ADR 檔不算', () => {
  assert.deepEqual(changedAdrIds([ADR_FILE, OTHER_FILE, { path: 'docs/adr/0102-n.md', status: 'added' }, { path: 'docs/adr/0101-b.md', status: 'renamed', previous_filename: 'docs/adr/0101-a.md' }]), ['0009', '0101']);
});

test('mentionsAdr：ADR-0100 不算 ADR-0010', () => {
  assert.equal(mentionsAdr('ADR-0100', '0010'), false);
  assert.equal(mentionsAdr('ADR-0010', '0010'), true);
  assert.equal(mentionsAdr('ADR-10', '0010'), true);
});

test('referencingIssues：開著的票全列，已關的只列規格', () => {
  assert.deepEqual(referencingIssues(ISSUES, '0009').map((i) => i.number), [700, 701, 704]);
});

test('checkSpreadList：標題層級與粗體標題都認得，清單到下一個標題為止', () => {
  assert.equal(checkSpreadList('### **擴散清單**\n- #1：已改\n## 其他\n- #2 沒列在這', [{ number: 1 }]).ok, true);
  assert.equal(checkSpreadList('### 擴散清單\n- #1：已改\n## 其他\n- #2：已改', [{ number: 1 }, { number: 2 }]).reason, 'item-missing');
});

// ---------- 列出的指令 ----------
test('S2-06 驗收條件 1：指令列出引用這份 ADR 的規格與開著的票，輸出是擴散清單的範本', async () => {
  let out = '';
  const code = await listMain(['--pr', '900'], { fetchPr: async () => prWith('x'), fetchIssues: async () => ISSUES, write: (s) => (out += s) });
  assert.equal(code, 0);
  assert.match(out, /## 擴散清單/);
  for (const n of [700, 701, 704]) assert.match(out, new RegExp(`#${n} `));
  assert.ok(!/#702 /.test(out) && !/#703 /.test(out));
});

test('S2-06：指令可以直接指定 ADR 編號，PR 沒改到 ADR 時說明不需要', async () => {
  let out = '';
  await listMain(['--adr', '9'], { fetchIssues: async () => ISSUES, write: (s) => (out += s) });
  assert.match(out, /#700 /);
  out = '';
  await listMain(['--pr', '1'], { fetchPr: async () => prWith('x', [OTHER_FILE]), fetchIssues: async () => ISSUES, write: (s) => (out += s) });
  assert.match(out, /不需要擴散清單/);
});

// ---------- 對照表 ----------
test('S2-06 第二段：對照表的狀態是 block', () => {
  assert.equal(REAL_MAP.checks['S2-06']?.status, 'block');
});

// ---------- 閘門入口（假的 gh） ----------
function fakeGh(dir, { body, files }) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const script = `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === 'pr' && a[1] === 'checks') console.log('[]');
else if (a[0] === 'pr' && a[1] === 'view') console.log(JSON.stringify({ number: 900, body: ${JSON.stringify(body)} }));
else if (a[0] === 'api') console.log(JSON.stringify([${JSON.stringify(files)}]));
else if (a[0] === 'issue' && a[1] === 'list') console.log(${JSON.stringify(JSON.stringify(ISSUES))});
else process.exit(1);
`;
  fs.writeFileSync(path.join(bin, 'gh'), script, { mode: 0o755 });
  return bin;
}
const gateExec = (dir, bin, mapFile, command) =>
  spawnSync(process.execPath, [path.join(here, 'checkpoint-gate.mjs')], {
    input: JSON.stringify({ ...bash(command), cwd: dir }),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, SKILL_FLOW_LOG_DIR: dir, SKILL_FLOW_MAP: mapFile },
  });

test('檢查點閘門：狀態 block 時，改到 ADR 而沒有擴散清單的合併以結束碼 2 擋下，有清單放行', () => {
  const { dir } = setup();
  const mapFile = path.join(dir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(mapBlock));
  const files = [{ filename: 'docs/adr/0009-design-tokens.md', status: 'modified' }];
  const blocked = gateExec(dir, fakeGh(dir, { body: '沒有清單', files }), mapFile, 'gh pr merge 900 --merge');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /擴散清單/);
  const ok = gateExec(dir, fakeGh(dir, { body: FULL, files }), mapFile, 'gh pr merge 900 --merge');
  assert.equal(ok.status, 0);
});
