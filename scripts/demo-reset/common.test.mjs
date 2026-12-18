// common.sh 與 reset-demo.sh 入口檢查的測試（#860）。全部在連線之前就停，不需要資料庫。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const TOOLS = path.dirname(fileURLToPath(import.meta.url));

function bash(script, env = {}) {
  return spawnSync('bash', ['-c', `source "${TOOLS}/common.sh"; ${script}`], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: '/home/tester', ...env },
  });
}

function resetDemo(args, env) {
  return spawnSync('bash', [path.join(TOOLS, 'reset-demo.sh'), ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: '/home/tester', DEMO_ADMIN_URL: 'postgres://u:p@127.0.0.1:1/rentpoc', APP_RW_URL: 'postgres://u:p@127.0.0.1:1/rentpoc', VERIFY_ADMIN_URL: 'postgres://u:p@127.0.0.1:2/postgres', ...env },
  });
}

test('abspath 把相對路徑轉成絕對路徑，絕對路徑與 ~ 開頭照原樣展開', () => {
  const r = bash('cd /usr; abspath rel/dir; echo; abspath /abs/dir; echo; abspath "~/x"; echo');
  assert.deepEqual(r.stdout.split('\n').slice(0, 3), ['/usr/rel/dir', '/abs/dir', '/home/tester/x']);
});

test('resolve_backup_root：預設在 repo 之外的 ~/rent-poc-backups/demo-reset', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-main-'));
  const r = bash('resolve_backup_root', { ROOT: root });
  assert.equal(r.stdout, '/home/tester/rent-poc-backups/demo-reset');
});

test('resolve_backup_root：在 worktree（根目錄的 .git 是檔案）內且沒指定 BACKUP_ROOT 時停下', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-wt-'));
  writeFileSync(path.join(root, '.git'), 'gitdir: /somewhere/.git/worktrees/x\n');
  const r = bash('resolve_backup_root', { ROOT: root });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /worktree/);
  assert.match(r.stderr, /BACKUP_ROOT/);
});

test('resolve_backup_root：worktree 內明確指定 BACKUP_ROOT 時放行，相對路徑轉絕對', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-wt-'));
  writeFileSync(path.join(root, '.git'), 'gitdir: x\n');
  assert.equal(bash('resolve_backup_root', { ROOT: root, BACKUP_ROOT: '/data/backups' }).stdout, '/data/backups');
  assert.equal(bash('cd /usr; resolve_backup_root', { ROOT: root, BACKUP_ROOT: 'rel/backups' }).stdout, '/usr/rel/backups');
});

test('reset-demo.sh 沒設 RESET_MODE 就停，結束碼 64，不連線', () => {
  const r = resetDemo([], {});
  assert.equal(r.status, 64);
  assert.match(r.stderr, /必須設定 RESET_MODE/);
});

test('reset-demo.sh 的 RESET_MODE 寫錯就停', () => {
  const r = resetDemo([], { RESET_MODE: 'prod' });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /只能是 sql 或 cloudsql/);
});

test('reset-demo.sh 連線字串沒有資料庫名稱就停', () => {
  const r = resetDemo([], { RESET_MODE: 'sql', DEMO_ADMIN_URL: 'postgres://u:p@127.0.0.1:1' });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /資料庫名稱/);
});

test('reset-demo.sh 在 sql 模式拿舊的確認字串（只有資料庫名稱）會在動任何東西之前被拒絕', () => {
  const r = resetDemo(['--confirm-wipe', 'rentpoc'], { RESET_MODE: 'sql', BACKUP_ROOT: mkdtempSync(path.join(tmpdir(), 'rp-bk-')) });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /不符/);
  assert.match(r.stderr, /127\.0\.0\.1\/rentpoc/);
});

test('reset-demo.sh 在 cloudsql 模式的確認字串是 <專案>/<執行個體>/<資料庫>', () => {
  const r = resetDemo(['--confirm-wipe', 'rentpoc'], { RESET_MODE: 'cloudsql', PROJECT: 'proj1', SQL_INSTANCE: 'inst1', BACKUP_ROOT: mkdtempSync(path.join(tmpdir(), 'rp-bk-')) });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /proj1\/inst1\/rentpoc/);
});
