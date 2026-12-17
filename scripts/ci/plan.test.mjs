import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { CODE, DOCS, HARNESS, classifyPath, classifyPaths, decidePullRequest, findEvidence, judgeRunJobs, plan, summarize } from './plan.mjs';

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
    if (m) return { workflow_runs: (runs[m[1]] ?? []).map((r) => ({ id: r.id, head_repository: { full_name: r.repo ?? repo } })) };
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
  for (const p of ['.claude/skills/x/SKILL.md', 'scripts/hooks/guard-heavy.mjs', 'scripts/hooks/skill-flow/skill-map.json',
    'scripts/ci/pr-review.mjs', 'scripts/ci/pr-review-core.mjs', 'scripts/ci/pr-review.test.mjs', 'scripts/ci/review-deps/a.mjs',
    'docs/agents/implementing.md', 'AGENTS.md', 'CLAUDE.md', '.mcp.json', '.diagram-design',
    '.github/workflows/skill-flow-check.yml', '.github/workflows/pr-review.yml', '.github/pr-review-prompt.md']) {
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
  assert.match(check, /\n    needs: \[plan, static, test, usability, slop, reuse\]\n/);
  assert.doesNotMatch(check, /needs\.image/);
});

test('usability 工作（#792）跟 test 用同一個 plan 決定，check 依同一個決定檢查它', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const usability = yml.slice(yml.indexOf('\n  usability:\n'), yml.indexOf('\n  check:\n'));
  assert.match(usability, /\n    needs: plan\n/);
  assert.match(usability, /\n    if: \$\{\{ needs\.plan\.outputs\.test == 'true' \}\}\n/);
  assert.match(usability, /run-e2e\.sh flows e2e\/flows\/usability\.e2e\.ts/);
  const check = yml.slice(yml.indexOf('\n  check:\n'), yml.indexOf('\n  image:\n'));
  assert.match(check, /expect usability "\$PLAN_TEST" "\$USABILITY_RESULT"/);
});

test('slop 工作（#800）跟 test 用同一個 plan 決定，check 依同一個決定檢查它，只跑檢查腳本', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  const slop = yml.slice(yml.indexOf('\n  slop:\n'), yml.indexOf('\n  # 彙整工作'));
  assert.match(slop, /\n    needs: plan\n/);
  assert.match(slop, /\n    if: \$\{\{ needs\.plan\.outputs\.test == 'true' \}\}\n/);
  assert.match(slop, /run: node scripts\/ci\/check-impeccable-slop\.mjs\n/);
  const check = yml.slice(yml.indexOf('\n  check:\n'), yml.indexOf('\n  image:\n'));
  assert.match(check, /SLOP_RESULT: \$\{\{ needs\.slop\.result \}\}/);
  assert.match(check, /expect slop "\$PLAN_TEST" "\$SLOP_RESULT"/);
});

test('workflow 檔用註解說明三個新增的略過條件', async () => {
  const yml = await readFile(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url), 'utf8');
  for (const part of ['新增的略過條件 1', '新增的略過條件 2', '新增的略過條件 3', 'skill-flow-tests', '第一個 parent']) {
    assert.ok(yml.includes(part), part);
  }
});
