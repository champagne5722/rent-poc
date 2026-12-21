// 建立示範資料的種子角色 demo_seeder（#856，ADR-0115）。只給開發、測試與示範站的建置步驟用，正式環境的部署不得呼叫它。
// 用法：ADMIN_DATABASE_URL=postgres://管理者@host/db DEMO_SEEDER_PASSWORD=... node scripts/db/create-demo-seeder.mjs
// 必須先執行 npm run db:migrate（app_rw 要已存在）。可重複執行：角色已存在時只更新密碼。
// 不設 DEMO_SEEDER_PASSWORD 時角色不能登入（NOLOGIN），只有測試用。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const url = process.env.ADMIN_DATABASE_URL;
if (!url) {
  console.error('缺少環境變數 ADMIN_DATABASE_URL（管理者身分的連線字串）');
  process.exit(1);
}
const password = process.env.DEMO_SEEDER_PASSWORD;
const sql = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../db/demo-seeder.sql'), 'utf8');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(sql);
  // 效期一併重設：補示範資料中斷時（#1252）會留下已過期的效期，只換密碼仍登入不了
  if (password) await client.query(`ALTER ROLE demo_seeder LOGIN PASSWORD ${client.escapeLiteral(password)} VALID UNTIL 'infinity'`);
  console.log(password ? 'demo_seeder 已建立，可登入' : 'demo_seeder 已建立，不能登入（沒有設定 DEMO_SEEDER_PASSWORD）');
} finally {
  await client.end();
}
