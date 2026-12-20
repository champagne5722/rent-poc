// 本機演練用（#1091）：重現「驗收專用組織與點點簽沙盒種子之前建好的示範站」，再加一組使用者自己建的帳號與組織。
// 舊版 = 模擬簽署服務商、前一天執行、沒有驗收專用組織。DATABASE_URL 的身分必須是 demo_seeder。
import { registerTsHooks } from '../ts-hooks.mjs';

if (!process.env.DATABASE_URL) {
  console.error('缺少環境變數 DATABASE_URL');
  process.exit(1);
}
registerTsHooks();
const { runMockSeed } = await import('../../src/lib/demo-seed/mock-data/seed/run.ts');
const { createAccount } = await import('../../src/lib/auth/account-service.ts');
const { createOwnerOrg } = await import('../../src/lib/orgs/onboarding.ts');
const { createOrgFor } = await import('../../src/lib/demo-seed/mock-data/seed/support.ts');
const { withTx } = await import('../../src/lib/pg/database.ts');
const { getPgPool } = await import('../../src/lib/pg/drivers.ts');

let exitCode = 0;
try {
  const now = new Date();
  const steps = await runMockSeed({ now: new Date(now.getTime() - 86_400_000), env: {} }, { skipAcceptance: true });
  console.log(`舊版種子：建立 ${steps.filter((s) => s.result === 'created').length} 項`);
  const account = await withTx({ kind: 'control' }, async (tx) => (await createAccount(tx, { email: 'stranger@example.net', now })).account);
  await createOrgFor(account, now, (token) => createOwnerOrg(token, { name: '路人甲的屋主組織' }, { now }));
  console.log('已建立使用者自己的帳號與組織');
} catch (error) {
  console.error('舊版種子失敗：', error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  await getPgPool().end();
}
process.exit(exitCode);
