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

test('resolve_backup_root：明確指定的 BACKUP_ROOT 在 repo 之內也停', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-wt-'));
  const r = bash('resolve_backup_root', { ROOT: root, BACKUP_ROOT: `${root}/.scratch/backups` });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /repo 之內/);
});

test('assert_fresh_backup_dir：不存在或空目錄放行，非空目錄與 repo 內的路徑都停', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-main-'));
  const outside = mkdtempSync(path.join(tmpdir(), 'rp-out-'));
  assert.equal(bash(`assert_fresh_backup_dir "${outside}/new"`, { ROOT: root }).status, 0);
  assert.equal(bash(`assert_fresh_backup_dir "${outside}"`, { ROOT: root }).status, 0, '空目錄可以用');
  writeFileSync(path.join(outside, 'old.dump'), 'x');
  const full = bash(`assert_fresh_backup_dir "${outside}"`, { ROOT: root });
  assert.equal(full.status, 64);
  assert.match(full.stderr, /不得覆蓋舊備份/);
  const inRepo = bash(`assert_fresh_backup_dir "${root}/b"`, { ROOT: root });
  assert.equal(inRepo.status, 64);
  assert.match(inRepo.stderr, /repo 之內/);
});

test('reset-demo.sh：--backup-dir 已存在且非空，或指到 repo 內，在連線之前停下', () => {
  const used = mkdtempSync(path.join(tmpdir(), 'rp-used-'));
  writeFileSync(path.join(used, 'rentpoc.dump'), 'precious');
  const full = resetDemo(['--backup-dir', used], { RESET_MODE: 'sql' });
  assert.equal(full.status, 64);
  assert.match(full.stderr, /不得覆蓋舊備份/);
  const repoDir = path.join(path.dirname(TOOLS), '..', '.scratch', 'x-backup');
  const inRepo = resetDemo(['--backup-dir', repoDir], { RESET_MODE: 'sql' });
  assert.equal(inRepo.status, 64);
  assert.match(inRepo.stderr, /repo 之內/);
});

test('reset-demo.sh：備份根目錄留有 WIPE-IN-PROGRESS.txt 時擋下重跑，並指出清空前那一次的目錄', () => {
  const rootDir = mkdtempSync(path.join(tmpdir(), 'rp-bk-'));
  writeFileSync(path.join(rootDir, 'WIPE-IN-PROGRESS.txt'), `${rootDir}/20261218T000000Z\n127.0.0.1/rentpoc\n`);
  const r = resetDemo([], { RESET_MODE: 'sql', BACKUP_ROOT: rootDir });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /20261218T000000Z/);
  assert.match(r.stderr, /不得重跑/);
});

test('restore-backup.sh：備份目錄記錄的目標與這次的目標不同，在連線之前停下', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rp-restore-'));
  writeFileSync(path.join(dir, 'target.txt'), '127.0.0.1/rentpoc\n');
  const env = { PATH: process.env.PATH, HOME: '/home/tester', RESET_MODE: 'sql', DEMO_ADMIN_URL: 'postgres://u:p@127.0.0.1:1/otherdb' };
  const other = spawnSync('bash', [path.join(TOOLS, 'restore-backup.sh'), '--backup-dir', dir, '--confirm-wipe', '127.0.0.1/otherdb'], { encoding: 'utf8', env });
  assert.equal(other.status, 64);
  assert.match(other.stderr, /不是這個目標的備份/);
  const cloud = spawnSync('bash', [path.join(TOOLS, 'restore-backup.sh'), '--backup-dir', dir, '--confirm-wipe', 'p1/i1/rentpoc'], { encoding: 'utf8', env: { ...env, RESET_MODE: 'cloudsql', PROJECT: 'p1', SQL_INSTANCE: 'i1', DEMO_ADMIN_URL: 'postgres://u:p@127.0.0.1:1/rentpoc' } });
  assert.equal(cloud.status, 64);
  assert.match(cloud.stderr, /不是這個目標的備份/);
  const none = mkdtempSync(path.join(tmpdir(), 'rp-restore-'));
  const missing = spawnSync('bash', [path.join(TOOLS, 'restore-backup.sh'), '--backup-dir', none, '--confirm-wipe', '127.0.0.1/otherdb'], { encoding: 'utf8', env });
  assert.equal(missing.status, 64);
  assert.match(missing.stderr, /target\.txt/);
});

// export_iam_revoke 的核對（#860 審查）：讀不到政策檔時必須算核對失敗，不得當成已撤掉
function revokeCheck(policy) {
  const dir = mkdtempSync(path.join(tmpdir(), 'revoke-'));
  const r = bash(
    `BACKUP_DIR="${dir}"; EXPORT_BUCKET=b; PROJECT=p; TOOLS="${TOOLS}"; EXPORT_MEMBER=serviceAccount:x; EXPORT_ROLES_ADDED=" roles/a"; ` +
      `gcloud() { case "$*" in *get-iam-policy*) printf '%s' "$FAKE_POLICY";; esac; return 0; }; export_iam_revoke`,
    { FAKE_POLICY: policy },
  );
  return r.status;
}

test('export_iam_revoke：政策裡沒有該授權才算撤掉；有殘留或政策讀不出來都算失敗', () => {
  assert.equal(revokeCheck('{"bindings":[]}'), 0);
  assert.notEqual(revokeCheck('{"bindings":[{"role":"roles/a","members":["serviceAccount:x"]}]}'), 0);
  assert.notEqual(revokeCheck('not json'), 0);
});
