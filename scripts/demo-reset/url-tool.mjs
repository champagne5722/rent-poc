// 給 reset-demo.sh 用的連線字串小工具（#860）。連線字串與密碼從環境變數讀，不放在命令列（ps 看得到）。
// 用法：URL_IN=... node url-tool.mjs <db|host|port|user|password|with-db NAME|with-creds USER>   （with-creds 的密碼從 URL_PASSWORD 讀）
//       node url-tool.mjs hints STAGE BACKUP_DIR DB CONFIRM MODE PROJECT INSTANCE [RESTRICTED=1]
//       node url-tool.mjs check-restricted-wipe FULL_BACKUP_OK(0|1) EXPORT_VERIFIED(0|1)
//       node url-tool.mjs confirm-wipe EXPECTED CONFIRM
//       node url-tool.mjs token MODE PROJECT INSTANCE HOST DB
//       node url-tool.mjs check-backup-target <target.txt> EXPECTED
//       node url-tool.mjs policy-has <政策 json 檔> MEMBER ROLE    有就以 0 結束，沒有以 1 結束
//       node url-tool.mjs check-seed-service SEED_MODE <服務描述 json 檔>   種子的簽署模式與示範站的金鑰掛載一致才通過
//       node url-tool.mjs check-mode MODE SERVER_KIND      node url-tool.mjs check-reset-mode MODE
import { readFileSync } from 'node:fs';
import { assertBackupSuccessful, assertSeedMatchesService, serviceMountsDottedSign, assertBackupTarget, assertModeMatchesServer, isLoopbackHost, parseBackupId, policyHasBinding, isBucketPermissionPending, assertResetMode, assertRestrictedWipeReady, assertWipeConfirmed, confirmToken, dbNameOf, restoreHints, withCredentials, withDatabase } from './lib.mjs';

const [op, ...args] = process.argv.slice(2);

function guard(fn) {
  try {
    fn();
    process.exit(0);
  } catch (e) {
    console.error(`錯誤：${e.message}`);
    process.exit(64);
  }
}

if (op === 'hints') {
  const [stage, backupDir, dbName, confirm, mode, project, instance, restricted] = args;
  console.log(restoreHints(stage, { backupDir, dbName, confirm, mode, project, instance, restricted: restricted === '1' }));
  process.exit(0);
}
if (op === 'check-restricted-wipe') guard(() => assertRestrictedWipeReady({ fullBackupOk: args[0] === '1', exportVerified: args[1] === '1' }));
if (op === 'confirm-wipe') guard(() => assertWipeConfirmed(args[0], args[1]));
if (op === 'check-loopback') guard(() => { if (!isLoopbackHost(args[0])) throw new Error(`cloudsql 模式的連線必須經 Auth Proxy 連到本機，收到主機 ${args[0]}`); });
if (op === 'parse-backup-id') {
  const id = parseBackupId(readFileSync(0, 'utf8'));
  if (!id) {
    console.error('錯誤：用描述找不到剛建立的 Cloud SQL 備份，或找到多筆。不能猜備份編號');
    process.exit(64);
  }
  process.stdout.write(id);
  process.exit(0);
}
if (op === 'check-backup-status') guard(() => assertBackupSuccessful(args[0] ?? ''));
if (op === 'check-backup-target') guard(() => {
  let recorded;
  try { recorded = readFileSync(args[0], 'utf8'); } catch { recorded = undefined; }
  assertBackupTarget(recorded, args[1]);
});
if (op === 'policy-has') {
  let policy;
  try { policy = JSON.parse(readFileSync(args[0], 'utf8')); } catch { console.error('錯誤：讀不到儲存區權限政策'); process.exit(64); }
  process.exit(policyHasBinding(policy, args[1], args[2]) ? 0 : 1);
}
if (op === 'check-seed-service') guard(() => {
  // check-seed-service <SEED_DOTTEDSIGN 的值> <gcloud run services describe 的 json 檔>
  let service;
  try { service = JSON.parse(readFileSync(args[1], 'utf8')); } catch { throw new Error('讀不到 Cloud Run 服務的描述'); }
  assertSeedMatchesService(args[0], serviceMountsDottedSign(service));
});
if (op === 'bucket-permission-pending') process.exit(isBucketPermissionPending(readFileSync(args[0], 'utf8')) ? 0 : 1);
if (op === 'check-reset-mode') guard(() => assertResetMode(args[0]));
if (op === 'check-mode') guard(() => assertModeMatchesServer(args[0], args[1]));
if (op === 'token') {
  const [mode, project, instance, host, db] = args;
  process.stdout.write(confirmToken({ mode, project, instance, host, db }));
  process.exit(0);
}
const raw = process.env.URL_IN;
if (!raw) {
  console.error('缺少環境變數 URL_IN');
  process.exit(1);
}
let u;
try {
  u = new URL(raw);
} catch {
  // 不印原始字串：連線字串含密碼
  console.error('連線字串格式錯誤');
  process.exit(1);
}
const out = {
  db: () => dbNameOf(raw),
  host: () => u.hostname,
  port: () => u.port || '5432',
  user: () => decodeURIComponent(u.username),
  password: () => decodeURIComponent(u.password),
  'with-db': () => withDatabase(raw, args[0]),
  'with-creds': () => withCredentials(raw, args[0], process.env.URL_PASSWORD ?? ''),
}[op];
if (!out) {
  console.error('未知的操作');
  process.exit(1);
}
process.stdout.write(out());
