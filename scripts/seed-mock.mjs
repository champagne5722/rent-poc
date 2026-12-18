// 對 DATABASE_URL 指向的 PostgreSQL 建立示範資料（#856，規格 docs/research/rebuild-845/mock-data-spec-2026-12-17.md）。
// 先執行 npm run db:migrate，再執行 node scripts/db/create-demo-seeder.mjs 建立種子角色（需要 ADMIN_DATABASE_URL 與 DEMO_SEEDER_PASSWORD）。
// DATABASE_URL 的登入身分必須是 demo_seeder，不是 app_rw：種子要寫過去的時間，資料庫只對 demo_seeder 放行，
// 而且每一筆帶入時間的寫入都記在稽核鏈（ADR-0115）。用 app_rw 連線時，帶入過去時間的寫入會被資料庫擋下（22023）。
// demo_seeder 的權限與 app_rw 相同，差別只有時間規則；不得用管理者或資料庫擁有者身分連線。
// 全部走正式的寫入函式（組織隔離與稽核鏈生效），能重複執行：已存在的資料不會再建一次。成功時以 0 結束。
// 日期以執行日平移（規格第 0 節第 3 點）。帳號的 email 都是 example.com，登入驗證碼看 /demo/otp。
// 種子還做不到的項目（例如合約送簽與簽署的流程）不會被繞過，輸出最後列出（blocked）與原因。
// 部署與冒煙測試仍用 npm run db:seed（舊種子）；新種子補齊送簽之後的資料後再換過去（#856 第二批）。
// 用法：DATABASE_URL=postgres://demo_seeder:...@host/db npm run db:seed-mock
import { registerTsHooks } from './ts-hooks.mjs';

if (!process.env.DATABASE_URL) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}

registerTsHooks();
const { runMockSeed } = await import('../src/lib/demo-seed/mock-data/seed/run.ts');
const { getPgPool } = await import('../src/lib/pg/drivers.ts');

let exitCode = 0;
try {
  const steps = await runMockSeed({ now: new Date(), env: process.env });
  for (const { step, result } of steps) if (result !== 'blocked') console.log(`${result === 'created' ? '已建立' : '已存在'}：${step}`);
  const blocked = steps.filter((s) => s.result === 'blocked');
  if (blocked.length > 0) {
    console.log(`做不到的項目（${blocked.length}）：`);
    for (const { step, reason } of blocked) console.log(`  ${step}：${reason}`);
  }
} catch (error) {
  console.error('種子執行失敗：', error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  await getPgPool().end();
}
process.exit(exitCode);
