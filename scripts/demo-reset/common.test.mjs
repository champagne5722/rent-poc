// common.sh 與 reset-demo.sh 入口檢查的測試（#860）。全部在連線之前就停，不需要資料庫。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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

// 點點簽金鑰（#973）：種子在 live 模式要向點點簽沙盒建任務。cloudsql 模式從 Secret Manager 讀，只放在子行程的環境變數，
// 不印出、不寫檔、不進命令列。gcloud 用替身：只認 secrets versions access，記下每次呼叫，不連網。
const KEY_ID = 'ds-test-id-7f3a';
const KEY_SECRET = 'ds-test-secret-9c1e';

function dottedsignRun({ mode, env = {}, gcloudFails = false }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ds-key-'));
  const log = path.join(dir, 'gcloud.log');
  const out = path.join(dir, 'child-env.txt');
  const script = [
    `RESET_MODE=${mode}; PROJECT=proj1; TOOLS="${TOOLS}"`,
    `gcloud() { echo "gcloud $*" >> "${log}"; ${gcloudFails ? `echo "denied ${KEY_SECRET}" >&2; return 1` : `case "$*" in *dottedsign-client-id*) printf '${KEY_ID}';; *dottedsign-client-secret*) printf '${KEY_SECRET}';; esac`}; }`,
    'load_dottedsign_keys',
    // 子行程把看到的環境變數與參數寫進檔案；函式本身不得輸出金鑰
    `run_with_dottedsign bash -c 'printf "id=%s\\nsecret=%s\\nargs=%s\\n" "\${DOTTEDSIGN_CLIENT_ID-unset}" "\${DOTTEDSIGN_CLIENT_SECRET-unset}" "$*"' child arg1 > "${out}"`,
  ].join('\n');
  const r = bash(script, env);
  const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');
  return { r, child: read(out), gcloudLog: read(log), dir };
}

test('點點簽金鑰：cloudsql 模式從 Secret Manager 讀（專案、secret 名稱與部署一致），子行程拿得到，函式自己不輸出金鑰', () => {
  const { r, child, gcloudLog } = dottedsignRun({ mode: 'cloudsql' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(child, new RegExp(`id=${KEY_ID}\\n`));
  assert.match(child, new RegExp(`secret=${KEY_SECRET}\\n`));
  assert.match(gcloudLog, /gcloud secrets versions access latest --secret dottedsign-client-id --project proj1/);
  assert.match(gcloudLog, /gcloud secrets versions access latest --secret dottedsign-client-secret --project proj1/);
  assert.ok(!r.stdout.includes(KEY_SECRET) && !r.stderr.includes(KEY_SECRET) && !r.stdout.includes(KEY_ID) && !r.stderr.includes(KEY_ID), '函式不得輸出金鑰');
});

test('點點簽金鑰：不進命令列參數，也不寫成檔案（目錄裡只有替身的記錄與子行程自己的輸出）', () => {
  const { child, dir } = dottedsignRun({ mode: 'cloudsql' });
  assert.match(child, /args=arg1\n/);
  assert.ok(!child.split('args=')[1].includes(KEY_SECRET));
  assert.deepEqual(readdirSync(dir).sort(), ['child-env.txt', 'gcloud.log']);
});

test('點點簽金鑰：sql 模式（本機演練）不讀 Secret Manager，連外面繼承來的金鑰也清掉，演練不得碰沙盒', () => {
  const { r, child, gcloudLog } = dottedsignRun({ mode: 'sql', env: { DOTTEDSIGN_CLIENT_ID: 'inherited-id', DOTTEDSIGN_CLIENT_SECRET: 'inherited-secret' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(child, /id=unset\nsecret=unset\n/);
  assert.equal(gcloudLog, '');
});

test('點點簽金鑰：cloudsql 模式設 SEED_DOTTEDSIGN=off（示範站用 mock 簽署）不讀金鑰、不帶金鑰', () => {
  const { r, child, gcloudLog } = dottedsignRun({ mode: 'cloudsql', env: { SEED_DOTTEDSIGN: 'off', DOTTEDSIGN_CLIENT_ID: 'inherited-id' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(child, /id=unset\nsecret=unset\n/);
  assert.equal(gcloudLog, '');
});

test('點點簽金鑰：Secret Manager 讀不到時在種子之前停下（結束碼 64），訊息指出怎麼辦，不印出金鑰', () => {
  const { r, child } = dottedsignRun({ mode: 'cloudsql', gcloudFails: true });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /dottedsign-client-id/);
  assert.match(r.stderr, /SEED_DOTTEDSIGN=off/);
  assert.ok(!r.stderr.includes(KEY_SECRET) && !r.stdout.includes(KEY_SECRET));
  assert.equal(child, '', '讀不到金鑰時不得執行種子');
});

test('點點簽金鑰：SEED_DOTTEDSIGN 寫錯，或在 sql 模式要求讀 Secret Manager，都停下', () => {
  const bad = dottedsignRun({ mode: 'cloudsql', env: { SEED_DOTTEDSIGN: 'yes' } });
  assert.equal(bad.r.status, 64);
  assert.match(bad.r.stderr, /只能是 secret-manager 或 off/);
  const sqlMode = dottedsignRun({ mode: 'sql', env: { SEED_DOTTEDSIGN: 'secret-manager' } });
  assert.equal(sqlMode.r.status, 64);
  assert.match(sqlMode.r.stderr, /cloudsql/);
  assert.equal(sqlMode.gcloudLog, '');
});

// 種子的簽署模式要和示範站的 Cloud Run 服務一致（#973 審查）。gcloud 替身回傳服務描述，記下每次呼叫
function serviceCheck({ mode = 'cloudsql', env = {}, mounted, describeFails = false }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ds-svc-'));
  const log = path.join(dir, 'gcloud.log');
  const secretEnv = (name) => ({ name, valueFrom: { secretKeyRef: { name, key: 'latest' } } });
  const service = { spec: { template: { spec: { containers: [{ env: mounted ? [secretEnv('DOTTEDSIGN_CLIENT_ID'), secretEnv('DOTTEDSIGN_CLIENT_SECRET')] : [{ name: 'AUTH_SECRET', valueFrom: { secretKeyRef: { name: 'a', key: 'latest' } } }] }] } } } };
  const script = [
    `RESET_MODE=${mode}; PROJECT=proj1; REGION=asia-east1; TOOLS="${TOOLS}"`,
    `gcloud() { echo "gcloud $*" >> "${log}"; ${describeFails ? 'return 1' : `printf '%s' '${JSON.stringify(service)}'`}; }`,
    'check_seed_matches_service',
  ].join('\n');
  const r = bash(script, env);
  return { r, gcloudLog: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

test('種子與示範站一致：服務有掛載金鑰且種子帶金鑰、服務沒掛載且種子不帶，都通過', () => {
  const live = serviceCheck({ mounted: true });
  assert.equal(live.r.status, 0, live.r.stderr);
  assert.match(live.gcloudLog, /gcloud run services describe rent-poc-demo --region asia-east1 --project proj1 --format json/);
  assert.equal(serviceCheck({ mounted: false, env: { SEED_DOTTEDSIGN: 'off' } }).r.status, 0);
});

test('種子與示範站不一致就在動資料之前停下，並說明改哪個設定', () => {
  const noKeyOnService = serviceCheck({ mounted: false });
  assert.equal(noKeyOnService.r.status, 64);
  assert.match(noKeyOnService.r.stderr, /沒有掛載點點簽金鑰/);
  assert.match(noKeyOnService.r.stderr, /SEED_DOTTEDSIGN=off/);
  const keyOnService = serviceCheck({ mounted: true, env: { SEED_DOTTEDSIGN: 'off' } });
  assert.equal(keyOnService.r.status, 64);
  assert.match(keyOnService.r.stderr, /已掛載點點簽金鑰/);
  assert.match(keyOnService.r.stderr, /SEED_DOTTEDSIGN=secret-manager/);
});

test('讀不到 Cloud Run 服務時停下；sql 模式不查', () => {
  const failed = serviceCheck({ mounted: true, describeFails: true });
  assert.equal(failed.r.status, 64);
  assert.match(failed.r.stderr, /Cloud Run 服務/);
  const sql = serviceCheck({ mode: 'sql', mounted: false });
  assert.equal(sql.r.status, 0);
  assert.equal(sql.gcloudLog, '');
});
