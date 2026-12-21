// 本機演練用（#1091、#1214）：用舊版種子建示範站，再加一組使用者自己建的帳號與組織。
// OLD_SEED_ROOT 是舊版 commit 的程式（rehearse-local.sh 用 git archive 取出），所以建出來的資料就是那一版種子的結果，不是模擬。
// OLD_SEED_SIGNING=mock：簽署中的文件掛在模擬服務商，沒有驗收專用組織（#1091 的情境）。
// OLD_SEED_SIGNING=sandbox：簽署中的文件是點點簽任務，有驗收專用組織（現在的示範站）。
// 建置日是 OLD_SEED_DAYS_AGO 天前（預設 1）。DATABASE_URL 的身分必須是 demo_seeder。工作目錄必須是 OLD_SEED_ROOT（種子讀字型檔）。
import { pathToFileURL } from 'node:url';

const root = process.env.OLD_SEED_ROOT;
if (!process.env.DATABASE_URL || !root) {
  console.error('缺少環境變數 DATABASE_URL 或 OLD_SEED_ROOT');
  process.exit(1);
}
const load = (path) => import(pathToFileURL(`${root}/${path}`).href);
(await load('scripts/ts-hooks.mjs')).registerTsHooks();
const { runMockSeed } = await load('src/lib/demo-seed/mock-data/seed/run.ts');
const { createAccount } = await load('src/lib/auth/account-service.ts');
const { createOwnerOrg } = await load('src/lib/orgs/onboarding.ts');
const { createOrgFor } = await load('src/lib/demo-seed/mock-data/seed/support.ts');
const { withTx } = await load('src/lib/pg/database.ts');
const { getPgPool } = await load('src/lib/pg/drivers.ts');

const sandbox = process.env.OLD_SEED_SIGNING === 'sandbox';
const days = Number(process.env.OLD_SEED_DAYS_AGO ?? 1);
let exitCode = 0;
try {
  const now = new Date();
  const steps = await runMockSeed({ now: new Date(now.getTime() - days * 86_400_000), env: sandbox ? process.env : {} }, { skipAcceptance: !sandbox });
  console.log(`舊版種子（${days} 天前）：建立 ${steps.filter((s) => s.result === 'created').length} 項`);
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
