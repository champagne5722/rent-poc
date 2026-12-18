// 給 reset-demo.sh 用的連線字串小工具（#860）。連線字串從環境變數 URL_IN 讀，不放在命令列。
// 用法：URL_IN=... node url-tool.mjs <db|host|port|user|password|with-db NAME|with-creds USER PASSWORD|hints STAGE BACKUP_DIR DB|confirm-wipe DB CONFIRM>
import { assertWipeConfirmed, dbNameOf, restoreHints, withCredentials, withDatabase } from './lib.mjs';

const [op, ...args] = process.argv.slice(2);
if (op === 'hints') {
  console.log(restoreHints(args[0], { backupDir: args[1], dbName: args[2] }));
  process.exit(0);
}
if (op === 'confirm-wipe') {
  try {
    assertWipeConfirmed(args[0], args[1]);
    process.exit(0);
  } catch (e) {
    console.error(`錯誤：${e.message}`);
    process.exit(64);
  }
}
const raw = process.env.URL_IN;
if (!raw) {
  console.error('缺少環境變數 URL_IN');
  process.exit(1);
}
const u = new URL(raw);
const out = {
  db: () => dbNameOf(raw),
  host: () => u.hostname,
  port: () => u.port || '5432',
  user: () => decodeURIComponent(u.username),
  password: () => decodeURIComponent(u.password),
  'with-db': () => withDatabase(raw, args[0]),
  'with-creds': () => withCredentials(raw, args[0], args[1]),
}[op];
if (!out) {
  console.error('未知的操作');
  process.exit(1);
}
process.stdout.write(out());
