// 每張 PR 要寫出碰到已定事項對照表的哪幾條（#1766）。
// 前半用假資料故意弄錯；中間在暫存的 git repo 放現役的表，實際跑一張承租人登入的反例；最後檢查目前這張 PR。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FIRST_PR, addedLines, checkCitations, inspect, requiredItems, versionOf } from './decision-citation.mjs';
import { checkRegister } from './decision-register.mjs';

const REPO = new URL('../..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, REPO), 'utf8');
const item = (id, group, content, over = {}) => ({ id, group, content, kind: '轉述', date: '2026-12-01', status: '照舊', sources: ['#1'], ...over });
const login = item('S01', '角色', '承租人不進後台', {
  status: '已定還沒做',
  gaps: [{ ticket: 1630, what: '登入頁還在' }],
  triggers: { paths: ['src/app/tenant/'], words: [['承租人', '登入']] },
});
const money = item('S02', '錢', '平台不經手錢');
const gone = item('S03', '錢', '舊的收款規則', { status: '作廢', note: '被 S02 取代' });
const register = { items: [login, money, gone] };
const cite = (of, over = {}) => ({ id: of.id, content: of.content, version: versionOf(of), how: `這張只改說明，${of.content}照舊`, ...over });
const skip = (group) => ({ group, why: `讀過${group}的每一條，這張只改腳本` });
const problems = (check, over = {}) => checkCitations({ check, register, changeId: 'NEW', baseChangeId: 'OLD', ...over }).join('\n');

test('引用與查過的分類都寫了、版本是現在的，通過', () => {
  assert.equal(problems({ touched: [cite(login)], not_touched: [skip('錢')] }), '');
  assert.equal(problems({ touched: [], not_touched: [skip('角色'), skip('錢')] }), '');
});

test('沒有寫、或還是上一張 PR 的交件檔，擋下', () => {
  assert.match(problems(undefined), /沒有 decision_check/);
  assert.match(problems({ touched: [] }), /沒有 decision_check/);
  assert.match(problems({ touched: [], not_touched: [skip('角色'), skip('錢')] }, { baseChangeId: 'NEW' }), /上一張 PR/);
});

test('編號不存在、已作廢、重複，擋下', () => {
  const rest = [skip('角色'), skip('錢')];
  assert.match(problems({ touched: [cite(login, { id: 'S99' })], not_touched: rest }), /S99：表上沒有這一條/);
  assert.match(problems({ touched: [cite(gone)], not_touched: rest }), /S03：已作廢.*被 S02 取代/);
  assert.match(problems({ touched: [cite(login), cite(login)], not_touched: [skip('錢')] }), /S01：重複引用/);
  assert.match(problems({ touched: [null], not_touched: rest }), /沒寫編號/);
});

test('引用的內容或版本和表上現在的不同，擋下；只改缺口與證據不算換版本', () => {
  const at = (entry, items) => problems({ touched: [entry], not_touched: [skip('錢')] }, { register: { items } });
  const old = cite(login);
  for (const change of [{ content: '承租人可以進後台' }, { note: '另有例外' }, { status: '已做到' }, { related: ['S02'] }]) {
    assert.match(at(old, [{ ...login, ...change }, money]), /S01：引用的不是表上現在的版本/, JSON.stringify(change));
  }
  assert.equal(at(old, [{ ...login, gaps: [], evidence: ['AGENTS.md'] }, money]), '');
  assert.match(problems({ touched: [cite(login, { content: '承租人不登入' })], not_touched: [skip('錢')] }), /S01：引用的不是/);
});

test('怎麼守住、為什麼沒碰到：空的、太短、照抄、貼同一句，擋下', () => {
  const how = (value) => problems({ touched: [cite(login, { how: value })], not_touched: [skip('錢')] });
  assert.match(how(''), /S01：how/);
  assert.match(how('有守住'), /S01：how/);
  assert.match(problems({ touched: [cite({ ...login, content: login.content }, { how: login.content })], not_touched: [skip('錢')] }), /只是照抄/);
  const same = '這張 PR 和這個分類沒有關係';
  assert.match(problems({ touched: [], not_touched: [{ group: '角色', why: same }, { group: '錢', why: same }] }), /一字不差/);
});

test('每個分類都要交代：漏一個、寫了不存在的、已引用又說沒碰到，擋下', () => {
  assert.match(problems({ touched: [], not_touched: [skip('角色')] }), /分類「錢」沒有交代/);
  assert.match(problems({ touched: [cite(login)], not_touched: [] }), /分類「錢」沒有交代/);
  assert.match(problems({ touched: [cite(login)], not_touched: [skip('錢'), skip('外觀')] }), /分類「外觀」不在表上/);
  assert.match(problems({ touched: [cite(login)], not_touched: [skip('錢'), skip('角色')] }), /分類「角色」已經引用/);
});

test('程式看得出來的條目：議題、路徑、同一行的字、交件檔的說明、改表', () => {
  const ids = (over) => [...requiredItems({ register, baseRegister: register, ...over }).keys()];
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ issue: 1630 }), ['S01']);
  assert.deepEqual(ids({ files: ['src/app/tenant/login/page.tsx'] }), ['S01']);
  assert.deepEqual(ids({ added: [{ file: 'docs/spec.md', line: '承租人用 Email 登入' }] }), ['S01']);
  assert.deepEqual(ids({ added: [{ file: 'docs/spec.md', line: '承租人' }, { file: 'docs/spec.md', line: '登入' }] }), []);
  assert.deepEqual(ids({ added: [{ file: 'changes/current/x.json', line: '承租人登入不動' }] }), []);
  assert.deepEqual(ids({ describes: ['新增承租人登入'] }), ['S01']);
  assert.deepEqual(ids({ register: { items: [login, { ...money, note: '補充' }, gone] } }), ['S02']);
  // 在同一張 PR 把線索與缺口拿掉，照樣要引用
  const stripped = { items: [{ ...login, triggers: undefined, gaps: [] }, money, gone] };
  assert.match(requiredItems({ register: stripped, baseRegister: register, files: ['src/app/tenant/a.tsx'] }).get('S01'), /改到 src\/app\/tenant/);
  const required = requiredItems({ register, files: ['src/app/tenant/a.tsx'] });
  assert.match(problems({ touched: [], not_touched: [skip('角色'), skip('錢')] }, { required }), /S01「承租人不進後台」：沒有引用，但改到/);
});

test('讀 diff：檔頭不算內容，內容以 ++ 開頭也讀得到', () => {
  const diff = 'diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -0,0 +1,2 @@\n+甲\n+++ 乙\ndiff --git a/b.md b/b.md\n--- a/b.md\n+++ b/b.md\n@@ -1 +1 @@\n-舊\n+新';
  assert.deepEqual(addedLines(diff), [{ file: 'a.md', line: '甲' }, { file: 'a.md', line: '++ 乙' }, { file: 'b.md', line: '新' }]);
});

test('表上的線索寫壞，擋下', () => {
  const bad = (triggers) => checkRegister({ timezone: 'Asia/Taipei', report_issue: 1, items: [{ ...login, triggers }] }).join('\n');
  assert.doesNotMatch(bad(login.triggers), /triggers/);
  for (const triggers of [{}, [], { path: ['src/'] }, { words: ['承租人'] }, { words: [[]] }, { paths: [''] }]) assert.match(bad(triggers), /S01：triggers/, JSON.stringify(triggers));
});

/** 暫存 repo：dev 上有現役的表與檢查程式，另開分支放一張 PR。 */
function sandbox({ gateOnDev = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-citation-'));
  const env = { ...process.env, GITHUB_REF: '' };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'DECISION_BASE']) delete env[key];
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  };
  const commit = (message) => (git('add', '-A'), git('commit', '-qm', message));
  const gate = () => ['scripts/ci/decision-citation.mjs', 'scripts/ci/decision-register.mjs'].forEach((rel) => write(rel, read(rel)));
  const toDev = () => git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
  git('init', '-q', '-b', 'dev');
  write('docs/decisions/register.json', read('docs/decisions/register.json'));
  write('changes/current/change-meta.json', { change_id: 'LAST', title: '上一張', mode: 'major' });
  if (gateOnDev) gate();
  commit('dev');
  toDev();
  git('checkout', '-qb', 'pr');
  const run = (ref = '') => {
    const out = spawnSync(process.execPath, ['scripts/ci/decision-citation.mjs'], { cwd: dir, env: { ...env, GITHUB_REF: ref }, encoding: 'utf8' });
    return { code: out.status, out: out.stdout + out.stderr };
  };
  const declare = ({ title, summary, touched = [] }) => {
    const { items } = JSON.parse(read('docs/decisions/register.json'));
    const used = new Set(touched.map((id) => items.find((one) => one.id === id).group));
    write('changes/current/change-meta.json', { change_id: 'THIS', title, mode: 'major', handoff_issue: 99999 });
    write('changes/current/gate2-spec-knowledge.json', {
      spec_summary: summary,
      decision_check: {
        touched: touched.map((id) => cite(items.find((one) => one.id === id))),
        not_touched: [...new Set(items.map((one) => one.group))].filter((group) => !used.has(group)).map(skip),
      },
    });
  };
  return { git, write, commit, gate, toDev, run, declare };
}

test('反例：新增承租人登入，卻宣稱沒有碰到任何一條，失敗並指出 S04', () => {
  const pr = sandbox();
  pr.write('src/app/tenant/login/page.tsx', 'export default function Page() {\n  return <h1>承租人登入</h1>;\n}\n');
  pr.declare({ title: '承租人登入頁', summary: '承租人用 Email 與密碼登入後台看合約' });
  pr.commit('反例');
  const { code, out } = pr.run();
  assert.equal(code, 1, out);
  assert.match(out, /S04「承租人不進後台」：沒有引用，但改到 src\/app\/tenant\/login\/page\.tsx/);
  assert.match(out, /S06/);
});

test('擋不住：同一件事換說法、放別的路徑，宣稱沒碰到會放行', () => {
  const pr = sandbox();
  pr.write('src/app/resident/page.tsx', 'export default function Page() {\n  return <h1>住戶專區：輸入密碼查看合約</h1>;\n}\n');
  pr.declare({ title: '住戶專區', summary: '住在裡面的人輸入密碼後進系統看合約' });
  pr.commit('換說法');
  assert.equal(pr.run().code, 0);
});

test('擋不住：引用了 S04，「怎麼守住」寫的和做的相反，會放行', () => {
  const pr = sandbox();
  pr.write('src/app/tenant/login/page.tsx', '<h1>承租人登入</h1>\n');
  pr.declare({ title: '承租人登入頁', summary: '承租人登入後台', touched: ['S04', 'S05', 'S06'] });
  pr.commit('說謊');
  assert.equal(pr.run().code, 0);
});

test('關卡之前就開著的 PR：還沒併入新的 dev 只提醒，併入後或新開的 PR 照常檢查', () => {
  const merged = (body) => {
    const repo = sandbox({ gateOnDev: false });
    repo.write('src/a.ts', 'export {};\n');
    repo.commit('舊 PR 的改動');
    repo.git('checkout', '-q', 'dev');
    repo.gate();
    repo.commit('關卡併入 dev');
    repo.toDev();
    body?.(repo);
    repo.git('checkout', '-q', '--detach', 'dev');
    repo.git('merge', '-q', '--no-ff', '-m', 'CI 的合併版本', 'pr');
    return repo;
  };
  const old = merged();
  const before = old.run(`refs/pull/${FIRST_PR - 1}/merge`);
  assert.equal(before.code, 0, before.out);
  assert.match(before.out, /只提醒/);
  assert.equal(old.run(`refs/pull/${FIRST_PR}/merge`).code, 1);
  assert.equal(old.run().code, 1);
  const updated = merged((repo) => {
    repo.git('checkout', '-q', 'pr');
    repo.git('merge', '-q', '--no-edit', 'dev');
  });
  const after = updated.run(`refs/pull/${FIRST_PR - 1}/merge`);
  assert.equal(after.code, 1);
  assert.match(after.out, /沒有 decision_check/);
});

test('範本有要填的欄位，說明寫了擋得住與擋不住的', () => {
  for (const name of ['gate2-spec-knowledge', 'short-card']) {
    const check = JSON.parse(read(`changes/templates/${name}.json`)).decision_check;
    assert.deepEqual([Object.keys(check.touched[0]), Object.keys(check.not_touched[0])], [['id', 'content', 'version', 'how'], ['group', 'why']]);
  }
  assert.match(read('docs/decisions/README.md'), /### 擋不住的/);
  assert.match(read('AGENTS.md'), /decision-citation\.mjs --draft/);
});

test('這張 PR 寫出了碰到的已定事項', (t) => {
  const result = inspect();
  if (result.error) {
    assert.ok(!process.env.CI, result.error);
    return t.skip(result.error);
  }
  if (result.skipped) return t.skip(result.skipped);
  assert.deepEqual(result.problems, [], '用 node scripts/ci/decision-citation.mjs --draft 印出要填的樣子，寫法見 docs/decisions/README.md');
});
