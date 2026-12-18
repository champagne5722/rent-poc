// 對 DATABASE_URL 指向的 PostgreSQL 建立示範資料（#856，規格 docs/research/rebuild-845/mock-data-spec-2026-12-17.md）。
// 先執行 npm run db:migrate。DATABASE_URL 的身分必須是 app_rw，與應用程式相同。
// 全部走正式的寫入函式（組織隔離與稽核鏈生效），能重複執行：已存在的資料不會再建一次。成功時以 0 結束。
// 日期以執行日平移（規格第 0 節第 3 點）。帳號的 email 都是 example.com，登入驗證碼看 /demo/otp。
// 正式的寫入路徑現在做不到的項目不會被繞過，輸出最後列出（blocked）與原因。
// 部署與冒煙測試仍用 npm run db:seed（舊種子）；新種子補齊送簽之後的資料後再換過去（#856 第二批）。
// 用法：DATABASE_URL=postgres://app_rw:...@host/db npm run db:seed-mock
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
