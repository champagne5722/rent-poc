// 明確建立 SEED_OWNER_EMAIL 指定的帳號，替它建一個組織並當 admin（#424、#855 丙段）。
// 先執行 npm run db:migrate。DATABASE_URL 的身分必須是 app_rw，與應用程式相同。
// 必須在該 email 第一次登入之前執行。能重複執行：帳號已存在時沿用，不補成員資格。成功時以 0 結束。
// 用法：DATABASE_URL=postgres://app_rw:...@host/db SEED_OWNER_EMAIL=you@example.com npm run db:seed-owner
import { registerTsHooks } from './ts-hooks.mjs';

if (!process.env.DATABASE_URL) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}
if (!process.env.SEED_OWNER_EMAIL) {
  console.error('缺少環境變數 SEED_OWNER_EMAIL');
  process.exit(1);
}

registerTsHooks();
const { ensureSeedOwnerAccounts } = await import('../src/lib/auth/account-service.ts');
const { withTx } = await import('../src/lib/pg/database.ts');
const { getPgPool } = await import('../src/lib/pg/drivers.ts');

let exitCode = 0;
try {
  const results = await withTx({ kind: 'control' }, (tx) => ensureSeedOwnerAccounts(tx, { now: new Date(), env: process.env }));
  for (const { email, created } of results) console.log(`${created ? '已建立' : '已存在'}：預設屋主的帳號 ${email}`);
  if (results.length === 0) console.log('SEED_OWNER_EMAIL 沒有有效的 email，沒有建立任何帳號');
} catch (error) {
  console.error('建立預設屋主的帳號失敗：', error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  await getPgPool().end();
}
process.exit(exitCode);
