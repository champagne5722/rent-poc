// 自動更新示範站（#1245）的測試。GitHub API 與 git push 用替身，其餘是真的程式。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PROBLEMS, deploy, promote, report } from './auto-deploy-demo.mjs';
import { acceptanceOutcome } from './demo-acceptance-core.mjs';

const REPO = 'o/r';
const sha = (n) => String(n).padStart(40, '0');
const job = (name, conclusion = 'success') => ({ name, conclusion });
const REUSED = [job('plan'), job('reuse'), job('check'), job('image'), job('static', 'skipped')];

// dev 的歷史是 1、2、3…（數字越大越新）。demo 停在 demo，extra 代表 demo 有 dev 沒有的 commit
function fakeRepo({ dev = 3, demo = 1, runs = [], jobs = {}, extra = false, offHistory = [] }) {
  const calls = [];
  const at = (ref) => (ref === 'dev' ? dev : ref === 'demo' ? demo : Number(ref));
  const api = async (path) => {
    calls.push(path);
    const compare = path.match(/\/compare\/(\w+)\.\.\.(\w+)$/);
    if (compare) {
      const [base, head] = [at(compare[1]), at(compare[2])];
      const off = extra && compare[1] === 'demo' ? 1 : 0;
      const stray = offHistory.includes(base) || offHistory.includes(head) ? 1 : 0;
      const ahead = Math.max(0, head - base) + stray;
      const behind = Math.max(0, base - head) + off + stray;
      return { ahead_by: ahead, behind_by: behind };
    }
    const jobsOf = path.match(/\/runs\/(\d+)\/jobs/);
    if (jobsOf) return { jobs: jobs[jobsOf[1]] ?? REUSED };
    if (path.includes('/workflows/ci-deploy.yml/runs?')) return { workflow_runs: runs };
    throw new Error(`沒有預期的查詢 ${path}`);
  };
  return { api, calls };
}
const run = (n, over = {}) => ({ id: n * 10, run_number: n, head_sha: sha(n), head_branch: 'dev', event: 'push', status: 'completed', conclusion: 'success', ...over });

async function runPromote(repo, { enabled = 'true', pushError } = {}) {
  const { api, calls } = fakeRepo(repo);
  const pushed = [];
  const push = (target) => {
    pushed.push(target);
    if (pushError) throw Object.assign(new Error('git push 失敗'), { stderr: pushError });
  };
  const result = await promote({ env: { AUTO_DEPLOY_DEMO: enabled, REPO }, api, push });
  return { result, pushed, calls };
}

for (const enabled of ['', 'false', undefined, 'TRUE']) {
  test(`開關是 ${JSON.stringify(enabled)}：不推 demo，也不查任何東西`, async () => {
    // undefined 會觸發預設值，所以直接呼叫
    const { api, calls } = fakeRepo({ runs: [run(3)] });
    const pushed = [];
    const result = await promote({ env: { AUTO_DEPLOY_DEMO: enabled, REPO }, api, push: (s) => pushed.push(s) });
    assert.deepEqual(pushed, []);
    assert.deepEqual(calls, []);
    assert.equal(result.sha, '');
    assert.equal(result.problem, '');
  });
}

test('開關打開、dev 最新版檢查通過：推送那一版', async () => {
  const { result, pushed } = await runPromote({ runs: [run(3), run(2)] });
  assert.deepEqual(pushed, [sha(3)]);
  assert.equal(result.sha, sha(3));
  assert.equal(result.problem, '');
});

test('接連合併：最新版檢查失敗時，部署次新而且通過的版本', async () => {
  const { pushed } = await runPromote({ dev: 4, runs: [run(4, { conclusion: 'failure' }), run(3), run(2)] });
  assert.deepEqual(pushed, [sha(3)]);
});

test('執行紀錄沒有照新舊排列時，仍然選最新的版本', async () => {
  const { pushed } = await runPromote({ runs: [run(2), run(3)] });
  assert.deepEqual(pushed, [sha(3)]);
});

for (const [name, over] of [
  ['檢查失敗', { conclusion: 'failure' }],
  ['檢查被取消', { conclusion: 'cancelled' }],
  ['檢查被略過', { conclusion: 'skipped' }],
  ['檢查還沒跑完', { status: 'in_progress', conclusion: null }],
  ['不是推送 dev 的執行（PR）', { event: 'pull_request' }],
  ['不是 dev 分支的執行', { head_branch: 'demo' }],
]) {
  test(`${name}：不推送，也不算問題`, async () => {
    const { result, pushed } = await runPromote({ runs: [run(3, over)] });
    assert.deepEqual(pushed, []);
    assert.equal(result.problem, '');
  });
}

for (const [name, jobs] of [
  ['check 失敗', [job('reuse'), job('check', 'failure'), job('image')]],
  ['check 被略過', [job('reuse'), job('check', 'skipped'), job('image')]],
  ['image 被略過', [job('reuse'), job('check'), job('image', 'skipped')]],
  ['image 被取消', [job('reuse'), job('check'), job('image', 'cancelled')]],
  ['沒有 image 工作', [job('reuse'), job('check')]],
  ['沒有真的跑過測試，也沒有沿用的依據', [job('static'), job('check'), job('image'), job('test (1/12)', 'skipped')]],
]) {
  test(`執行的結論是成功，但${name}：不推送`, async () => {
    const { pushed } = await runPromote({ runs: [run(3)], jobs: { 30: jobs } });
    assert.deepEqual(pushed, []);
  });
}

test('demo 已是同一版：不推送', async () => {
  const { result, pushed } = await runPromote({ dev: 3, demo: 3, runs: [run(3), run(2)] });
  assert.deepEqual(pushed, []);
  assert.equal(result.problem, '');
});

test('通過檢查的版本比 demo 舊：不推送，不倒退', async () => {
  const { result, pushed } = await runPromote({ dev: 4, demo: 3, runs: [run(4, { conclusion: 'failure' }), run(2)] });
  assert.deepEqual(pushed, []);
  assert.equal(result.problem, '');
});

test('demo 有 dev 沒有的 commit：不推送，回報 diverged', async () => {
  const { result, pushed } = await runPromote({ extra: true, runs: [run(3)] });
  assert.deepEqual(pushed, []);
  assert.equal(result.sha, '');
  assert.equal(result.problem, 'diverged');
});

test('通過檢查的 commit 已不在 dev 的歷史裡：跳過它', async () => {
  const { pushed } = await runPromote({ runs: [run(9), run(3)], offHistory: [9] });
  assert.deepEqual(pushed, [sha(3)]);
});

for (const [stderr, problem] of [
  ["! [remote rejected] demo (refusing to allow a GitHub App to create or update workflow `.github/workflows/ci-deploy.yml` without `workflows` permission)", 'workflow-permission'],
  ['fatal: unable to access', 'push'],
]) {
  test(`推送被拒絕（${problem}：${stderr.slice(0, 40)}）：回報種類與沒推成的版本`, async () => {
    const { result } = await runPromote({ runs: [run(3)] }, { pushError: stderr });
    assert.equal(result.sha, sha(3));
    assert.equal(result.problem, problem);
  });
}

// 啟動部署：替身記住有沒有啟動，啟動後列表多出一次執行。progress 是每次查詢回傳的狀態，'error' 代表那次查詢失敗
const DEPLOYED = [job('check'), job('image'), job('deploy'), job('acceptance / acceptance')];
async function runDeploy({ dispatchFails = false, appears = true, progress = ['completed'], jobs = DEPLOYED, existing = [] } = {}) {
  const dispatched = [];
  let polls = 0;
  let clock = 0;
  const api = async (path, body) => {
    if (path.endsWith('/dispatches')) {
      if (dispatchFails) throw new Error('HTTP 403');
      dispatched.push({ path, body });
      return null;
    }
    if (path.includes('/runs?')) {
      assert.match(path, new RegExp(`head_sha=${sha(3)}`));
      assert.match(path, /event=workflow_dispatch/);
      assert.match(path, /branch=demo/); // 同一個 commit 在 dev 手動啟動的執行不算
      return { workflow_runs: [...(dispatched.length > 0 && appears ? [{ id: 777 }] : []), ...existing] };
    }
    if (path.endsWith('/runs/777')) {
      const status = progress[Math.min(polls, progress.length - 1)];
      polls += 1;
      if (status === 'error') throw new Error('HTTP 502');
      return { status };
    }
    if (path.includes('/runs/777/jobs')) return { jobs };
    throw new Error(`沒有預期的查詢 ${path}`);
  };
  const result = await deploy({ env: { REPO, SHA: sha(3) }, api, now: () => clock, sleep: async (ms) => { clock += ms; } });
  return { result, dispatched };
}

test('推送之後，在 demo 分支啟動 ci-deploy，部署與驗收都成功就沒有問題', async () => {
  const { result, dispatched } = await runDeploy({ progress: ['queued', 'in_progress', 'completed'] });
  assert.deepEqual(dispatched, [{ path: 'repos/o/r/actions/workflows/ci-deploy.yml/dispatches', body: { ref: 'demo' } }]);
  assert.deepEqual(result, { runId: '777', problem: '' });
});

test('同一版之前手動部署過：等的是這次啟動的執行，不是舊的', async () => {
  const { result } = await runDeploy({ existing: [{ id: 5 }] });
  assert.equal(result.runId, '777');
});

test('啟動被拒絕、啟動後找不到執行：回報 dispatch', async () => {
  assert.deepEqual((await runDeploy({ dispatchFails: true })).result, { runId: '', problem: 'dispatch' });
  assert.deepEqual((await runDeploy({ appears: false, existing: [{ id: 5 }] })).result, { runId: '', problem: 'dispatch' });
});

for (const [name, jobs, problem] of [
  ['部署前的檢查失敗', [job('check', 'failure'), job('image'), job('deploy', 'skipped'), job('acceptance', 'skipped')], 'check'],
  ['映像建置失敗', [job('check'), job('image', 'failure'), job('deploy', 'skipped'), job('acceptance', 'skipped')], 'check'],
  ['部署失敗', [job('check'), job('image'), job('deploy', 'failure'), job('acceptance', 'skipped')], 'deploy'],
  ['部署排隊時被取消', [job('check'), job('image'), job('deploy', 'cancelled'), job('acceptance', 'skipped')], 'deploy'],
  ['部署被略過', [job('check'), job('image'), job('deploy', 'skipped'), job('acceptance', 'skipped')], 'deploy'],
  ['驗收失敗', [job('check'), job('image'), job('deploy'), job('acceptance / acceptance', 'failure')], 'acceptance'],
  ['驗收沒有執行', [job('check'), job('image'), job('deploy')], 'acceptance'],
]) {
  test(`${name}：回報 ${problem}，並留下執行編號`, async () => {
    assert.deepEqual((await runDeploy({ jobs })).result, { runId: '777', problem });
  });
}

// #1445：驗收只有「這次沒驗」（點點簽沙盒額度保留給人）而沒有失敗時，驗收的結束碼是 0、不啟動補示範資料，
// 驗收工作因此成功，自動部署不回報失敗；有任何失敗時結束碼 1，驗收工作失敗，照舊回報 acceptance
test('驗收只有「這次沒驗」時，自動部署不回報失敗、不啟動補示範資料；有失敗時照舊回報 acceptance', async () => {
  const conclusionOf = (results) => (acceptanceOutcome(results, {}, { allowed: true }).exitCode === 0 ? 'success' : 'failure');
  const unverifiedOnly = [{ name: '登入', ok: true }, { name: '點點簽沙盒：簽完到合約生效', ok: false, unverified: true }, { name: '案件生命週期：入住點交', ok: false, unverified: true }];
  assert.equal(acceptanceOutcome(unverifiedOnly, {}, { allowed: true }).refill, false);
  const quiet = await runDeploy({ jobs: [job('check'), job('image'), job('deploy'), job('acceptance / acceptance', conclusionOf(unverifiedOnly))] });
  assert.equal(quiet.result.problem, '');
  const failing = [...unverifiedOnly, { name: '前台地圖', ok: false }];
  const loud = await runDeploy({ jobs: [job('check'), job('image'), job('deploy'), job('acceptance / acceptance', conclusionOf(failing))] });
  assert.equal(loud.result.problem, 'acceptance');
});

test('等待期間查詢偶爾失敗：繼續等，不誤報', async () => {
  assert.equal((await runDeploy({ progress: ['error', 'in_progress', 'error', 'completed'] })).result.problem, '');
});

test('一直等不到結束：回報 wait，不無限等', async () => {
  assert.deepEqual((await runDeploy({ progress: ['in_progress'] })).result, { runId: '777', problem: 'wait' });
  assert.deepEqual((await runDeploy({ progress: ['error'] })).result, { runId: '777', problem: 'wait' });
});

// 開票：替身保存票與留言，連續呼叫 report 就能看到第二次的行為
function fakeIssues(initial = []) {
  const issues = [...initial];
  const comments = [];
  const api = async (path, body) => {
    const comment = path.match(/\/issues\/(\d+)\/comments$/);
    if (comment) return comments.push({ number: Number(comment[1]), body: body.body });
    if (path === 'repos/o/r/issues') {
      issues.push({ number: 100 + issues.length, state: 'open', user: { login: 'github-actions[bot]' }, ...body });
      return null;
    }
    const page = Number(path.match(/issues\?state=open&per_page=100&page=(\d+)$/)?.[1]);
    assert.ok(page, `沒有預期的查詢 ${path}`);
    return issues.filter((i) => i.state === 'open').slice((page - 1) * 100, page * 100);
  };
  return { api, issues, comments };
}
const REPORT_ENV = { REPO, SERVER_URL: 'https://github.com', RUN_ID: '555', PROMOTE_RESULT: 'success', PROMOTE_PROBLEM: '', DEPLOY_RESULT: 'failure', DEPLOY_PROBLEM: 'acceptance', DEPLOY_RUN_ID: '777', SHA: sha(3) };

test('驗收失敗：開一張票，附兩次執行紀錄的連結與版本', async () => {
  const { api, issues, comments } = fakeIssues();
  await report({ env: REPORT_ENV, api });
  assert.equal(issues.length, 1);
  assert.equal(comments.length, 0);
  assert.match(issues[0].title, /部署後驗收沒有通過/);
  assert.match(issues[0].body, /https:\/\/github\.com\/o\/r\/actions\/runs\/777/);
  assert.match(issues[0].body, /https:\/\/github\.com\/o\/r\/actions\/runs\/555/);
  assert.match(issues[0].body, new RegExp(sha(3)));
  assert.deepEqual(issues[0].labels, ['needs-triage']);
});

test('同一種問題再發生：在原來的票留言，不再開票；不同種問題另外開票', async () => {
  const { api, issues, comments } = fakeIssues();
  await report({ env: REPORT_ENV, api });
  await report({ env: { ...REPORT_ENV, DEPLOY_RUN_ID: '888' }, api });
  assert.equal(issues.length, 1);
  assert.equal(comments.length, 1);
  assert.equal(comments[0].number, issues[0].number);
  assert.match(comments[0].body, /actions\/runs\/888/);
  await report({ env: { ...REPORT_ENV, DEPLOY_PROBLEM: 'deploy' }, api });
  assert.equal(issues.length, 2);
});

test('原來的票已關閉後再發生：開新的票', async () => {
  const { api, issues } = fakeIssues();
  await report({ env: REPORT_ENV, api });
  issues[0].state = 'closed';
  await report({ env: REPORT_ENV, api });
  assert.equal(issues.length, 2);
});

test('開著的票超過一頁：仍然找得到原來的票', async () => {
  const { api, issues, comments } = fakeIssues(Array.from({ length: 150 }, (_, n) => ({ number: n + 1, state: 'open', user: { login: 'someone' }, body: null })));
  await report({ env: REPORT_ENV, api });
  await report({ env: REPORT_ENV, api });
  assert.equal(issues.length, 151);
  assert.equal(comments.length, 1);
});

test('別人開的票抄了辨認用的標記：不當成原來的票', async () => {
  const first = fakeIssues();
  await report({ env: REPORT_ENV, api: first.api });
  const { api, issues, comments } = fakeIssues([{ number: 1, state: 'open', user: { login: 'someone' }, body: first.issues[0].body }]);
  await report({ env: REPORT_ENV, api });
  assert.equal(issues.length, 2);
  assert.equal(comments.length, 0);
});

for (const [name, env, title] of [
  ['demo 有 dev 沒有的 commit', { PROMOTE_RESULT: 'failure', PROMOTE_PROBLEM: 'diverged', DEPLOY_RESULT: 'skipped', DEPLOY_PROBLEM: '' }, /demo 有 dev 沒有的 commit/],
  ['推送的工作異常結束，沒有留下種類', { PROMOTE_RESULT: 'failure', PROMOTE_PROBLEM: '', DEPLOY_RESULT: 'skipped', DEPLOY_PROBLEM: '' }, /挑選版本/],
  ['推送的工作被取消或逾時，沒有留下種類', { PROMOTE_RESULT: 'cancelled', PROMOTE_PROBLEM: '', DEPLOY_RESULT: 'skipped', DEPLOY_PROBLEM: '' }, /挑選版本/],
  ['等待的工作被取消或逾時，沒有留下種類', { DEPLOY_RESULT: 'cancelled', DEPLOY_PROBLEM: '' }, /等不到/],
]) {
  test(`${name}：也會開票`, async () => {
    const { api, issues } = fakeIssues();
    await report({ env: { ...REPORT_ENV, SHA: '', DEPLOY_RUN_ID: '', ...env }, api });
    assert.equal(issues.length, 1);
    assert.match(issues[0].title, title);
    assert.doesNotMatch(issues[0].body, /undefined|runs\/\s/);
  });
}

test('沒有問題：不開票', async () => {
  const { api, issues } = fakeIssues();
  await report({ env: { ...REPORT_ENV, DEPLOY_RESULT: 'success', DEPLOY_PROBLEM: '' }, api });
  assert.equal(issues.length, 0);
});

test('票與留言只有固定句子、版本與連結：輸入夾帶的其他內容不會寫進去', async () => {
  const leak = 'ghs_secretToken user@example.com';
  const { api, issues, comments } = fakeIssues();
  const env = { ...REPORT_ENV, SHA: leak, DEPLOY_RUN_ID: leak, DEPLOY_PROBLEM: leak, GH_TOKEN: leak };
  await report({ env, api });
  await report({ env, api });
  const text = JSON.stringify([issues, comments]);
  assert.equal(issues.length, 1);
  assert.equal(comments.length, 1);
  assert.doesNotMatch(text, /ghs_|user@example/);
});

test('每一種問題都寫了發生什麼與怎麼處理，不含 email', () => {
  for (const [kind, { title, action }] of Object.entries(PROBLEMS)) {
    assert.ok(title && action, kind);
    assert.doesNotMatch(title + action, /@/, kind);
  }
});

// 從命令列跑 promote：真的 git push 推到本機的 bare repo，gh 是固定回應的替身
function cli(t, { enabled, demoMovedElsewhere = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'auto-deploy-demo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const work = join(dir, 'work');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', join(dir, 'origin.git')]);
  execFileSync('git', ['init', '-q', '-b', 'dev', work]);
  git('remote', 'add', 'origin', join(dir, 'origin.git'));
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const old = git('rev-parse', 'HEAD');
  git('push', '-q', 'origin', `${old}:refs/heads/demo`);
  git('commit', '-q', '--allow-empty', '-m', 'two');
  const latest = git('rev-parse', 'HEAD');
  if (demoMovedElsewhere) {
    // API 查完之後，demo 被別人推成 dev 沒有的 commit
    git('checkout', '-q', '-b', 'other', old);
    git('commit', '-q', '--allow-empty', '-m', 'other');
    git('push', '-q', 'origin', 'other:refs/heads/demo');
  }
  const before = git('ls-remote', 'origin', 'refs/heads/demo').slice(0, 40);
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
case "$2" in
  *jobs*) echo '${JSON.stringify({ jobs: REUSED })}' ;;
  *runs\\?*) echo '${JSON.stringify({ workflow_runs: [{ ...run(2), head_sha: latest }] })}' ;;
  */compare/${latest}...dev) echo '{"ahead_by":0,"behind_by":0}' ;;
  */compare/demo...dev)
    # 第一次查時 demo 還沒被更新，推送被拒之後重查才看得到實際狀態
    if [ -e "${dir}/asked" ]; then echo '{"ahead_by":1,"behind_by":${demoMovedElsewhere ? 1 : 0}}'; else echo '{"ahead_by":1,"behind_by":0}'; fi
    touch "${dir}/asked" ;;
  *) echo '{"ahead_by":1,"behind_by":0}' ;;
esac
`);
  chmodSync(gh, 0o755);
  const output = join(dir, 'output');
  const done = spawnSync(process.execPath, [fileURLToPath(new URL('./auto-deploy-demo.mjs', import.meta.url)), 'promote'], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, AUTO_DEPLOY_DEMO: enabled, REPO, GITHUB_OUTPUT: output },
  });
  return { status: done.status, log: done.stdout + done.stderr, output: readFileSync(output, 'utf8'), before, after: git('ls-remote', 'origin', 'refs/heads/demo').slice(0, 40), latest };
}

test('命令列：開關打開時，demo 分支真的快轉到通過檢查的版本', (t) => {
  const r = cli(t, { enabled: 'true' });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.after, r.latest);
  assert.match(r.output, new RegExp(`^sha=${r.latest}$`, 'm'));
});

test('命令列：開關關閉時，demo 分支不變', (t) => {
  const r = cli(t, { enabled: '' });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.after, r.before);
  assert.match(r.output, /^sha=$/m);
});

test('命令列：推送前一刻 demo 變成 dev 沒有的 commit，git 拒絕，demo 不被蓋掉', (t) => {
  const r = cli(t, { enabled: 'true', demoMovedElsewhere: true });
  assert.equal(r.status, 1);
  assert.equal(r.after, r.before);
  assert.match(r.output, /^problem=diverged$/m);
});

// 查完之後、推送之前，demo 被別人更新。推送被拒時替身才把 demo 換成 moved
for (const reject of ['! [rejected] demo (non-fast-forward)', '! [rejected] demo (fetch first)']) {
  for (const [name, moved, expected] of [
    ['已是同一版', { demo: 3 }, { sha: '', problem: '' }],
    ['已是較新的 dev 版本', { demo: 4 }, { sha: '', problem: '' }],
    ['有 dev 沒有的 commit', { demo: 2, extra: true }, { sha: sha(3), problem: 'diverged' }],
  ]) {
    test(`推送被拒（${reject.slice(18)}），重查發現 demo ${name}：${expected.problem || '不算問題'}`, async () => {
      let repo = fakeRepo({ dev: 4, runs: [run(3)] });
      const result = await promote({
        env: { AUTO_DEPLOY_DEMO: 'true', REPO },
        api: (path) => repo.api(path),
        push: () => {
          repo = fakeRepo({ dev: 4, runs: [run(3)], ...moved });
          throw Object.assign(new Error('git push 失敗'), { stderr: reject });
        },
        log: () => {},
      });
      assert.deepEqual(result, expected);
    });
  }
}

// 外部程式的錯誤原文帶有機密時，紀錄只能有狀態碼與固定分類
test('命令列：API 失敗時印出 HTTP 狀態碼，不印錯誤原文', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-deploy-demo-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'gh'), '#!/bin/sh\necho "gh: leak-secret user@example.com (HTTP 403)" >&2\necho leak-secret\nexit 1\n');
  chmodSync(join(dir, 'gh'), 0o755);
  for (const step of ['promote', 'deploy']) {
    const done = spawnSync(process.execPath, [fileURLToPath(new URL('./auto-deploy-demo.mjs', import.meta.url)), step], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, AUTO_DEPLOY_DEMO: 'true', REPO, SHA: sha(3), GITHUB_OUTPUT: '' },
    });
    const log = done.stdout + done.stderr;
    assert.equal(done.status, 1, step);
    assert.match(log, /HTTP 403/, step);
    assert.doesNotMatch(log, /leak-secret|user@example/, step);
  }
});

test('推送失敗時，紀錄印出固定分類，不印錯誤原文', async () => {
  const lines = [];
  const { api } = fakeRepo({ runs: [run(3)] });
  const push = () => { throw Object.assign(new Error('leak-secret'), { stderr: 'fatal: leak-secret' }); };
  await promote({ env: { AUTO_DEPLOY_DEMO: 'true', REPO }, api, push, log: (line) => lines.push(line) });
  assert.deepEqual(lines, ['推送 demo 被拒絕，分類：push']);
});
