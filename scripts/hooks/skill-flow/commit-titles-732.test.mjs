// #732：commit 標題的 CI 檢查（scripts/ci/check-commit-titles.mjs）。測試放這裡，出錯紀錄的案例名稱只在本目錄找。用暫存的真實 git repo。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findBadCommits, listCommits } from '../../ci/check-commit-titles.mjs';

const SCRIPT = fileURLToPath(new URL('../../ci/check-commit-titles.mjs', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function repoWith() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-titles-'));
  git(repo, 'init', '-q', '-b', 'dev');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'commit.gpgsign', 'false');
  const commit = (title, file = 'a.txt') => {
    fs.writeFileSync(path.join(repo, file), `${Math.random()}`);
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '--allow-empty-message', '-m', title);
  };
  commit('init');
  return { repo, commit, base: git(repo, 'rev-parse', 'HEAD') };
}
const run = (repo, base) => spawnSync('node', [SCRIPT], { cwd: repo, encoding: 'utf8', env: { ...process.env, BASE_SHA: base, HEAD_SHA: git(repo, 'rev-parse', 'HEAD') } });

test('PR 內的 commit 標題不是 `#<n>` 或「合併」開頭，CI 擋下', () => {
  const { repo, commit, base } = repoWith();
  commit('#719 圖冊測試');
  commit('改了一些東西', 'b.txt');
  const r = run(repo, base);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /改了一些東西/);
  assert.doesNotMatch(r.stderr, /#719 圖冊測試/);
});

test('標題都以 `#<n>` 或「合併」開頭：放行', () => {
  const { repo, commit, base } = repoWith();
  commit('#719 圖冊測試');
  commit('合併 #719：新增兩筆', 'b.txt');
  assert.equal(run(repo, base).status, 0);
});

test('空標題一律失敗', () => {
  const { repo, commit, base } = repoWith();
  commit('', 'b.txt');
  const r = run(repo, base);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /空/);
});

test('git 自動產生的合併 commit（標題以 Merge 開頭）放行，一般 commit 不得用 Merge 開頭', () => {
  const { repo, commit, base } = repoWith();
  git(repo, 'checkout', '-q', '-b', 'side');
  commit('#1 側枝', 's.txt');
  git(repo, 'checkout', '-q', 'dev');
  commit('#2 主線', 'm.txt');
  git(repo, 'merge', '-q', '--no-ff', 'side', '-m', "Merge branch 'side' into dev");
  const commits = listCommits(base, 'HEAD', repo);
  assert.equal(commits.find((c) => c.parents === 2).title, "Merge branch 'side' into dev");
  assert.deepEqual(findBadCommits(commits), []);
  assert.equal(findBadCommits([{ sha: 'abcdef12', parents: 1, title: 'Merge foo' }]).length, 1);
});
