import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decidePullRequest, findEvidence, isDocsOnly, judgeRunJobs, plan } from './plan.mjs';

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
const prEnv = { EVENT_NAME: 'pull_request', REPO: repo, PR_NUMBER: '7', PR_DRAFT: 'false' };

test('文件判斷：Markdown 與 docs/ 是文件', () => {
  assert.equal(isDocsOnly(['README.md', 'docs/ui/a.png', 'docs/manual/x.md', 'notes/todo.md']), true);
});

test('文件判斷：測試會讀的檔、程式碼目錄下的 Markdown 與空清單不算文件', () => {
  for (const p of ['GLOSSARY.md', 'AGENTS.md', 'DESIGN.md', '.github/pr-review-prompt.md', 'docs/agents/implementing.md',
    'docs/research/asset-mgmt-platform/legal-sources/management-notice-text.md', 'src/lib/README.md', 'src/a.ts', 'package.json']) {
    assert.equal(isDocsOnly(['docs/a.md', p]), false, p);
  }
  assert.equal(isDocsOnly([]), false);
});

test('情況 1：draft 的 PR 略過 static 與 test', () => {
  const r = decidePullRequest({ draft: true, paths: ['src/a.ts'] });
  assert.deepEqual([r.static, r.test, r.reuse], [false, false, false]);
});

test('情況 2：只改文件的 PR 略過 test，static 照跑', async () => {
  const api = async (path) => (path.includes('page=1') ? [{ filename: 'docs/a.md' }, { filename: 'b.md', previous_filename: 'c.md' }] : []);
  const r = await plan({ env: prEnv, api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, false, false]);
});

test('情況 2：從 src 改名成 docs 下的檔仍然算程式碼改動', async () => {
  const api = async () => [{ filename: 'docs/a.md', previous_filename: 'src/a.ts' }];
  const r = await plan({ env: prEnv, api });
  assert.deepEqual([r.static, r.test], [true, true]);
});

test('情況 3：有程式碼改動的 ready PR 跑全部', async () => {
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

test('情況 4：推 dev 的合併 commit，第二個 parent 的 tree 相同而且測試過：略過', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { H: [{ id: 1, jobs: tested }] },
  });
  const r = await plan({ env: pushEnv('M'), api });
  assert.deepEqual([r.static, r.test, r.reuse], [false, false, true]);
  assert.match(r.reason, /parent H/);
});

test('情況 4：同一個 commit 推 demo，依據是推 dev 那次略過測試的 run（鏈條）', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { M: [{ id: 2, jobs: reused }], H: [{ id: 1, jobs: tested }] },
  });
  const r = await plan({ env: pushEnv('M', 3), api });
  assert.deepEqual([r.static, r.test, r.reuse], [false, false, true]);
  assert.match(r.reason, /同一個 commit/);
});

test('情況 4：parent 的 tree 不同（有人直接推 dev）：跑全部', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D'] }, D: { tree: 'T0' } },
    runs: { D: [{ id: 1, jobs: tested }] },
  });
  const r = await plan({ env: pushEnv('M'), api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('情況 4：tree 相同但 parent 的 run 是 draft 或只改文件：跑全部', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: ['D', 'H'] }, D: { tree: 'T0' }, H: { tree: 'T' } },
    runs: { H: [{ id: 1, jobs: skippedDraft }, { id: 2, jobs: docsOnly }] },
  });
  const r = await plan({ env: pushEnv('M'), api });
  assert.deepEqual([r.static, r.test, r.reuse], [true, true, false]);
});

test('情況 4：依據的 run 就是目前這次 run 或來自別的 repo：不算', async () => {
  const api = fakeApi({
    commits: { M: { tree: 'T', parents: [] } },
    runs: { M: [{ id: 3, jobs: tested }, { id: 4, jobs: tested, repo: 'x/fork' }] },
  });
  assert.equal(await findEvidence({ repo, sha: 'M', runId: 3, api }), null);
});

test('情況 4：查詢失敗：跑全部', async () => {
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
