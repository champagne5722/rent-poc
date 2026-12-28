// 在 PGlite 內灌示範種子（#1324）。只有 scripts/smoke/pg-socket-server.mjs 在 E2E_SEED_DEMO=1 時呼叫（run-e2e.sh map-shots）。
// 種子和示範站是同一份：src/lib/demo-seed/mock-data/seed/run.ts 的 runMockSeed（scripts/seed.mjs 也呼叫它），全部走正式的寫入函式。
// 差別只有連線方式：示範站用 demo_seeder 登入 PostgreSQL；這裡 PGlite 與伺服器在同一個行程，
// 所以建立種子角色後，把這條連線的身分暫時換成 demo_seeder（和測試的 asSeed 同一做法，src/lib/pg/test-harness.ts），灌完換回。
// 略過驗收專用的組織與案件（skipAcceptance）：找租屋頁只用公開刊登，不需要它們，可省下大部分時間。
// 檔案儲存寫到 APP_DATA_DIR（run-e2e.sh 的暫存目錄，結束時刪掉）。不讀、不印任何金鑰。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** only='prepared'（#1774）：只建平台營運者與部署後驗收的起點資料，不灌整份示範資料。 */
export async function seedDemoInProcess(db, root, only = null) {
  const at = (rel) => pathToFileURL(path.join(root, rel)).href;
  const { registerTsHooks } = await import(at('scripts/ts-hooks.mjs'));
  registerTsHooks();
  await db.exec(readFileSync(path.join(root, 'db', 'demo-seeder.sql'), 'utf8'));
  // 別名：eslint 的 react-hooks/rules-of-hooks 會把 use 開頭的名字當成 Hook（route-test-kit.ts 同一做法）
  const { useTxDriver: installTxDriver } = await import(at('src/lib/pg/database.ts'));
  const { pgliteDriver } = await import(at('src/lib/pg/drivers.ts'));
  const { createSeedCtx, runMockSeed, runMockSeedWith } = await import(at('src/lib/demo-seed/mock-data/seed/run.ts'));

  // 示範站的種子也不呼叫點點簽：這裡清掉金鑰，簽署一律走模擬
  const env = { ...process.env };
  delete env.DOTTEDSIGN_CLIENT_ID;
  delete env.DOTTEDSIGN_CLIENT_SECRET;

  const started = Date.now();
  installTxDriver(pgliteDriver(db));
  await db.exec('SET SESSION AUTHORIZATION demo_seeder');
  try {
    let steps;
    if (only === 'prepared') {
      const ctx = createSeedCtx({ now: new Date(), env });
      await runMockSeedWith(ctx, { upTo: 'platform_operators', skipAcceptance: true });
      const { seedAcceptancePrepared } = await import(at('src/lib/demo-seed/mock-data/seed/acceptance-prepared.ts'));
      steps = await seedAcceptancePrepared(ctx);
    } else steps = await runMockSeed({ now: new Date(), env }, { skipAcceptance: true });
    console.log(`示範種子完成：${steps.length} 步，${Math.round((Date.now() - started) / 1000)} 秒`);
  } finally {
    // PGlite 的 RESET SESSION AUTHORIZATION 不會回到原本的身分，所以明確指定登入時的 postgres
    await db.exec('SET SESSION AUTHORIZATION postgres');
    installTxDriver(undefined);
  }
}
