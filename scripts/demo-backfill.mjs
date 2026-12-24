// 示範站「只補不刪」（#1091）。對 DATABASE_URL 指向的示範站資料庫補齊新版種子有、示範站沒有的資料，
// 並把簽署中、掛在模擬服務商的合約與附件二改送點點簽沙盒（先撤回，再重新送簽）。不清空、不刪任何資料（唯一的例外：示範刊登的平面示意圖換成實景照片與新說明，#1327，範圍見 src/lib/demo-seed/backfill/listings.ts）。
// DATABASE_URL 的身分必須是 demo_seeder（scripts/seed.mjs 的說明：種子與送簽帶時間的寫入，資料庫只對它放行）。
// 必須有 DOTTEDSIGN_CLIENT_ID 與 DOTTEDSIGN_CLIENT_SECRET。金鑰不印出、不寫檔。
// 輸出只有筆數與類別，不含 ID、姓名、email 或地址。能重複執行：第二次輸出「沒有要補的項目」，不寫入任何資料。
// 示範站的 workflow 不給 DATABASE_URL，改給 BACKFILL_GATE_URL 與 BACKFILL_DATABASE（#1252）：開始時向種子登入的閘門（資料庫的兩個開關函式）換一組短期密碼，結束時收回。
// 有項目失敗時結束碼是 1。用法與使用時機見 docs/deployment.md 的「補示範資料」。
import './demo-backfill/last-resort.mjs';
import { registerTsHooks } from './ts-hooks.mjs';

const gateUrl = process.env.BACKFILL_GATE_URL;
if (gateUrl ? !process.env.BACKFILL_DATABASE : !process.env.DATABASE_URL) {
  console.error(gateUrl ? '缺少環境變數 BACKFILL_DATABASE' : '缺少環境變數 DATABASE_URL');
  process.exit(1);
}

registerTsHooks();
const { runDemoBackfill, renderBackfillReport, BackfillError } = await import('../src/lib/demo-seed/backfill/run.ts');
const { getPgPool } = await import('../src/lib/pg/drivers.ts');
const { closeSeederLogin, openSeederLogin } = await import('./demo-backfill/seeder-login.mjs');

// repo 與 Actions 的紀錄是公開的。種子與簽署程式的 log（寄信 log 有 email、送簽失敗的 log 有合約編號）一律不輸出，
// 只輸出這支程式自己的報告。
const out = { log: console.log.bind(console), error: console.error.bind(console) };
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = () => {};

let exitCode = 0;
let opened = false;
try {
  if (gateUrl) process.env.DATABASE_URL = await openSeederLogin(gateUrl, process.env.BACKFILL_DATABASE);
  opened = true;
  const who = (await getPgPool().query('SELECT session_user AS u')).rows[0]?.u;
  if (who !== 'demo_seeder') throw new BackfillError('連線身分必須是 demo_seeder');
  const report = await runDemoBackfill({ now: new Date(), env: process.env });
  out.log(renderBackfillReport(report));
  if (report.failed > 0) exitCode = 1;
} catch (error) {
  // 例外訊息可能含 ID、姓名、email 或連線資訊。只印例外類別與錯誤碼（例如 PostgreSQL 的 SQLSTATE）；訊息固定的設定錯誤例外
  if (error instanceof BackfillError) out.error(`補示範資料失敗：${error.message}`);
  else out.error(`補示範資料失敗：${error instanceof Error ? error.constructor.name : '未知例外'}${error?.code ? `（錯誤碼 ${error.code}）` : ''}`);
  exitCode = 1;
} finally {
  if (opened) await getPgPool().end();
  if (gateUrl && opened) {
    await closeSeederLogin(gateUrl).catch((error) => {
      out.error(`種子的登入收不回${error?.code ? `（錯誤碼 ${error.code}）` : ''}`);
      exitCode = 1;
    });
  }
}
process.exit(exitCode);
