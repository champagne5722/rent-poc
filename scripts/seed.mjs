// 對 DATABASE_URL 指向的 PostgreSQL 建立示範資料（#856，規格 docs/research/rebuild-845/mock-data-spec-2026-12-17.md）。
// 先執行 npm run db:migrate，再執行 scripts/db/create-demo-seeder.mjs 建立種子角色 demo_seeder。
// DATABASE_URL 的身分必須是 demo_seeder：示範資料有過去的案件、簽署與帳務，資料庫只對這個角色收過去的時間，
// 而且每一筆帶入時間的寫入都記在稽核鏈（ADR-0115）。權限與 app_rw 相同，RLS 照常生效。
// 全部走正式的寫入函式，不直接寫表。能重複執行：已存在的資料不會再建一次。成功時以 0 結束。
// 日期以執行日平移（規格第 0 節第 3 點）。帳號的 email 都是 example.com，登入驗證碼看 /demo/otp。
// 部署時可用環境變數指定自己的登入帳號，各自加入一個示範組織當管理員：
//   DEMO_SEED_OWNER_EMAIL（屋主林小姐）、DEMO_SEED_MANAGER_EMAIL（代管業者安家）、DEMO_SEED_MASTER_LESSOR_EMAIL（包租業者好室）。
// 點點簽沙盒模式（#973）：環境變數有 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET 時，還在簽署中的文件向點點簽沙盒建真的任務，
// 沙盒無法替前面的簽署人簽，做不到的狀態列在 blocked。沒有金鑰時全部用模擬簽署，行為不變。金鑰不得印出或寫檔。
// 正式的寫入路徑現在做不到的項目不會被繞過，輸出最後列出（blocked）與原因。
// 用法：DATABASE_URL=postgres://demo_seeder:...@host/db npm run db:seed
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
