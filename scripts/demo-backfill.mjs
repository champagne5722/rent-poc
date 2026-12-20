// 示範站「只補不刪」（#1091）。對 DATABASE_URL 指向的示範站資料庫補齊新版種子有、示範站沒有的資料，
// 並把簽署中、掛在模擬服務商的合約與附件二改送點點簽沙盒（先撤回，再重新送簽）。不清空、不刪任何資料。
// DATABASE_URL 的身分必須是 demo_seeder（scripts/seed.mjs 的說明：種子與送簽帶時間的寫入，資料庫只對它放行）。
// 必須有 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET。金鑰不印出、不寫檔。
// 輸出只有筆數與類別，不含 ID、姓名、email 或地址。能重複執行：第二次輸出「沒有要補的項目」，不寫入任何資料。
// 有項目失敗時結束碼是 1。用法與使用時機見 docs/deployment.md 的「補示範資料」。
import { registerTsHooks } from './ts-hooks.mjs';

if (!process.env.DATABASE_URL) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}

registerTsHooks();
const { runDemoBackfill, renderBackfillReport } = await import('../src/lib/demo-seed/backfill/run.ts');
const { getPgPool } = await import('../src/lib/pg/drivers.ts');

let exitCode = 0;
try {
  const who = (await getPgPool().query('SELECT session_user AS u')).rows[0]?.u;
  if (who !== 'demo_seeder') throw new Error('連線身分必須是 demo_seeder');
  const report = await runDemoBackfill({ now: new Date(), env: process.env });
  console.log(renderBackfillReport(report));
  if (report.failed > 0) exitCode = 1;
} catch (error) {
  // 錯誤訊息可能含連線字串或金鑰以外的內容，只印訊息本文
  console.error('補示範資料失敗：', error instanceof Error ? error.message : '未知錯誤');
  exitCode = 1;
} finally {
  await getPgPool().end();
}
process.exit(exitCode);
