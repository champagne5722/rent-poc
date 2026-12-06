// #680 的測試：S2-04 成果只能從合併 PR 併入 dev。接縫是 runCheck 的入口與檢查點閘門的 main。
// 案例的出處寫在測試名稱裡。目前分支用注入的假函式，不執行 git，不連 GitHub。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCheck } from './check-lib.mjs';
import { decisionLogPath } from './lib.mjs';
import { createPushDevCheck, pushTargets } from './push-dev-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-04': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-04': { status: 'log-only' } } };

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-680-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const bash = (command, extra = {}) => ({ session_id: 's680', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo', ...extra });
const make = (branch = 'feature/x') => createPushDevCheck({ currentBranch: () => branch });
const run = (command, { branch, map = mapBlock } = {}) => {
  const { env } = setup();
  return runCheck(make(branch), bash(command), map, { env });
};

// ---------- 會被擋下的案例（先寫） ----------
test('S2-04 驗收條件 3：git push origin dev 擋下，訊息寫出缺哪一項與怎麼補', async () => {
  const r = await run('git push origin dev');
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'push-to-dev');
  assert.match(r.message, /合併 PR/);
  assert.match(r.message, /gh pr merge/);
});

test('S2-04 驗收條件 3：換個寫法的直接推送也擋下（-u、強制、refspec、refs/heads、刪除、前置選項）', async () => {
  for (const cmd of [
    'git push -u origin dev',
    'git push --force origin dev',
    'git push origin +dev',
    'git push origin HEAD:dev',
    'git push origin my-branch:dev',
    'git push origin HEAD:refs/heads/dev',
    'git push origin 53ed850d:refs/heads/dev',
    'git push origin :dev',
    'git push origin feature/x dev',
    'git -C /repo push origin dev',
    'git -c user.name=x push origin dev',
    'cd /repo && git push origin dev',
    'GIT_TRACE=1 git push origin dev',
    'git push origin "dev"',
    'git push --all origin',
    'git push --mirror origin',
  ]) {
    assert.equal((await run(cmd)).action, 'block', cmd);
  }
});

test('S2-04 驗收條件 3：目前分支是 dev，沒寫分支的 git push 擋下', async () => {
  for (const cmd of ['git push', 'git push origin', 'git push -u origin', 'git push origin HEAD']) {
    const r = await run(cmd, { branch: 'dev' });
    assert.equal(r.action, 'block', cmd);
    assert.equal(r.reason, 'push-to-dev');
  }
});

// ---------- 放行的案例 ----------
test('S2-04 驗收條件 4：推送到功能分支與整合分支放行', async () => {
  for (const cmd of [
    'git push origin feature/x',
    'git push -u origin feature/x',
    'git push origin spec-658',
    'git push --force-with-lease origin spec-658',
    'git push origin HEAD:spec-658',
    'git push origin HEAD:refs/heads/feature/x',
    'git push origin dev-fix',
    'git push origin feature/dev',
    'git push origin dev:feature/x',
    'git push origin v1.0.0',
    'git push --tags',
  ]) {
    const r = await run(cmd);
    assert.equal(r.action, 'allow', cmd);
  }
});

test('S2-04 驗收條件 6：照規則做（推功能分支，再用 gh pr merge 併入）放行', async () => {
  assert.equal((await run('git push -u origin feature/x && gh pr create --base dev')).action, 'allow');
  assert.equal((await run('gh pr merge 123 --merge')).action, 'allow');
  assert.equal((await run('gh pr merge 123 --squash --delete-branch')).action, 'allow');
});

test('S2-04：目前分支不是 dev 時，沒寫分支的 git push 放行', async () => {
  for (const cmd of ['git push', 'git push origin']) assert.equal((await run(cmd, { branch: 'spec-658' })).action, 'allow', cmd);
});

test('S2-04：不是 git push 的指令放行，commit 訊息與 echo 裡的字樣不算', async () => {
  for (const cmd of [
    'git status',
    'git commit -m "不要 git push origin dev"',
    'echo "git push origin dev"',
    'git checkout dev',
    'git merge origin/dev',
    'git fetch origin dev',
    'git pull origin dev',
    'git log origin/dev..HEAD',
    'npm run test:scripts',
  ]) {
    assert.equal((await run(cmd, { branch: 'dev' })).action, 'allow', cmd);
  }
});

test('S2-04：目前分支查不到時，沒寫分支的 git push 放行並留原因代號', async () => {
  const { dir, env } = setup();
  const check = createPushDevCheck({ currentBranch: () => null });
  const r = await runCheck(check, bash('git push'), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'branch-unknown');
  assert.equal(readJsonl(decisionLogPath(dir, 's680'))[0].reason, 'branch-unknown');
});

test('S2-04：事件沒有 cwd 時（上線前試跑）不查目前分支，沒寫分支的 git push 放行', async () => {
  const { env } = setup();
  let called = 0;
  const check = createPushDevCheck({
    currentBranch: () => {
      called += 1;
      return 'dev';
    },
  });
  const e = bash('git push');
  delete e.cwd;
  assert.equal((await runCheck(check, e, mapBlock, { env })).action, 'allow');
  assert.equal(called, 0);
});

// ---------- 狀態、紀錄、出錯 ----------
test('S2-04 驗收條件 8：狀態是 log-only 時，同樣的指令放行並留 warn 紀錄', async () => {
  const { dir, env } = setup();
  const r = await runCheck(make(), bash('git push origin dev'), mapLog, { env });
  assert.equal(r.action, 'warn');
  const recs = readJsonl(decisionLogPath(dir, 's680'));
  assert.equal(recs.length, 1);
  assert.equal(recs[0].check, 'S2-04');
  assert.equal(recs[0].status, 'log-only');
  assert.equal(recs[0].reason, 'push-to-dev');
});

test('S2-04：紀錄不含指令全文', async () => {
  const { dir, env } = setup();
  await runCheck(make(), bash('git push origin dev # 秘密備註'), mapBlock, { env });
  const raw = fs.readFileSync(decisionLogPath(dir, 's680'), 'utf8');
  assert.ok(!raw.includes('秘密備註'));
  assert.ok(!raw.includes('git push'));
});

test('S2-04：檢查出錯時放行並留 check-error', async () => {
  const { env } = setup();
  const bad = createPushDevCheck({
    currentBranch: () => {
      throw new Error('壞了');
    },
  });
  const r = await runCheck(bad, bash('git push'), mapBlock, { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'check-error');
});

test('S2-04 驗收條件 14：對照表的狀態是 block', () => {
  assert.equal(REAL_MAP.checks['S2-04']?.status, 'block');
});

// ---------- 解析 ----------
test('pushTargets：取出目標分支', () => {
  assert.deepEqual(pushTargets('git push origin dev'), { branches: ['dev'], implicit: false, all: false });
  assert.deepEqual(pushTargets('git push origin a:b c').branches, ['b', 'c']);
  assert.equal(pushTargets('git push').implicit, true);
  assert.equal(pushTargets('git status'), null);
});

// ---------- 閘門入口 ----------
test('檢查點閘門：狀態 block 時推送到 dev 以結束碼 2 擋下，推送到功能分支放行', () => {
  const { dir } = setup();
  const mapFile = path.join(dir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(mapBlock));
  const exec = (command) =>
    spawnSync(process.execPath, [path.join(here, 'checkpoint-gate.mjs')], {
      input: JSON.stringify(bash(command, { cwd: dir })),
      encoding: 'utf8',
      env: { ...process.env, SKILL_FLOW_LOG_DIR: dir, SKILL_FLOW_MAP: mapFile },
    });
  const blocked = exec('git push origin dev');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /合併 PR/);
  assert.equal(exec('git push origin feature/x').status, 0);
});
