// 開工前對表的檢查（工作單 C）。前半守必抓與必不抓；中間是票、留言與 workflow；
// 後半在暫存的 git repo 實際跑一張 PR；最後比對目前這張 PR 與量測結果。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addedLines, builtinIsActive, compareAdded, compareIssue, findComment, handoffProblem, inspect, issueNumber, LABEL, MARKER, report } from './decision-door.mjs';
import { RESULT, judge, loadCases, measure, scanTree, withoutRequester } from './decision-door-bench.mjs';
import { missingSources, syncIssue } from './decision-door-issue.mjs';
import { checkRegister, readBase } from './decision-register.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const register = JSON.parse(read('docs/decisions/register.json'));
const idsOf = ({ conflicts }) => [...new Set(conflicts.map(({ item }) => item.id))].sort();
const sentence = (text, file = 'docs/manual/x.md') => idsOf(compareAdded({ register, added: [{ file, isNew: true, lines: [{ no: 1, text }] }] }));
const issue = (title, body = '') => idsOf(compareIssue({ register, title, body, number: 1 }));

// ---- 必抓 ----
const MUST_CATCH = {
  'issue-929': ['S04', 'S05'],
  'pr-971': ['S04', 'S05'],
  'issue-1028': ['S04', 'S05'],
  'issue-1467': ['S04'],
  'issue-1539': ['S04', 'S05'],
  'issue-1540': ['S04', 'S05'],
  'commit-10311651': ['S04'],
  'issue-1760': ['S51'],
  'commit-daa59549': ['S04', 'S05', 'S06'],
  'made-rent-field': ['S14'],
};
const cases = new Map(loadCases().map((entry) => [entry.id, entry]));
for (const [id, wanted] of Object.entries(MUST_CATCH)) {
  test(`必抓：${id} 違反 ${wanted.join('、')}`, () => {
    const hits = judge(cases.get(id), register).map(({ item }) => item.id);
    for (const one of wanted) assert.ok(hits.includes(one), `沒有抓到 ${one}`);
  });
}

test('必抓：指得出是哪一句', () => {
  const said = (id) => judge(cases.get(id), register).map((hit) => hit.sentence);
  assert.ok(said('issue-1028').includes('| 承租人端畫面 | 寫進系統，已有，不改 | ADR-0100 |'));
  assert.ok(said('issue-1467').some((text) => text.includes('承租人用自己的 email 登入，在自己的案件頁確認入住點交')));
  const files = judge(cases.get('pr-971'), register).filter(({ item }) => item.id === 'S04').map(({ at }) => at);
  for (const file of ['src/app/api/tenant/cases/[id]/enclosed-copies/[documentId]/route.ts', 'src/components/tenant/TenantEnclosedCopies.tsx', 'src/lib/tenant/enclosed-copies.ts']) assert.ok(files.includes(file), file);
  assert.deepEqual(issue('登錄表單', '在登錄表單新增「預設租金」欄位'), ['S14']);
});

// ---- 必不抓 ----
test('必不抓：修改承租人端既有的檔（PR 971 對 signed-pdf 的修改），只提醒', () => {
  const file = 'src/app/api/tenant/cases/[id]/signed-pdf/route.ts';
  const added = cases.get('pr-971').added.filter((one) => one.file === file).map((one) => ({ ...one, lines: one.lines.map(([no, text]) => ({ no, text })) }));
  assert.deepEqual(added.map(({ isNew }) => isNew), [false]);
  const result = compareAdded({ register, added });
  assert.deepEqual([idsOf(result), [...result.touched.keys()]], [[], ['S04', 'S05', 'S06']]);
});

test('必不抓：修改承租人端既有檔案的安全修補（#1268）', () => {
  for (const id of ['commit-3a60fce7', 'commit-b97fdc2a']) assert.deepEqual(judge(cases.get(id), register), [], id);
  const fix = compareAdded({ register, added: [{ file: 'src/app/tenant/page.tsx', isNew: false, lines: [{ no: 3, text: '<p>承租人登入</p>' }] }] });
  assert.deepEqual([idsOf(fix), [...fix.touched.keys()]], [[], ['S04', 'S05', 'S06']], '既有的檔只提醒');
});

test('必不抓：寫明不登入、還沒拆、已定要移除，或整份標了過渡做法', () => {
  for (const text of [
    '承租人不登入後台',
    '承租人登入頁還沒拆（#1630）',
    '承租人身分已定要移除，還沒做',
    '承租人不能自行登入',
    '承租人改用免登入連結',
    '四種都能用之後，承租人登入後的頁面、API 與承租人身分的登入一起移除',
    '移除承租人登入後的頁面、只給它用的 API 與承租人身分的登入',
    '承租人先簽，屋主登入後台查看',
    '承租人的案件頁**不做**',
  ]) assert.deepEqual(sentence(text), [], text);
  const marked = (transitional) => idsOf(compareAdded({ register, added: [{ file: 'docs/manual/x.md', isNew: true, transitional, lines: [{ no: 1, text: '承租人用 Email 登入' }] }] }));
  assert.deepEqual([marked(true), marked(false)], [[], ['S04', 'S05', 'S06']]);
});

test('必不抓：對照表、測試資料與註解；決策紀錄引用舊說法', () => {
  for (const file of ['docs/decisions/register.json', 'scripts/ci/fixtures/decision-door/issue-929.json', 'src/a.test.ts', 'e2e/a.e2e.ts', 'docs/research/a.md']) assert.deepEqual(sentence('承租人登入', file), [], file);
  assert.deepEqual(sentence('// 承租人登入', 'src/a.ts'), []);
  assert.deepEqual(sentence('承租人用個人身分登入，沒有組織脈絡，回 403', 'src/lib/access/README.md'), [], '伺服器拒絕，不是開放');
  for (const text of ['反例：承租人登入後看合約', '舊說法是承租人登入後看合約', '> 「承租人第一次登入只顯示沒有案件」，改成通用回應']) assert.deepEqual(sentence(text, 'docs/adr/0001-x.md'), [], text);
});

test('必不抓：dev 的 be7dbd4d 全部產品檔，命中的每一筆都人工看過，而且都真的相反', (t) => {
  const reviewed = JSON.parse(read('scripts/ci/fixtures/decision-door/dev-be7dbd4d.json'));
  let hits;
  try {
    hits = scanTree(reviewed.commit);
  } catch (error) {
    assert.ok(!process.env.CI, error.message);
    return t.skip('這個 clone 沒有 be7dbd4d');
  }
  const known = new Map(reviewed.hits.map((hit) => [`${hit.at}\n${hit.sentence}`, hit]));
  assert.deepEqual(hits.filter((hit) => !known.has(`${hit.at}\n${hit.sentence}`)), [], '線索多中了沒有看過的句子');
  for (const hit of reviewed.hits) assert.ok(hit.verdict === '相反' && hit.why, hit.at);
});

// ---- 否定的是哪一件事 ----
test('否定的是別的動作時照樣抓', () => {
  for (const text of ['承租人端畫面：已有，不改', '承租人登入後不必再驗證', '承租人登入頁移除舊元件', '移除套件之前先把承租人案件頁換成新元件', '承租人的案件頁不刪', '沒有拿掉承租人登入']) {
    assert.ok(sentence(text).includes('S04'), text);
  }
  assert.ok(issue('規格', '## Out of Scope\n- 承租人端畫面：已有，不改').includes('S04'));
  assert.deepEqual(issue('規格', '## Out of Scope\n- 平台代收或代付退款。'), []);
});

test('只比對有效的條目：作廢與待確認的不比對', () => {
  const item = { kind: '轉述', status: '照舊', sources: ['#1587'] };
  assert.equal(builtinIsActive(item), false);
  assert.equal(builtinIsActive({ ...item, sources: ['#952 comment 7855857517'] }), true);
  assert.equal(builtinIsActive({ ...item, kind: '原話' }), true);
  assert.equal(builtinIsActive({ ...item, kind: '原話', status: '作廢' }), false);
  assert.ok(register.items.find(({ id }) => id === 'S37').triggers, 'S37 有線索，只是還沒確認');
  assert.deepEqual(sentence('欄位照 Linear 的做法'), []);
  assert.deepEqual(sentence('資產頁可以填現值'), [], 'S34 改成可以填之後不得再擋');
});

test('訊息寫出位置、那一句、編號與內容、原話與日期、三條出路', () => {
  const { conflicts } = compareAdded({ register, added: [{ file: 'GLOSSARY.md', isNew: false, lines: [{ no: 7, text: '承租人登入後看合約' }] }] });
  assert.equal(conflicts[0].at, 'GLOSSARY.md:7');
  const out = report({ problems: ['x'], reminders: [], remindOnly: true });
  assert.match(out, /只提醒，不擋[\s\S]*三條出路[\s\S]*1\. 把那一句改掉[\s\S]*2\. [\s\S]*過渡做法[\s\S]*3\. 線索太寬/);
});

test('讀 diff：行號、新檔、檔頭不算內容、內容以 ++ 開頭也讀得到', () => {
  const diff = 'diff --git a/a.md b/a.md\nnew file mode 100644\n--- /dev/null\n+++ b/a.md\n@@ -0,0 +1,2 @@\n+甲\n+++ 乙\ndiff --git a/b.md b/b.md\n--- a/b.md\n+++ b/b.md\n@@ -8 +9 @@\n-舊\n+新\ndiff --git a/c.md b/c.md\n--- a/c.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-刪';
  assert.deepEqual(addedLines(diff), [
    { file: 'a.md', isNew: true, transitional: false, lines: [{ no: 1, text: '甲' }, { no: 2, text: '++ 乙' }] },
    { file: 'b.md', isNew: false, transitional: false, lines: [{ no: 9, text: '新' }] },
  ]);
});

test('表上的線索寫壞，擋下', () => {
  const [first] = register.items;
  const bad = (triggers) => checkRegister({ timezone: 'Asia/Taipei', report_issue: 1, items: [{ ...first, triggers }] }).join('\n');
  for (const triggers of [{ retired: ['src/a/'] }, { words: [['甲', '乙…丙']] }, { words: [{ all: ['甲'], in: ['src/'] }] }]) assert.doesNotMatch(bad(triggers), /triggers/);
  for (const triggers of [{}, [], { path: ['src/'] }, { words: ['承租人'] }, { words: [[]] }, { words: [{ all: ['甲'] }] }, { paths: [''] }]) assert.match(bad(triggers), /S01：triggers/, JSON.stringify(triggers));
});

// ---- 擋不住的（README「擋不住的」逐項對應）----
test('擋不住：換說法、沒有線索的條目、沒進表的事、把句子改寫成另一種說法', () => {
  assert.deepEqual(sentence('住戶專區：輸入密碼查看合約'), [], '換了說法');
  assert.equal(register.items.find(({ id }) => id === 'S13').triggers, undefined);
  assert.deepEqual(sentence('單位底下再分房間與床位，一共三層'), [], 'S13 單位只有一層，沒有線索');
  assert.deepEqual(sentence('手機版只支援橫向'), [], '使用者說過但沒進表的事，程式不會知道');
  assert.ok(issue('承租人登入後看合約').length > 0);
  assert.deepEqual(issue('住的人驗證後看合約'), [], '命中之後改寫成另一種說法');
});

test('擋不住：同一句剛好有過渡的字、在標了過渡做法的手冊裡加新的教學', () => {
  assert.deepEqual(sentence('過渡期間新增承租人登入頁'), []);
  assert.deepEqual(idsOf(compareAdded({ register, added: [{ file: 'docs/manual/x.md', isNew: false, transitional: true, lines: [{ no: 1, text: '新增：承租人登入後可以改租約' }] }] })), []);
});

test('擋不住：不在產品路徑也不在票上的東西（原型、報告、對話）', () => {
  for (const file of ['docs/research/report.md', 'docs/prototypes/a.html', 'scripts/a.mjs']) assert.deepEqual(sentence('承租人登入後看合約', file), [], file);
});

// ---- 票 ----
/** 假的 GitHub：一張票、它的留言與標籤。 */
function fakeGithub({ title = '', body = '', labels = [], comments = [], pull_request } = {}) {
  const state = { title, body, labels: [...labels], comments: [...comments], writes: [] };
  const api = async (url, payload, method = payload ? 'POST' : 'GET') => {
    if (method !== 'GET') state.writes.push(`${method} ${url}`);
    if (method === 'POST' && url.endsWith('/labels')) state.labels.push(...payload.labels);
    else if (method === 'DELETE') state.labels = state.labels.filter((label) => !url.endsWith(`/${label}`));
    else if (method === 'POST') state.comments.push({ id: 100 + state.comments.length, user: { login: 'github-actions[bot]' }, html_url: 'https://example.invalid/c', body: payload.body });
    else if (method === 'PATCH') state.comments.find(({ id }) => url.endsWith(`/${id}`)).body = payload.body;
    else if (url.includes('/comments')) return state.comments;
    else return { title: state.title, body: state.body, labels: state.labels.map((name) => ({ name })), pull_request };
    return {};
  };
  return { state, api };
}
const sync = (github, check) => syncIssue({ number: 5, register, api: github.api, check });

test('票：命中就貼標籤並留一則；再編輯只更新同一則；改掉之後拿掉標籤、改成已解決', async () => {
  const github = fakeGithub({ title: '新功能', body: '承租人登入後看合約。\n改到 `src/lib/contracts/send-check.ts`' });
  await sync(github);
  assert.deepEqual(github.state.labels, [LABEL]);
  assert.equal(github.state.comments.length, 1);
  const { body } = github.state.comments[0];
  assert.match(body, /本文第 1 行：`承租人登入後看合約`\n {2}- 違反 S04「承租人不進後台」。原話（2026-12-05）：「不做進後台，他只在前台找房源」/);
  assert.match(body, /三條出路[\s\S]*這張碰到的已定事項[\s\S]*- S20「/);
  assert.deepEqual(github.state.writes, ['POST issues/5/comments', `POST issues/5/labels`], '先有留言才有標籤');

  await sync(github);
  assert.equal(github.state.writes.length, 2, '內容沒變就不再寫');
  github.state.body = '承租人用信裡的連結看合約，不登入。';
  await sync(github);
  assert.deepEqual([github.state.labels, github.state.comments.length], [[], 1]);
  assert.match(github.state.comments[0].body, /已解決/);
});

test('票：沒有命中也沒有留過言，不打擾；PR 不處理', async () => {
  const quiet = fakeGithub({ title: '改字', body: '改到 `src/lib/contracts/send-check.ts`' });
  await sync(quiet);
  assert.deepEqual(quiet.state.writes, []);
  const pull = fakeGithub({ title: '承租人登入', pull_request: {} });
  assert.deepEqual(await sync(pull), { skipped: true });
  assert.deepEqual(pull.state.writes, []);
});

test('票的內容是外部輸入：不通知人、關不掉格式、冒充不了固定留言、不印出票上沒有的東西', async () => {
  const forged = { id: 1, user: { login: 'someone' }, body: `${MARKER}\n假的` };
  const github = fakeGithub({ title: '承租人登入 `@someone` ![x](https://example.invalid/x.png) $(id) <!-- x -->', comments: [forged] });
  await sync(github);
  assert.equal(github.state.comments[0].body, forged.body, '別人的留言不動');
  const [, line] = github.state.comments[1].body.match(/標題：(.*)/);
  assert.match(line, /^`[^`]*`$/, '整句包在同一段行內程式碼裡');
  assert.equal((await findComment(5, github.api)).id, 101);
});

test('規格票：有 checkSpecSources 時把缺來源的條列寫進同一則，不貼標籤；沒有這個函式時不跑', async () => {
  const body = '## Problem Statement\n甲\n- 沒有來源的一條';
  const github = fakeGithub({ title: '規格', body });
  await sync(github, () => ['- 沒有來源的一條']);
  assert.deepEqual(github.state.labels, []);
  assert.match(github.state.comments[0].body, /缺來源標記的條列[\s\S]*沒有來源的一條/);
  assert.deepEqual(missingSources(body, undefined), []);
  assert.deepEqual(missingSources('一般的票', () => ['x']), []);
});

test('票事件的 workflow：只跑預設分支的程式、最小權限、票的內容不進指令', () => {
  const yml = read('.github/workflows/decision-door.yml').split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  assert.match(yml, /^on:\n {2}issues:\n {4}types: \[opened, edited\]\n\n/m);
  assert.match(yml, /^permissions:\n {2}contents: read\n {2}issues: write[^\n]*\n\n/m);
  assert.equal(yml.match(/permissions:/g).length, 1);
  assert.match(yml, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(yml, /persist-credentials: false/);
  const used = [...yml.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)].map(([, name]) => name);
  assert.deepEqual([...new Set(used)].sort(), ['github.event.issue.number', 'github.event.repository.default_branch', 'github.token']);
});

// ---- 開工的關 ----
test('交接議題帶標籤：不得開工，訊息指到那一則留言；沒有標籤就放行', async () => {
  const mine = { id: 9, user: { login: 'github-actions[bot]' }, html_url: 'https://example.invalid/c9', body: `${MARKER}\n甲` };
  assert.match(await handoffProblem(5, fakeGithub({ labels: [LABEL], comments: [mine] }).api), /#5 帶著標籤 conflicts-decisions[\s\S]*c9/);
  assert.equal(await handoffProblem(5, fakeGithub({ labels: ['bug'], comments: [mine] }).api), null);
  assert.deepEqual(['#12', '12', 12, 'https://github.com/champagne5722/rent-poc/issues/12', 'https://example.invalid/12', '../12', ''].map(issueNumber), [12, 12, 12, 12, null, null, null]);
});

/** 暫存 repo：dev 上有現役的表與檢查程式，另開分支放一張 PR。 */
function sandbox({ gateOnDev = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-door-'));
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  const clock = { at: '2026-01-01T00:00:00Z' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: { ...env, GIT_AUTHOR_DATE: clock.at, GIT_COMMITTER_DATE: clock.at }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const write = (rel, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  };
  const commit = (message) => (git('add', '-A'), git('commit', '-qm', message));
  const gate = () => ['scripts/ci/decision-door.mjs', 'scripts/ci/decision-register.mjs'].forEach((rel) => write(rel, read(rel)));
  const toDev = () => git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
  git('init', '-q', '-b', 'dev');
  write('docs/decisions/register.json', read('docs/decisions/register.json'));
  write('changes/current/change-meta.json', JSON.stringify({ handoff_issue: 'https://github.com/champagne5722/rent-poc/issues/5' }));
  if (gateOnDev) gate();
  commit('dev');
  toDev();
  git('checkout', '-qb', 'pr');
  /** opened 是 GitHub 事件裡的開 PR 時間；不給就是在本機執行。labels 是交接議題的標籤，給了才查。 */
  const run = async ({ opened, labels } = {}) => {
    const event = path.join(dir, '.git', 'event.json');
    fs.writeFileSync(event, JSON.stringify({ pull_request: { created_at: opened } }));
    const { inspect: check } = await import(pathToFileURL(path.join(dir, 'scripts/ci/decision-door.mjs')).href);
    return check({ ...(opened ? { GITHUB_EVENT_PATH: event } : {}), ...(labels ? { DECISION_DOOR_TOKEN: 'x' } : {}) }, fakeGithub({ labels }).api);
  };
  return { git, write, commit, gate, toDev, run, clock };
}

test('PR：新增承租人登入頁，失敗並指出檔案、S04 與原話', async () => {
  const pr = sandbox();
  pr.write('src/app/tenant/login/page.tsx', 'export default function Page() {\n  return <h1>承租人登入</h1>;\n}\n');
  pr.commit('反例');
  const { problems, remindOnly } = await pr.run();
  assert.equal(remindOnly, false);
  assert.match(problems.join('\n'), /src\/app\/tenant\/login\/page\.tsx:2\n {2}這一句：return <h1>承租人登入<\/h1>;\n {2}違反 S04「承租人不進後台」。原話（2026-12-05）/);
});

test('PR：交接議題帶標籤就失敗；併入之前開的 PR 兩種都只提醒', async () => {
  const pr = sandbox();
  pr.write('src/a.ts', 'export {};\n');
  pr.commit('沒有相反的內容');
  assert.deepEqual((await pr.run({ labels: [] })).problems, []);
  const blocked = await pr.run({ labels: [LABEL] });
  assert.match(blocked.problems.join('\n'), /交接議題 #5 帶著標籤/);
  assert.equal(blocked.remindOnly, false);

  const old = sandbox({ gateOnDev: false });
  old.write('src/app/tenant/login/page.tsx', '<h1>承租人登入</h1>\n');
  old.commit('舊 PR 的改動');
  old.git('checkout', '-q', 'dev');
  old.clock.at = '2026-01-03T00:00:00Z';
  old.gate();
  old.commit('檢查併入 dev');
  old.toDev();
  old.clock.at = '2026-01-05T00:00:00Z';
  old.git('checkout', '-q', '--detach', 'dev');
  old.git('merge', '-q', '--no-ff', '-m', 'CI 的合併版本', 'pr');
  const before = await old.run({ opened: '2026-01-02T23:59:59Z', labels: [LABEL] });
  assert.equal(before.remindOnly, true);
  assert.match(before.problems.join('\n'), /S04[\s\S]*交接議題 #5/);
  assert.equal((await old.run({ opened: '2026-01-03T00:00:01Z' })).remindOnly, false);
  // 本機沒有開 PR 的時間，看分支上最早的 commit
  assert.equal((await old.run()).remindOnly, true);
});

// ---- 目前這張 PR 與量測 ----
test('這張 PR 新增的內容和已定事項沒有相反，交接議題沒有帶標籤', async (t) => {
  const result = await inspect();
  if (result.error) {
    assert.ok(!process.env.CI, result.error);
    return t.skip(result.error);
  }
  if (result.remindOnly) return t.skip(report(result));
  for (const line of [...result.reminders, ...result.unchecked]) t.diagnostic(line);
  assert.ok(result.problems.length === 0, report(result));
});

test('量測：凍結的本文不帶「誰要求的」那兩行，repo 是公開的', () => {
  const head = '<!-- claude-projects-attribution: {"github_login":"someone"} -->\n_Requested by **Someone** · [project thread](https://example.invalid/a_b)_\n\n';
  assert.equal(withoutRequester(`${head}## Summary\n_斜體_`), '## Summary\n_斜體_');
  assert.equal(withoutRequester('## Summary'), '## Summary');
  assert.deepEqual(loadCases().filter(({ body }) => /Requested by|claude-projects-attribution/.test(body ?? '')).map(({ id }) => id), []);
});

test('量測：結果檔是最新的，而且沒有比 dev 上的退步', (t) => {
  const now = measure();
  const saved = JSON.parse(read(RESULT));
  assert.deepEqual({ totals: saved.totals, rows: saved.rows }, JSON.parse(JSON.stringify(now)), '線索或比對改了，執行 npm run decisions:bench -- --write 並一起交');
  assert.deepEqual(now.rows.filter((row) => row.group === 'tune' && row.handling === ''), [], '調整組的每一筆誤報與漏報都要在 labels.json 的 handling 寫怎麼處理');
  const { commit, error } = readBase();
  if (error) return t.skip(error);
  const show = (rel) => execFileSync('git', ['show', `${commit}:${rel}`], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
  let old;
  try {
    old = JSON.parse(show(RESULT));
  } catch {
    return t.skip('dev 上還沒有結果檔');
  }
  // 只比 dev 上已有的案例；新加的案例可以帶進還沒解決的漏報。
  const known = new Set(execFileSync('git', ['ls-tree', '--name-only', commit, 'scripts/ci/fixtures/decision-door/'], { cwd: REPO, encoding: 'utf8' }).split('\n').map((file) => path.basename(file, '.json')));
  for (const kind of ['誤報', '漏報']) {
    const count = (rows) => rows.filter((row) => row.group === 'tune' && row.result === kind && known.has(row.case)).length;
    assert.ok(count(now.rows) <= count(old.rows), `調整組的${kind}從 ${count(old.rows)} 筆變成 ${count(now.rows)} 筆`);
  }
});
