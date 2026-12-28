// 每張 PR 要寫出碰到已定事項對照表的哪幾條（#1766）。
// 前半用假資料故意弄錯；中間在暫存的 git repo 放現役的表，實際跑一張承租人登入的反例；最後檢查目前這張 PR。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addedLines, checkCitations, inspect, requiredItems, versionOf } from './decision-citation.mjs';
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
const problems = (check, over = {}) => checkCitations({ check, register, changeId: 'NEW', baseChangeId: 'OLD', ...over }).join('\n');

test('引用的版本是現在的、寫了怎麼守住，通過；其他分類不必交代', () => {
  assert.equal(problems({ touched: [cite(login)] }), '');
  assert.equal(problems({ touched: [cite(login), cite(money)] }), '');
});

test('沒有碰到任何一條：只要列出查過的分類，不必寫理由', () => {
  assert.equal(problems({ touched: [], checked_groups: ['角色', '錢'] }), '');
  assert.match(problems({ touched: [] }), /checked_groups 列出查過哪些分類（角色、錢）/);
  assert.match(problems({ touched: [], checked_groups: ['外觀'] }), /分類「外觀」不在表上/);
});

test('沒有寫、或還是上一張 PR 的交件檔，擋下', () => {
  assert.match(problems(undefined), /沒有 decision_check/);
  assert.match(problems({}), /沒有 decision_check/);
  assert.match(problems({ touched: [], checked_groups: ['角色'] }, { baseChangeId: 'NEW' }), /上一張 PR/);
});

test('編號不存在、已作廢、重複，擋下', () => {
  assert.match(problems({ touched: [cite(login, { id: 'S99' })] }), /S99：表上沒有這一條/);
  assert.match(problems({ touched: [cite(gone)] }), /S03：已作廢.*被 S02 取代/);
  assert.match(problems({ touched: [cite(login), cite(login)] }), /S01：重複引用/);
  assert.match(problems({ touched: [null] }), /沒寫編號/);
});

test('引用的內容或版本和表上現在的不同，擋下；只改缺口與證據不算換版本', () => {
  const at = (entry, items) => problems({ touched: [entry] }, { register: { items } });
  const old = cite(login);
  for (const change of [{ content: '承租人可以進後台' }, { note: '另有例外' }, { status: '已做到' }, { related: ['S02'] }]) {
    assert.match(at(old, [{ ...login, ...change }, money]), /S01：引用的不是表上現在的版本/, JSON.stringify(change));
  }
  assert.equal(at(old, [{ ...login, gaps: [], evidence: ['AGENTS.md'] }, money]), '');
  assert.match(problems({ touched: [cite(login, { content: '承租人不登入' })] }), /S01：引用的不是/);
});

test('怎麼守住：空的、太短、照抄條目、照抄以前的 PR，擋下', () => {
  const how = (value, over) => problems({ touched: [cite(login, { how: value })] }, over);
  assert.match(how(''), /S01：how/);
  assert.match(how('有守住'), /S01：how/);
  assert.match(problems({ touched: [cite({ ...money, content: '平台完全不經手任何錢' }, { how: '平台完全不經手任何錢' })] }, { register: { items: [{ ...money, content: '平台完全不經手任何錢' }] } }), /只是照抄/);
  assert.match(how('上一張寫過的守住方式', { oldReasons: new Set(['上一張寫過的守住方式']) }), /和以前的 PR 一字不差/);
});

const ids = (over) => [...requiredItems({ register, baseRegister: register, ...over }).keys()];
const adds = (file, line) => ids({ added: [{ file, line }] });

test('程式看得出來的條目：議題、路徑、同一句的字、交件檔的說明、改了決定', () => {
  assert.deepEqual(ids({}), []);
  assert.deepEqual(ids({ issue: 1630 }), ['S01']);
  assert.deepEqual(adds('src/app/tenant/login/page.tsx', 'export {};'), ['S01']);
  assert.deepEqual(adds('docs/adr/0200-x.md', '承租人用 Email 登入。'), ['S01']);
  assert.deepEqual(ids({ describes: ['新增承租人登入'] }), ['S01']);
  assert.deepEqual(ids({ register: { items: [login, { ...money, note: '補充' }, gone] } }), ['S02']);
  // 在同一張 PR 把線索與缺口拿掉，照樣要引用
  const stripped = { items: [{ ...login, triggers: undefined, gaps: [] }, money, gone] };
  assert.match(requiredItems({ register: stripped, baseRegister: register, added: [{ file: 'src/app/tenant/a.tsx', line: 'x' }] }).get('S01'), /src\/app\/tenant/);
  const required = requiredItems({ register, issue: 1630 });
  assert.match(problems({ touched: [], checked_groups: ['角色'] }, { required }), /S01「承租人不進後台」：沒有引用，但 交接議題 #1630/);
});

test('不算碰到：否定句、不在同一句、註解、測試、無關文件、只改進度', () => {
  for (const line of ['承租人不能登入', '承租人改用免登入連結', '承租人看合約。業者登入後台', '拿掉承租人登入']) assert.deepEqual(adds('GLOSSARY.md', line), [], line);
  assert.deepEqual(adds('GLOSSARY.md', '承租人登入不動產平台'), ['S01']);
  for (const line of ['// 承租人登入', ' * 承租人登入', '-- 承租人登入']) assert.deepEqual(adds('src/a.ts', line), [], line);
  for (const file of ['src/a.test.ts', 'src/lib/x/login-suite.ts', 'src/lib/x/test-kit.ts', 'e2e/a.e2e.ts', 'scripts/ci/a.mjs', 'docs/research/a.md', 'changes/current/a.json', 'docs/decisions/README.md']) {
    assert.deepEqual(adds(file, '承租人登入'), [], file);
  }
  assert.deepEqual(adds('src/app/tenant/page.test.tsx', 'x'), []);
  assert.deepEqual(ids({ register: { items: [{ ...login, gaps: [], evidence: ['AGENTS.md'], triggers: { words: [['承租人', '帳號']] } }, money, gone] } }), []);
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
  const env = { ...process.env };
  for (const key of ['GITHUB_EVENT_PATH', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'DECISION_BASE']) delete env[key];
  const clock = { at: '2026-01-01T00:00:00Z' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: { ...env, GIT_AUTHOR_DATE: clock.at, GIT_COMMITTER_DATE: clock.at }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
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
  /** opened 是 GitHub 事件裡的開 PR 時間；不給就是在本機執行。 */
  const run = (opened) => {
    const event = path.join(dir, '.git', 'event.json');
    fs.writeFileSync(event, JSON.stringify({ pull_request: { created_at: opened } }));
    const out = spawnSync(process.execPath, ['scripts/ci/decision-citation.mjs'], { cwd: dir, env: { ...env, ...(opened ? { GITHUB_EVENT_PATH: event } : {}) }, encoding: 'utf8' });
    return { code: out.status, out: out.stdout + out.stderr };
  };
  const { items } = JSON.parse(read('docs/decisions/register.json'));
  const declare = ({ title, summary, touched = [], changeId = 'THIS' }) => {
    write('changes/current/change-meta.json', { change_id: changeId, title, mode: 'major', handoff_issue: 99999 });
    write('changes/current/gate2-spec-knowledge.json', {
      spec_summary: summary,
      decision_check: { touched: touched.map((id) => cite(items.find((one) => one.id === id))), checked_groups: [...new Set(items.map((one) => one.group))] },
    });
  };
  return { git, write, commit, gate, toDev, run, declare, clock };
}

test('反例：新增承租人登入，卻宣稱沒有碰到任何一條，失敗並指出 S04', () => {
  const pr = sandbox();
  pr.write('src/app/tenant/login/page.tsx', 'export default function Page() {\n  return <h1>承租人登入</h1>;\n}\n');
  pr.declare({ title: '承租人登入頁', summary: '承租人用 Email 與密碼登入後台看合約' });
  pr.commit('反例');
  const { code, out } = pr.run();
  assert.equal(code, 1, out);
  assert.match(out, /S04「承租人不進後台」：沒有引用，但 src\/app\/tenant\/login\/page\.tsx 有新增的內容/);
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

test('只換 change_id、照抄以前 PR 的宣告，擋下；改寫過就放行', () => {
  const pr = sandbox();
  pr.write('src/a.ts', 'export {};\n');
  pr.declare({ title: '前一張', summary: '改登錄表單', touched: ['S14'], changeId: 'FIRST' });
  pr.commit('前一張');
  pr.toDev();
  pr.declare({ title: '中間一張', summary: '改別的', changeId: 'SECOND' });
  pr.commit('中間一張');
  pr.toDev();
  pr.declare({ title: '這一張', summary: '改登錄表單', touched: ['S14'], changeId: 'THIRD' });
  pr.commit('照抄');
  const copied = pr.run();
  assert.equal(copied.code, 1, copied.out);
  assert.match(copied.out, /S14：how 和以前的 PR 一字不差/);
});

test('關卡併入之前就開著的 PR 只提醒、不擋；併入之後才開的照常檢查', () => {
  const repo = sandbox({ gateOnDev: false });
  repo.write('src/app/tenant/login/page.tsx', '<h1>承租人登入</h1>\n');
  repo.commit('舊 PR 的改動');
  repo.git('checkout', '-q', 'dev');
  repo.clock.at = '2026-01-03T00:00:00Z';
  repo.gate();
  repo.commit('關卡併入 dev');
  repo.toDev();
  repo.clock.at = '2026-01-05T00:00:00Z';
  repo.git('checkout', '-q', '--detach', 'dev');
  repo.git('merge', '-q', '--no-ff', '-m', 'CI 的合併版本', 'pr');
  // 編號不看，只看開 PR 的時間：關卡這張 PR 之後、併入之前才開的也算
  const before = repo.run('2026-01-02T23:59:59Z');
  assert.equal(before.code, 0, before.out);
  assert.match(before.out, /只提醒，不擋[\s\S]*S04/);
  assert.equal(repo.run('2026-01-03T00:00:01Z').code, 1);
  // 分支自己併入新的 dev 之後，仍然只提醒；本機沒有開 PR 的時間，看最早的 commit
  repo.git('checkout', '-q', 'pr');
  repo.git('merge', '-q', '--no-edit', 'dev');
  assert.equal(repo.run('2026-01-02T00:00:00Z').code, 0);
  assert.equal(repo.run().code, 0);
  repo.git('checkout', '-q', '-b', 'later', 'dev');
  repo.write('src/a.ts', 'export {};\n');
  repo.commit('之後才開的');
  assert.equal(repo.run().code, 1);
});

test('範本有要填的欄位，說明寫了擋得住與擋不住的', () => {
  for (const name of ['gate2-spec-knowledge', 'short-card']) {
    const check = JSON.parse(read(`changes/templates/${name}.json`)).decision_check;
    assert.deepEqual([Object.keys(check.touched[0]), check.checked_groups], [['id', 'content', 'version', 'how'], []]);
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
  if (result.reminder) return t.skip([result.reminder, ...result.problems].join('；'));
  assert.deepEqual(result.problems, [], '用 node scripts/ci/decision-citation.mjs --draft 印出要填的樣子，寫法見 docs/decisions/README.md');
});
