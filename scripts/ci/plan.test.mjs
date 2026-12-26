import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importSpecifiers } from './import-graph.mjs';
import { CODE, DOCS, FULL_USABILITY_STEP, HARNESS, UI_EXCEPT, classifyPath, classifyPaths, decidePullRequest, findEvidence, isFullUsabilityRun, isUiOnly, isUiPath, isUiRun, judgeRunJobs, parseTestedMerge, plan, summarize } from './plan.mjs';

const repo = 'o/r';
const job = (name, conclusion) => ({ name, conclusion });
const matrixName = 'test (${{ matrix.shard }}/${{ matrix.total }})';
const tested = [job('plan', 'success'), job('static', 'success'), ...[1, 2, 3].map((n) => job(`test (${n}/3)`, 'success')), job('check', 'success'), job('image', 'success')];
const skippedDraft = [job('plan', 'success'), job('static', 'skipped'), job(matrixName, 'skipped'), job('check', 'success'), job('image', 'success')];
const docsOnly = [job('plan', 'success'), job('static', 'success'), job(matrixName, 'skipped'), job('check', 'success'), job('image', 'success')];
const reused = [job('plan', 'success'), job('reuse', 'success'), job('static', 'skipped'), job(matrixName, 'skipped'), job('check', 'success'), job('image', 'success')];

// 假的 GitHub API：commits 是 sha -> { tree, parents }，runs 是 head sha -> [{ id, jobs }]
function fakeApi({ commits, runs }) {
  return async (path) => {
    let m = path.match(/^repos\/o\/r\/git\/commits\/(\w+)$/);
    if (m) {
      const c = commits[m[1]];
      if (!c) throw new Error(`沒有 commit ${m[1]}`);
      return { tree: { sha: c.tree }, parents: (c.parents ?? []).map((sha) => ({ sha })) };
    }
    m = path.match(/workflows\/ci-deploy\.yml\/runs\?head_sha=(\w+)/);
    if (m) return { workflow_runs: (runs[m[1]] ?? []).map((r) => ({ id: r.id, event: r.event, display_title: r.title, head_repository: { full_name: r.repo ?? repo } })) };
    m = path.match(/actions\/runs\/(\d+)\/jobs/);
    if (m) {
      const all = Object.values(runs).flat();
      return { jobs: all.find((r) => String(r.id) === m[1]).jobs };
    }
    throw new Error(`未預期的呼叫 ${path}`);
  };
}

const pushEnv = (sha, runId = 999) => ({ EVENT_NAME: 'push', REPO: repo, SHA: sha, RUN_ID: String(runId) });
const prEnv = { EVENT_NAME: 'pull_request', REPO: repo, PR_NUMBER: '7', PR_DRAFT: 'false', PR_BASE: 'dev' };
const filesApi = (...names) => async () => names.map((filename) => ({ filename }));
const flags = (r) => [r.static, r.test, r.image];

test('情況 1：draft 的 PR 略過 static、test 與 image', () => {
  const r = decidePullRequest({ draft: true, paths: ['src/a.ts'] });
  assert.deepEqual([r.static, r.test, r.image, r.reuse], [false, false, false, false]);
});

test('情況 2：只改文件的 PR 略過 test，static 照跑', async () => {
  const api = async (path) => (path.includes('page=1') ? [{ filename: 'docs/a.md' }, { filename: 'b.md', previous_filename: 'c.md' }] : []);
  const r = await plan({ env: prEnv, api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, false, false]);
});

test('情況 4：從 src 改名成 docs 下的檔仍然算後台程式改動', async () => {
  const api = async () => [{ filename: 'docs/a.md', previous_filename: 'src/a.ts' }];
  const r = await plan({ env: prEnv, api });
  assert.deepEqual([r.static, r.test], [true, true]);
});

test('情況 4：有後台程式改動的 ready PR 跑全部', async () => {
  const api = async () => [{ filename: 'docs/a.md' }, { filename: 'src/a.ts' }];
  const r = await plan({ env: prEnv, api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('PR 檔案清單查詢失敗：跑全部', async () => {
  const api = async () => { throw new Error('API 500'); };
  const r = await plan({ env: prEnv, api });
  assert.deepEqual([r.static, r.test], [true, true]);
  assert.match(r.reason, /判斷失敗/);
});

test('PR 的檔案超過一頁時會讀下一頁', async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({ filename: `docs/${i}.md` }));
  const api = async (path) => (path.includes('page=1') ? page1 : [{ filename: 'src/x.ts' }]);
  const r = await plan({ env: prEnv, api });
  assert.equal(r.test, true);
});

test('依據：真的跑過測試的 run 才算，draft 與只改文件的 run 不算', () => {
  assert.equal(judgeRunJobs(tested), 'tested');
  assert.equal(judgeRunJobs(reused), 'reuse');
  assert.equal(judgeRunJobs(skippedDraft), null);
  assert.equal(judgeRunJobs(docsOnly), null);
  assert.equal(judgeRunJobs(tested.map((j) => (j.name === 'check' ? job('check', 'failure') : j))), null);
  assert.equal(judgeRunJobs(tested.map((j) => (j.name === 'static' ? job('static', 'failure') : j))), null);
});

test('情況 5：推 dev 的合併 commit，第二個 parent 的 tree 相同而且測試過：略過', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { H: [{ id: 1, jobs: tested }] },
  });
  const r = await plan({ env: pushEnv('M'), api });
  assert.deepEqual([r.static, r.test, r.reuse], [false, false, true]);
  assert.match(r.reason, /parent H/);
});

test('情況 5：同一個 commit 推 demo，依據是推 dev 那次略過測試的 run（鏈條）', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { M: [{ id: 2, jobs: reused }], H: [{ id: 1, jobs: tested }] },
  });
  const r = await plan({ env: pushEnv('M', 3), api });
  assert.deepEqual([r.static, r.test, r.reuse], [false, false, true]);
  assert.match(r.reason, /同一個 commit/);
});

test('情況 5：parent 的 tree 不同（有人直接推 dev）：跑全部', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D'] }, D: { tree: 'T0' } },
    runs: { D: [{ id: 1, jobs: tested }] },
  });
  const r = await plan({ env: pushEnv('M'), api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('情況 5：tree 相同但 parent 的 run 是 draft 或只改文件：跑全部', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { H: [{ id: 1, jobs: skippedDraft }, { id: 2, jobs: docsOnly }] },
  });
  const r = await plan({ env: pushEnv('M'), api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('情況 5：依據的 run 就是目前這次 run 或來自別的 repo：不算', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: [] } },
    runs: { M: [{ id: 3, jobs: tested }, { id: 4, jobs: tested, repo: 'x/fork' }] },
  });
  assert.equal(await findEvidence({ repo, sha: 'M', runId: 3, api }), null);
});

test('情況 5：查詢失敗：跑全部', async () => {
  const r = await plan({ env: pushEnv('M'), api: async () => { throw new Error('rate limit'); } });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

// deploy 的條件：check 的上游被略過時，隱含的 success() 是 false，deploy 會被略過（推 demo 沒有部署）。
// 這一項守住條件的寫法，不能取代推 demo 的實際觀察。
test('deploy 的條件有 always()，並明確要求 check 與 image 是 success', async () => {
  const { readFile } = await import('node:fs/promises');
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const deploy = yml.slice(yml.indexOf('\n  deploy:\n'));
  const condition = deploy.match(/\n    if: (.+)\n/)[1];
  for (const part of ['always()', "needs.check.result == 'success'", "needs.image.result == 'success'",
    "github.event_name != 'pull_request'", "github.ref == 'refs/heads/demo'", "vars.GCP_PROJECT_ID != ''"]) {
    assert.ok(condition.includes(part), part);
  }
});

// ---- #714：三類分類 ----

test('分類：每一類各一個代表路徑', () => {
  assert.equal(classifyPath('src/lib/a.ts').category, CODE);
  assert.equal(classifyPath('.claude/settings.json').category, HARNESS);
  assert.equal(classifyPath('docs/manual/x.md').category, DOCS);
});

test('分類：工作習慣環境清單', () => {
  for (const p of ['.claude/skills/x/SKILL.md', 'scripts/hooks/guard-heavy.mjs',
    'docs/agents/implementing.md', 'AGENTS.md', 'CLAUDE.md', '.mcp.json', 'skills-lock.json', '.diagram-design',
    '.github/workflows/pm-gate.yml', '.github/workflows/pm-gate-review.yml', '.github/workflows/pm-handoff-gate.yml']) {
    assert.equal(classifyPath(p).category, HARNESS, p);
  }
});

test('分類：文件清單', () => {
  for (const p of ['docs/deployment.md', 'docs/ui/a.png', 'README.md', 'PRODUCT.md', 'notes/todo.md', 'reports/x.html', 'assets/a.png', '.out-of-scope/a.md', '.gitbook.yaml']) {
    assert.equal(classifyPath(p).category, DOCS, p);
  }
});

test('分類邊界：條款原文、vitest 會讀的檔、heavy.sh、plan.mjs 與 workflow 檔是後台程式', () => {
  for (const p of ['docs/research/asset-mgmt-platform/legal-sources/management-notice-text.md', 'DESIGN.md', 'GLOSSARY.md',
    'scripts/heavy.sh', 'scripts/migrate.mjs', 'scripts/ci/plan.mjs', 'scripts/ci/plan.test.mjs', 'scripts/ci/check-pg-tests-ran.mjs',
    '.github/workflows/ci-deploy.yml', 'src/lib/README.md', 'e2e/README.md', 'db/migrations/001.sql', 'Dockerfile', '.dockerignore', 'package.json', 'deploy/smoke-test.sh']) {
    assert.equal(classifyPath(p).category, CODE, p);
  }
});

test('分類：沒有登記的路徑當成後台程式', () => {
  assert.deepEqual(classifyPath('newdir/a.ts'), { category: CODE, rule: null });
  assert.deepEqual(classifyPath('NEWFILE'), { category: CODE, rule: null });
  assert.equal(classifyPaths(['docs/a.md', 'newdir/a.ts']), CODE);
});

test('分類：一個 PR 取最高的一類，空清單當成後台程式', () => {
  assert.equal(classifyPaths(['docs/a.md', 'README.md']), DOCS);
  assert.equal(classifyPaths(['docs/a.md', 'AGENTS.md']), HARNESS);
  assert.equal(classifyPaths(['AGENTS.md', 'src/a.ts']), CODE);
  assert.equal(classifyPaths([]), CODE);
});

test('PR：只含工作習慣環境、base 是 dev：static 跑，test 與 image 略過', async () => {
  const r = await plan({ env: prEnv, api: filesApi('.claude/settings.json', 'docs/agents/a.md') });
  assert.deepEqual(flags(r), [true, false, false]);
  assert.equal(r.category, HARNESS);
});

test('PR：只含工作習慣環境、base 不是 dev：全部跑', async () => {
  for (const base of ['demo', 'main', undefined]) {
    const r = await plan({ env: { ...prEnv, PR_BASE: base }, api: filesApi('AGENTS.md') });
    assert.deepEqual(flags(r), [true, true, true], String(base));
  }
});

test('PR：只改文件：static 跑，test 與 image 略過，base 不影響', async () => {
  for (const base of ['dev', 'main']) {
    const r = await plan({ env: { ...prEnv, PR_BASE: base }, api: filesApi('docs/a.md', 'README.md') });
    assert.deepEqual(flags(r), [true, false, false]);
    assert.equal(r.category, DOCS);
  }
});

test('PR：後台程式，以及混合後台程式與工作習慣環境：全部跑', async () => {
  for (const names of [['src/a.ts'], ['src/a.ts', '.claude/a.json'], ['scripts/ci/plan.mjs'], ['.github/workflows/ci-deploy.yml', 'AGENTS.md'], ['newdir/x']]) {
    const r = await plan({ env: prEnv, api: filesApi(...names) });
    assert.deepEqual(flags(r), [true, true, true], names.join());
    assert.equal(r.category, CODE);
  }
});

test('PR：改名的檔連舊路徑一起看（從 src 改名成 .claude 仍然是後台程式）', async () => {
  const api = async () => [{ filename: '.claude/a.ts', previous_filename: 'src/a.ts' }];
  assert.deepEqual(flags(await plan({ env: prEnv, api })), [true, true, true]);
});

test('PR：draft 三者都略過，不看 base 與檔案清單', async () => {
  const api = async () => { throw new Error('draft 不該查檔案清單'); };
  for (const base of ['dev', 'main']) {
    const r = await plan({ env: { ...prEnv, PR_DRAFT: 'true', PR_BASE: base }, api });
    assert.deepEqual(flags(r), [false, false, false]);
  }
});

test('PR：查詢失敗時 image 也是 true', async () => {
  const r = await plan({ env: prEnv, api: async () => { throw new Error('API 500'); } });
  assert.deepEqual(flags(r), [true, true, true]);
});

test('推 dev、推 demo、手動重跑：image 一律是 true（沿用與跑全部都一樣）', async () => {
  const reusable = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { H: [{ id: 1, jobs: tested }] },
  });
  const none = fakeApi({ commits: { M: { tree: 'T', parents: [] } }, runs: {} });
  for (const event of ['push', 'workflow_dispatch']) {
    for (const ref of ['dev', 'demo']) {
      const env = { ...pushEnv('M'), EVENT_NAME: event, REF_NAME: ref };
      const a = await plan({ env, api: reusable });
      assert.deepEqual([a.static, a.test, a.image, a.reuse], [false, false, true, true]);
      const b = await plan({ env, api: none });
      assert.deepEqual([b.static, b.test, b.image, b.reuse], [true, true, true, false]);
    }
  }
});

// ---- 推 dev 的第二條沿用規則：合併內容只有工作習慣環境或文件，沿用第一個 parent 的依據 ----

// compare API 的假回應：files 只在第 1 頁，最多 300 個
function mergeApi({ files, compareError, parentRuns = [{ id: 1, jobs: tested }], parents = ['P', 'Q'] }) {
  const base = fakeApi({ commits: { M: { tree: 'T', parents }, P: { tree: 'TP' }, Q: { tree: 'TQ' } }, runs: { P: parentRuns } });
  return async (path) => {
    const m = path.match(/compare\/(\w+)\.\.\.(\w+)$/);
    if (!m) return base(path);
    if (compareError) throw new Error('compare 500');
    assert.equal(m[1], 'P', '必須取第一個 parent');
    // 真實的比較 API 只在第 1 頁列出檔，最多 300 個，不分頁
    return { files: files.slice(0, 300).map((filename) => ({ filename })) };
  };
}
const devPush = { ...pushEnv('M'), REF_NAME: 'dev' };

test('推 dev：只改工作習慣環境與文件，第一個 parent 有依據：沿用', async () => {
  const r = await plan({ env: devPush, api: mergeApi({ files: ['.claude/a.json', 'docs/a.md'] }) });
  assert.deepEqual([r.static, r.test, r.image, r.reuse], [false, false, true, true]);
  assert.match(r.reason, /第一個 parent P/);
});

test('推 dev：依據本身是沿用結果也算（鏈條）', async () => {
  const r = await plan({ env: devPush, api: mergeApi({ files: ['AGENTS.md'], parentRuns: [{ id: 2, jobs: reused }] }) });
  assert.equal(r.reuse, true);
});

test('推 dev：第一個 parent 沒有依據（沒有 run，或是 draft、只改文件的 run）：跑全部', async () => {
  for (const parentRuns of [[], [{ id: 1, jobs: skippedDraft }, { id: 2, jobs: docsOnly }]]) {
    const r = await plan({ env: devPush, api: mergeApi({ files: ['AGENTS.md'], parentRuns }) });
    assert.deepEqual([r.static, r.test, r.image, r.reuse], [true, true, true, false]);
  }
});

test('推 dev：合併含後台程式：跑全部', async () => {
  const r = await plan({ env: devPush, api: mergeApi({ files: ['AGENTS.md', 'src/a.ts'] }) });
  assert.deepEqual([r.static, r.test, r.image, r.reuse], [true, true, true, false]);
});

test('推 dev：檔案清單被截斷（300 個檔）：跑全部', async () => {
  const files = Array.from({ length: 300 }, (_, i) => `docs/${i}.md`);
  const r = await plan({ env: devPush, api: mergeApi({ files }) });
  assert.deepEqual([r.static, r.test, r.image, r.reuse], [true, true, true, false]);
  const fewer = await plan({ env: devPush, api: mergeApi({ files: files.slice(0, 250) }) });
  assert.equal(fewer.reuse, true, '不到 300 個檔時清單是完整的');
  const exact = await plan({ env: devPush, api: mergeApi({ files: files.slice(0, 300).map((f) => f.replace('docs/', '.claude/')) }) });
  assert.deepEqual([exact.static, exact.test, exact.image, exact.reuse], [true, true, true, false], '剛好 300 個工作習慣環境的檔也跑全部');
});

test('推 dev：比較 API 失敗：跑全部', async () => {
  const r = await plan({ env: devPush, api: mergeApi({ files: [], compareError: true }) });
  assert.deepEqual([r.static, r.test, r.image, r.reuse], [true, true, true, false]);
});

test('推 dev：沒有 parent 或比較不出檔案：跑全部', async () => {
  assert.equal((await plan({ env: devPush, api: mergeApi({ files: ['AGENTS.md'], parents: [] }) })).reuse, false);
  assert.equal((await plan({ env: devPush, api: mergeApi({ files: [] }) })).reuse, false);
});

test('第二條沿用規則只用在推 dev：推 demo 不適用', async () => {
  const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'demo' }, api: mergeApi({ files: ['AGENTS.md'] }) });
  assert.equal(r.reuse, false);
});

test('步驟摘要寫出類別、各工作的決定與理由', async () => {
  const r = await plan({ env: prEnv, api: filesApi('.claude/a.json') });
  const text = summarize(r);
  for (const part of ['工作習慣環境', 'static：跑', 'test：略過', 'image：略過', r.reason]) assert.ok(text.includes(part), part);
});

// ---- 根目錄項目的登記 ----

test('git 追蹤的每個根目錄項目都被明確登記，沒有落到預設的後台程式', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', cwd: new URL('../..', import.meta.url), maxBuffer: 64 * 1024 * 1024 })
    .split('\0').filter(Boolean);
  const unregistered = new Set();
  for (const path of tracked) {
    const { rule } = classifyPath(path);
    // 根目錄的檔可以靠 Markdown 規則登記。目錄底下的檔不行：新目錄裡的 .md 不代表目錄已登記。
    const rootFile = !path.includes('/');
    if (rule === null || (rule === 'markdown' && !rootFile)) unregistered.add(path.split('/')[0]);
  }
  assert.deepEqual([...unregistered], [], `根目錄項目沒有登記在 scripts/ci/plan.mjs 的 RULES：${[...unregistered].join('、')}。決定它屬於後台程式、工作習慣環境或文件，並加一條規則`);
});

// ---- workflow 檔 ----

test('image 工作依賴 plan，並依 plan 的 image 輸出執行', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const image = yml.slice(yml.indexOf('\n  image:\n'), yml.indexOf('\n  deploy:\n'));
  assert.match(image, /\n    needs: plan\n/);
  assert.match(image, /\n    if: \$\{\{ needs\.plan\.outputs\.image == 'true' \}\}\n/);
  assert.match(yml, /\n      image: \$\{\{ steps\.plan\.outputs\.image \}\}\n/);
  assert.match(yml, /PR_BASE: \$\{\{ github\.event\.pull_request\.base\.ref \}\}/);
  assert.match(yml, /REF_NAME: \$\{\{ github\.ref_name \}\}/);
});

test('check 工作的名稱與 needs 不變，也不檢查 image', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const check = yml.slice(yml.indexOf('\n  check:\n'), yml.indexOf('\n  image:\n'));
  assert.match(check, /\n    needs: \[plan, static, test, test-related, usability, slop, reuse\]\n/);
  assert.doesNotMatch(check, /needs\.image/);
});

test('usability 工作（#792、#1239）依 plan 的 usability 決定，check 依同一個決定檢查它', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const usability = yml.slice(yml.indexOf('\n  usability:\n'), yml.indexOf('\n  slop:\n'));
  assert.match(usability, /\n    needs: plan\n/);
  assert.match(usability, /\n    if: \$\{\{ needs\.plan\.outputs\.usability != 'none' \}\}\n/);
  // 全站通過的紀錄靠這個步驟名稱辨認
  assert.ok(usability.includes(`- name: ${FULL_USABILITY_STEP}\n        if: \${{ steps.scope.outputs.mode == 'all' }}\n`));
  assert.match(usability, /run-e2e\.sh flows e2e\/flows\/usability\.e2e\.ts/);
  const check = yml.slice(yml.indexOf('\n  check:\n'), yml.indexOf('\n  image:\n'));
  assert.match(check, /expect usability "\$PLAN_USABILITY" "\$USABILITY_RESULT"/);
});

test('slop 工作（#800）依 plan 的 slop 決定，check 依同一個決定檢查它，只跑檢查腳本', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const slop = yml.slice(yml.indexOf('\n  slop:\n'), yml.indexOf('\n  # 彙整工作'));
  assert.match(slop, /\n    needs: plan\n/);
  assert.match(slop, /\n    if: \$\{\{ needs\.plan\.outputs\.slop == 'true' \}\}\n/);
  assert.match(slop, /run: node scripts\/ci\/check-impeccable-slop\.mjs\n/);
  const check = yml.slice(yml.indexOf('\n  check:\n'), yml.indexOf('\n  image:\n'));
  assert.match(check, /SLOP_RESULT: \$\{\{ needs\.slop\.result \}\}/);
  assert.match(check, /expect slop "\$PLAN_SLOP" "\$SLOP_RESULT"/);
});

test('static 工作執行 npm run test:scripts：每個會跑 static 的變更都測到 scripts 底下的程式', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const job = yml.slice(yml.indexOf('\n  static:\n'), yml.indexOf('\n  test:\n'));
  assert.match(job, /\n        run: npm run test:scripts\n/);
});

test('workflow 檔用註解說明三個新增的略過條件', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  for (const part of ['新增的略過條件 1', '新增的略過條件 2', '新增的略過條件 3', 'npm run test:scripts', '第一個 parent']) {
    assert.ok(yml.includes(part), part);
  }
});

// ---- #1239：依風險分級 ----

const decisions = (r) => [r.static, r.test, r.related, r.usability, r.slop, r.image, r.reuse];
const FULL = [true, true, false, 'all', true, true, false];
const UI = [true, false, true, 'affected', true, true, false];
const uiRun = [job('plan', 'success'), job('static', 'success'), job(matrixName, 'skipped'), job('test-related', 'success'), job('usability', 'success'), job('check', 'success')];
const withFull = (jobs, conclusion = 'success') => [...jobs.filter((j) => j.name !== 'usability'), { ...job('usability', 'success'), steps: [{ name: FULL_USABILITY_STEP, conclusion }] }];

test('只改畫面的 PR：只跑有關的測試，畫面只量受影響的，映像與去 AI 味照跑', async () => {
  const r = await plan({ env: prEnv, api: filesApi('src/components/reui/ui/button.tsx', 'src/app/globals.css', 'docs/a.md', 'AGENTS.md') });
  assert.deepEqual(decisions(r), UI);
});

test('高風險的改動一項都不少：混到任何一個不在正面清單的檔就跑全部的測試', async () => {
  for (const risky of [
    'src/app/api/contracts/route.ts', 'src/lib/ledger/post.ts', 'src/lib/deposit-rules/index.ts', 'src/lib/pg/with-tx.ts', 'db/migrations/0300_x.sql',
    'docs/research/asset-mgmt-platform/legal-sources/a.md', 'GLOSSARY.md', 'package.json', 'src/proxy.ts', 'src/app/cases/(list)/page.tsx',
    'src/components/contract-doc/A.tsx', 'src/components/settlement/A.tsx', 'src/components/case-detail/A.tsx', 'src/components/front/A.tsx', 'src/components/tenant/A.tsx',
    'src/components/CaseLedgerPanel.tsx', 'src/components/new-dir/A.tsx', 'src/lib/design-system/store.ts', 'src/lib/design-system/brand.ts', 'src/lib/design-system/load.ts',
    'src/components/design-system-settings/DesignSystemSettings.tsx', 'src/components/my-todo/DeadlineBasis.tsx', 'scripts/ci/plan.mjs', 'newdir/a.ts',
  ]) {
    const r = await plan({ env: prEnv, api: filesApi('src/components/reui/ui/button.tsx', risky) });
    assert.deepEqual([r.static, r.test, r.related, r.slop, r.image], [true, true, false, true, true], risky);
    assert.notEqual(r.usability, 'none', risky);
  }
});

test('改名：從高風險的位置搬進畫面目錄仍然跑全部的測試', async () => {
  const api = async () => [{ filename: 'src/components/page/a.tsx', previous_filename: 'src/lib/ledger/a.tsx' }];
  assert.equal((await plan({ env: prEnv, api })).test, true);
});

test('只改畫面、base 不是 dev：跑全部', async () => {
  const r = await plan({ env: { ...prEnv, PR_BASE: 'demo' }, api: filesApi('src/components/reui/ui/button.tsx') });
  assert.deepEqual(decisions(r), FULL);
});

test('isUiOnly：只有文件或空清單不算只改畫面', () => {
  assert.equal(isUiOnly([]), false);
  assert.equal(isUiOnly(['docs/a.md']), false);
  assert.equal(isUiOnly(['src/components/page/EmptyState.tsx', 'docs/a.md']), true);
});

test('正面清單裡的檔不含伺服器動作、資料庫存取與寫入請求', () => {
  const root = new URL('../../', import.meta.url);
  const tracked = execFileSync('git', ['ls-files', '-z', 'src'], { encoding: 'utf8', cwd: root, maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  const files = tracked.filter((p) => isUiPath(p) && /\.(ts|tsx|mjs)$/.test(p) && !/\.test\.ts$/.test(p));
  assert.ok(files.length > 100, '正面清單應該涵蓋上百個檔，數量不對代表規則失效');
  const banned = /['"]use server['"]|\bserver-only\b|\bfetch\s*\(|['"](POST|PUT|PATCH|DELETE)['"]|\bwithTx\b/;
  // 伺服器端、合約、金額與法規的模組。只看會執行的匯入，型別不算
  const risky = /(^|\/)lib\/(pg|authorize|auth|case-store|cases|ledger|case-ledger|case-settlement|contracts|contract-[a-z]+|deposit-rules|receivables|registry-rules|audit|jobs|signing-module)(\/|$)/;
  const bad = files.filter((p) => {
    const source = readFileSync(new URL(p, root), 'utf8');
    return banned.test(source) || importSpecifiers(source, p).some((s) => risky.test(s));
  });
  assert.deepEqual(bad, [], `這些檔會寫資料或碰伺服器端，不能算只改畫面。把它們加進 plan.mjs 的 UI_EXCEPT，或從 UI_PATHS 移除：${bad.join('、')}`);
  for (const p of UI_EXCEPT) assert.ok(tracked.includes(p), `UI_EXCEPT 的 ${p} 已不存在，請移除`);
});

test('只改畫面的 run 自己不算依據', () => {
  assert.equal(judgeRunJobs(uiRun), null);
  assert.equal(isUiRun(uiRun), true);
  assert.equal(isUiRun(tested), false);
  assert.equal(isUiRun(uiRun.map((j) => (j.name === 'test-related' ? job('test-related', 'failure') : j))), false);
});

// M 是合併 commit，P 是原本的 dev，Q 是 PR 的 head（tree 與 M 相同）
const uiMerge = ({ files = ['src/components/reui/ui/button.tsx'], parentRuns = [{ id: 1, jobs: tested }], headRuns = [{ id: 2, jobs: uiRun }], headTree = 'T' } = {}) => {
  const base = fakeApi({ commits: { M: { tree: 'T', parents: ['P', 'Q'] }, P: { tree: 'TP' }, Q: { tree: headTree } }, runs: { P: parentRuns, Q: headRuns } });
  return async (path) => (path.includes('/compare/') ? { files: files.map((filename) => ({ filename })) } : base(path));
};

test('推 dev：只改畫面，原本的 dev 有依據、PR 有畫面的結果：沿用', async () => {
  const r = await plan({ env: devPush, api: uiMerge() });
  assert.deepEqual(decisions(r), [false, false, false, 'none', false, true, true]);
});

test('推 dev：只改畫面，但 PR 的內容和合併結果不同：補跑畫面的部分，仍標記沿用', async () => {
  const r = await plan({ env: devPush, api: uiMerge({ headTree: 'OLD' }) });
  assert.deepEqual(decisions(r), [true, false, true, 'affected', true, true, true]);
});

test('推 dev：只改畫面，但原本的 dev 沒有依據（包含它自己也只是畫面的 run）：跑全部', async () => {
  for (const parentRuns of [[], [{ id: 1, jobs: uiRun }]]) {
    assert.deepEqual(decisions(await plan({ env: devPush, api: uiMerge({ parentRuns }) })), FULL);
  }
});

test('推 dev：混到高風險的檔，PR 只有畫面的結果：跑全部', async () => {
  assert.deepEqual(decisions(await plan({ env: devPush, api: uiMerge({ files: ['src/components/reui/ui/button.tsx', 'src/lib/ledger/post.ts'] }) })), FULL);
});

test('依據不必等整個 run 結束：查詢不限已完成的 run', async () => {
  const urls = [];
  const inner = uiMerge();
  await plan({ env: devPush, api: async (path) => { urls.push(path); return inner(path); } });
  assert.ok(urls.some((u) => u.includes('/runs?head_sha=')));
  assert.ok(urls.every((u) => !u.includes('status=completed')));
});

const demoApi = (jobs) => fakeApi({ commits: { M: { tree: 'T', parents: [] } }, runs: { M: [{ id: 5, jobs }] } });
test('推 demo：沒有全站畫面的紀錄就在部署前量全站，有紀錄才沿用', async () => {
  const env = { ...pushEnv('M'), REF_NAME: 'demo' };
  assert.deepEqual(decisions(await plan({ env, api: demoApi(tested) })), [false, false, false, 'all', false, true, true]);
  assert.deepEqual(decisions(await plan({ env, api: demoApi(withFull(tested)) })), [false, false, false, 'none', false, true, true]);
  // 步驟被略過（只量了受影響的畫面）不算
  assert.equal((await plan({ env, api: demoApi(withFull(tested, 'skipped')) })).usability, 'all');
  assert.equal((await plan({ env: { ...env, EVENT_NAME: 'workflow_dispatch' }, api: demoApi(tested) })).usability, 'all');
});

test('全站紀錄：check 失敗的 run 不算', () => {
  assert.equal(isFullUsabilityRun(withFull(tested)), true);
  assert.equal(isFullUsabilityRun(withFull(tested).map((j) => (j.name === 'check' ? job('check', 'failure') : j))), false);
  assert.equal(isFullUsabilityRun(tested), false);
});

test('workflow：test 的片數三處一致；test-related 跟 related 決定，check 檢查它', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const shards = yml.match(/\n        shard: \[(.+)\]\n/)[1].split(',').length;
  assert.equal(Number(yml.match(/\n        total: \[(\d+)\]\n/)[1]), shards);
  assert.equal(Number(yml.match(/--expect-reports (\d+)/)[1]), shards);
  const related = yml.slice(yml.indexOf('\n  test-related:\n'), yml.indexOf('\n  usability:\n'));
  assert.match(related, /\n    if: \$\{\{ needs\.plan\.outputs\.related == 'true' \}\}\n/);
  assert.match(yml, /expect test-related "\$PLAN_RELATED" "\$RELATED_RESULT"/);
  for (const key of ['related', 'usability', 'slop']) assert.ok(yml.includes(`      ${key}: \${{ steps.plan.outputs.${key} }}\n`), key);
});

test('workflow：只有 PR 會取消舊的執行，推送與部署不會', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  assert.match(yml, /\n  cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/);
  assert.match(yml, /\|\| github\.run_id \}\}\n/);
});

test('輸出的理由只有一行：查詢失敗的訊息含換行時，寫入 $GITHUB_OUTPUT 才不會壞掉', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-output-'));
  try {
    const gh = path.join(dir, 'gh');
    writeFileSync(gh, '#!/bin/sh\necho "第一行" >&2\necho "第二行" >&2\nexit 1\n', { mode: 0o755 });
    const output = path.join(dir, 'out');
    execFileSync(process.execPath, [fileURLToPath(new URL('./plan.mjs', import.meta.url))], {
      env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_OUTPUT: output, EVENT_NAME: 'push', REPO: repo, SHA: 'M', RUN_ID: '1', REF_NAME: 'dev' }, stdio: 'pipe',
    });
    const lines = readFileSync(output, 'utf8').trimEnd().split('\n');
    assert.ok(lines.every((l) => /^[a-z]+=/.test(l)), lines.join('\n'));
    assert.ok(lines.includes('test=true') && lines.includes('usability=all'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// #1360：PR 的 run 測的是 GitHub 產生的合併 commit，標題記著它。推 dev 時用它的 tree 比。
const MERGE_X = 'a'.repeat(40);
const prTitle = (sha = MERGE_X, rest = '改了一些東西') => `[merge:${sha}] ${rest}`;
// M 是推 dev 的合併 commit（tree T，parents D 與 H）。H 落後 dev，所以 H 自己的 tree 和 T 不同。
// X 是 PR 的 run 測的合併 commit，parents 是當時的 dev 與 H。
const testedMergeApi = ({ xTree = 'T', xParents = ['D', 'H'], runs, withX = true } = {}) =>
  fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'TH' }, ...(withX ? { [MERGE_X]: { tree: xTree, parents: xParents } } : {}) },
    runs: { H: runs ?? [{ id: 1, event: 'pull_request', title: prTitle(), jobs: tested }] },
  });

test('#1360 標題格式：只認開頭固定前綴加 40 碼小寫十六進位', () => {
  assert.equal(parseTestedMerge(prTitle()), MERGE_X);
  assert.equal(parseTestedMerge(`[merge:${'0123456789abcdef'.repeat(2)}01234567] x`), '0123456789abcdef'.repeat(2) + '01234567');
  for (const bad of [undefined, null, '', 'x', `[merge:${'a'.repeat(39)}] x`, `[merge:${'a'.repeat(41)}] x`, `[merge:${'A'.repeat(40)}] x`, ` [merge:${MERGE_X}] x`, `[merge:${MERGE_X}]x`, `[merge:${MERGE_X}]`, `PR 標題 [merge:${MERGE_X}] x`, `[merge:${'g'.repeat(40)}] x`]) {
    assert.equal(parseTestedMerge(bad), null, String(bad));
  }
  // PR 標題是別人寫的：標題裡再放一個前綴，只取開頭那個
  assert.equal(parseTestedMerge(prTitle(MERGE_X, `[merge:${'b'.repeat(40)}] 假的`)), MERGE_X);
});

test('#1360 PR head 落後，但測過的合併 commit 和這次 tree 相同：沿用', async () => {
  const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api: testedMergeApi() });
  assert.deepEqual([r.static, r.test, r.image, r.reuse], [false, false, true, true]);
  assert.match(r.reason, new RegExp(MERGE_X));
  assert.match(r.reason, /run 1/);
});

test('#1360 測過的合併 commit 的 tree 不同（dev 在 PR 檢查後前進）：跑全部', async () => {
  const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api: testedMergeApi({ xTree: 'T2' }) });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('#1360 讀不到測過的合併 commit：跑全部', async () => {
  const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api: testedMergeApi({ withX: false }) });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('#1360 測過的合併 commit 的 parents 不含這次的第二個 parent：不算（標題被寫成別的 commit）', async () => {
  for (const xParents of [['D', 'Z'], ['D'], []]) {
    const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api: testedMergeApi({ xParents }) });
    assert.deepEqual([r.static, r.test, r.reuse], [true, true, false], JSON.stringify(xParents));
  }
});

test('#1360 PR 的 run 沒有真的跑過測試（draft、只改文件、check 失敗）：跑全部', async () => {
  for (const jobs of [skippedDraft, docsOnly, tested.map((j) => (j.name === 'check' ? job('check', 'failure') : j))]) {
    const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api: testedMergeApi({ runs: [{ id: 1, event: 'pull_request', title: prTitle(), jobs }] }) });
    assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
  }
});

test('#1360 來自 fork 的 run、這次自己的 run、不是 pull_request 的 run、標題格式不符的 run 都不算', async () => {
  const bad = [
    { id: 1, event: 'pull_request', title: prTitle(), jobs: tested, repo: 'x/fork' },
    { id: 999, event: 'pull_request', title: prTitle(), jobs: tested },
    { id: 3, event: 'push', title: prTitle(), jobs: tested },
    { id: 4, event: 'pull_request', title: '一般的 PR 標題', jobs: tested },
    { id: 5, event: 'pull_request', title: `PR 標題裡寫 [merge:${MERGE_X}] 不算`, jobs: tested },
  ];
  for (const run of bad) {
    const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api: testedMergeApi({ runs: [run] }) });
    assert.deepEqual([r.static, r.test, r.reuse], [true, true, false], String(run.id));
  }
});

test('#1360 同一個 head 有多個 run：第一個不符，後面符合的仍沿用；查合併 commit 失敗的那個跳過', async () => {
  const other = 'b'.repeat(40);
  const api = testedMergeApi({ runs: [
    { id: 1, event: 'pull_request', title: prTitle(other), jobs: tested },
    { id: 2, event: 'pull_request', title: prTitle(), jobs: tested },
  ] });
  const found = await findEvidence({ repo, sha: 'M', runId: 999, api });
  assert.deepEqual([found.runId, found.mergeCommit], [2, MERGE_X]);
});

test('#1360 只改畫面的檢查用同一個比法', async () => {
  const api = testedMergeApi({ runs: [{ id: 1, event: 'pull_request', title: prTitle(), jobs: uiRun }] });
  const found = await findEvidence({ repo, sha: 'M', runId: 999, api, judge: (jobs) => (isUiRun(jobs) ? 'ui' : null) });
  assert.equal(found.runId, 1);
});

test('#1360 全站畫面的依據也用同一個比法', async () => {
  const api = testedMergeApi({ runs: [{ id: 1, event: 'pull_request', title: prTitle(), jobs: withFull(tested) }] });
  const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'demo' }, api });
  assert.equal(r.usability, 'none');
  assert.match(r.reason, /全站畫面沿用 run 1/);
});

// 只改畫面的依據：test-related 的範圍來自 git diff HEAD^1 HEAD，所以測過的合併 commit 的第一個 parent 也要和這次相同
const uiMergeTested = ({ xFirstParent }) => {
  const x = MERGE_X;
  const base = fakeApi({
    commits: { M: { tree: 'T', parents: ['P', 'Q'] }, P: { tree: 'TP' }, Q: { tree: 'TQ' }, [x]: { tree: 'T', parents: [xFirstParent, 'Q'] } },
    runs: { P: [{ id: 1, jobs: tested }], Q: [{ id: 2, event: 'pull_request', title: prTitle(), jobs: uiRun }] },
  });
  return async (path) => (path.includes('/compare/') ? { files: [{ filename: 'src/components/reui/ui/button.tsx' }] } : base(path));
};

test('#1360 只改畫面：測過的合併 commit 的第一個 parent 相同：沿用畫面的結果', async () => {
  const r = await plan({ env: devPush, api: uiMergeTested({ xFirstParent: 'P' }) });
  assert.deepEqual(decisions(r), [false, false, false, 'none', false, true, true]);
  assert.match(r.reason, /run 2/);
});

test('#1360 只改畫面：tree 相同但第一個 parent 不同：補跑畫面的部分', async () => {
  const r = await plan({ env: devPush, api: uiMergeTested({ xFirstParent: 'P2' }) });
  assert.deepEqual(decisions(r), [true, false, true, 'affected', true, true, true]);
});

test('#1360 完整測試的依據不要求第一個 parent 相同（它測整份內容）', async () => {
  const api = testedMergeApi({ xParents: ['D2', 'H'] });
  const r = await plan({ env: { ...pushEnv('M'), REF_NAME: 'dev' }, api });
  assert.deepEqual([r.static, r.test, r.reuse], [false, false, true]);
});

test('#1360 ci-deploy.yml 的 run-name：pull_request 帶合併 commit，其他事件用 GitHub 的預設標題', () => {
  const yml = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../.github/workflows/ci-deploy.yml'), 'utf8');
  const line = yml.split('\n').find((l) => l.startsWith('run-name:'));
  assert.equal(line, "run-name: ${{ github.event_name == 'pull_request' && format('[merge:{0}] {1}', github.sha, github.event.pull_request.title) || '' }}");
});
