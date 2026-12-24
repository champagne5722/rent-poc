// #1364 第 5 輪的測試：閘門只解析一次。
// `checkMergeForm(command)` 判定是准許的合併時，CI 檢查（含 decideMerge 的 auto）、S2-06、S2-10 都用它給的編號、repo、auto，
// 不各自重切原始指令。例：`# Don't wait for CI` 換行 `gh pr merge 5 --auto --merge`，CI 檢查與 S2-06 原本取不到編號而放行；
// `gh pr merge 5 --merge # 不用 --auto`，註解裡的 --auto 原本被當成旗標。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import spreadCheck from './adr-spread-checks.mjs';
import { makeMergeChecks } from './checkpoint-gate.mjs';
import { decideCheckpoints } from './checkpoint-lib.mjs';
import { checkMergeForm } from './merge-form.mjs';
import reviewCheck from './review-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const bash = (command, extra = {}) => ({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...extra });

const HEAD = 'a'.repeat(40);
const VIEW = JSON.stringify({ number: 5, state: 'OPEN', baseRefName: 'dev', headRefOid: HEAD, labels: [], comments: [], mergeCommit: null, body: '' });
const REQUIRED = '{"data":{"repository":{"pullRequest":{"baseRef":{"branchProtectionRule":{"requiredStatusCheckContexts":["check"]}}}}}}';

/** 假的 gh：把每次呼叫的參數記進檔案。pr checks 回「還在跑」，必要檢查含 check。 */
function fakeGh(checksBody) {
  const dir = tmp('fakegh');
  const log = path.join(dir, 'calls.log');
  const script = [
    '#!/bin/sh',
    `echo "$@" >> ${log}`,
    'case "$*" in',
    `  *"pr checks"*) ${checksBody};;`,
    `  *graphql*) echo '${REQUIRED}';;`,
    `  *"pr view"*) echo '${VIEW}';;`,
    "  *\"/files\"*) echo '[[]]';;",
    "  *compare*) echo '{\"files\":[]}';;",
    '  *) exit 1;;',
    'esac',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'gh'), `${script}\n`, { mode: 0o755 });
  return { dir, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []), reset: () => fs.rmSync(log, { force: true }) };
}
const PENDING = `echo '[{"name":"check","bucket":"pending","state":"QUEUED"}]'; exit 8`;

/** 從 `pr checks|view <編號> [-R repo] …` 取編號與 repo。 */
function target(line, verb) {
  const t = line.split(' ');
  const i = t.indexOf(verb);
  const selector = t[i + 1] && !t[i + 1].startsWith('-') ? t[i + 1] : null;
  const r = t.indexOf('-R');
  return { selector, repo: r >= 0 ? t[r + 1] : null };
}

const PREFIXES = ['', 'cd /x && ', 'FOO=1 ', 'PATH=/opt/homebrew/bin:$PATH ', 'GH_TOKEN="$(gh auth token)" ', "# it's a comment\n", "# don't wait for CI\n", '# say "hello\n', 'echo hi; ', 'git push\n'];
const SUFFIXES = ['', ' # note', " # don't", ' # 不用 --auto', ' 2>&1 | tail -2'];
const MERGES = [
  ['gh pr merge 5 --auto --merge', { selector: '5', repo: null, auto: true }],
  ['gh pr merge 5 --merge --subject "合併 #1：x（PR 5）"', { selector: '5', repo: null, auto: false }],
  ['gh pr merge https://github.com/a/b/pull/5 --merge', { selector: 'https://github.com/a/b/pull/5', repo: null, auto: false, formRepo: 'a/b' }],
  ['gh pr -R a/b merge 5 --auto', { selector: '5', repo: 'a/b', auto: true }],
  ['gh pr merge 5 -R a/b --squash', { selector: '5', repo: 'a/b', auto: false }],
  ['gh pr merge --subject="x 1364" --auto 5', { selector: '5', repo: null, auto: true }],
];

test('[H1] 閘門只解析一次：准許的寫法，CI 檢查、S2-06、S2-10 查的編號與 repo 相同，auto 與指令一致', async () => {
  const g = fakeGh(PENDING);
  const savedPath = process.env.PATH;
  process.env.PATH = `${g.dir}:${savedPath}`;
  process.env.SKILL_FLOW_MERGE_TIMEOUT_MS = '3000';
  let n = 0;
  try {
    for (const prefix of PREFIXES) {
      for (const [merge, want] of MERGES) {
        for (const suffix of SUFFIXES) {
          const command = `${prefix}${merge}${suffix}`;
          const form = checkMergeForm(command);
          assert.equal(form.kind, 'merge', command);
          assert.deepEqual([form.selector, form.repo, form.auto], [want.selector, want.formRepo ?? want.repo, want.auto], command);
          const event = bash(command, { cwd: process.cwd() });
          g.reset();
          const ci = decideCheckpoints(event, REAL_MAP, { mergeChecks: makeMergeChecks(event, process.env) });
          const merged = ci.find((r) => r.checkpoint === 'merge');
          // auto 與指令一致：auto 時 GitHub 只等必要檢查（放行），不是 auto 時 CI 還在跑要擋下
          assert.deepEqual([merged.action, merged.reason], want.auto ? ['allow', 'auto-waits-required'] : ['block', 'ci-incomplete'], command);
          await spreadCheck.evaluate(event);
          await reviewCheck.evaluate(event);
          const lines = g.calls();
          const checks = lines.filter((l) => l.startsWith('pr checks')).map((l) => target(l, 'checks'));
          const views = lines.filter((l) => l.startsWith('pr view'));
          const spread = views.filter((l) => l.includes('--json number,body')).map((l) => target(l, 'view'));
          const review = views.filter((l) => l.includes('--json number,state')).map((l) => target(l, 'view'));
          for (const [name, got] of [['CI 檢查', checks], ['S2-06', spread], ['S2-10', review]]) {
            assert.equal(got.length, 1, `${name} 沒有查到：${command}\n${lines.join('\n')}`);
            assert.deepEqual(got[0], { selector: want.selector, repo: want.repo }, `${name}：${command}`);
          }
          n += 1;
        }
      }
    }
  } finally {
    process.env.PATH = savedPath;
    delete process.env.SKILL_FLOW_MERGE_TIMEOUT_MS;
  }
  assert.ok(n >= 250, `語料有 ${n} 個`);
});

function runGate(event, ghBody) {
  const bin = tmp('fakegh');
  const logDir = tmp('log');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${ghBody}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATE], { input: JSON.stringify(event), encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_ROOT: logDir } });
  const f = path.join(logDir, `${event.session_id}.decisions.jsonl`);
  return { ...r, records: fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] };
}
// 只有對編號 5 查時，CI 才失敗。沒有編號就查到別的東西、回通過：這是舊的錯誤行為。
const FAIL_FOR_5 = `case "$*" in *"pr checks 5"*) echo '[{"name":"test","bucket":"fail","state":"FAILURE"},{"name":"check","bucket":"pending","state":"QUEUED"}]'; exit 1;; *"pr checks"*) echo '[{"name":"check","bucket":"pass","state":"SUCCESS"}]';; *) exit 1;; esac`;

test("[H2] CLI：`# Don't wait for CI` 換行 `gh pr merge 5 --auto --merge`，CI 失敗時擋下（原本取不到編號而放行）", () => {
  const r = runGate(bash("# Don't wait for CI\ngh pr merge 5 --auto --merge"), FAIL_FOR_5);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /CI 還沒全部通過/);
  const rec = r.records.find((x) => x.type === 'checkpoint');
  assert.deepEqual([rec.reason, rec.action], ['ci-incomplete', 'block']);
});

// CI 還在跑、必要檢查含 check：auto 時放行，不是 auto 時擋下
const PENDING_FOR_5 = `case "$*" in *graphql*) echo '${REQUIRED}';; *"pr checks 5"*) echo '[{"name":"check","bucket":"pending","state":"QUEUED"}]'; exit 8;; *) exit 1;; esac`;

test('[H3] CLI：`gh pr merge 5 --merge # 不用 --auto`，註解裡的 --auto 不算旗標，CI 還在跑時擋下', () => {
  const r = runGate(bash('gh pr merge 5 --merge # 不用 --auto'), PENDING_FOR_5);
  assert.equal(r.status, 2, r.stderr);
  const rec = r.records.find((x) => x.type === 'checkpoint');
  assert.deepEqual([rec.reason, rec.action], ['ci-incomplete', 'block']);
  const auto = runGate(bash('gh pr merge 5 --auto --merge # 等 CI'), PENDING_FOR_5);
  assert.equal(auto.records.find((x) => x.type === 'checkpoint').reason, 'auto-waits-required', '真的有 --auto 時照舊放行');
});

test('[H4] 不准許的寫法與非合併的指令：makeMergeChecks 不另外猜編號', () => {
  const event = bash('gh pr merge $N --merge');
  const checks = makeMergeChecks(event, process.env);
  assert.equal(typeof checks, 'function');
  const op = { kind: 'merge', text: 'gh pr merge $N --merge', cwd: '/x' };
  const g = fakeGh('echo "[]"');
  const saved = process.env.PATH;
  process.env.PATH = `${g.dir}:${saved}`;
  try {
    const r = checks(op);
    assert.ok(['complete', 'unknown'].includes(r.status));
  } finally {
    process.env.PATH = saved;
  }
});
