// 冒煙用：沒有 Docker 時，用 PGlite 加 socket 當 PostgreSQL。單一連線，所以應用程式要設 PG_POOL_MAX=1。
// 用法：在 worktree 根目錄 `node --experimental-strip-types scripts/smoke/pg-socket-server.mjs`（通常由 run-smoke.sh 啟動）。
// 環境變數 PG_PORT（預設 54388）。啟動完成後印出一行 `ready`。
// 需要 node_modules 有 @electric-sql/pglite 與 @electric-sql/pglite-socket，兩者都在 devDependencies（#792，CI 的可用性檢查要用）。
// pglite-socket 的 peer 鎖定 pglite 的確切版本，升級 pglite 時必須一起升級（0.2.20 對應 pglite 0.5.17）。
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const require = createRequire(path.join(root, 'package.json'));
const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
const { PGLiteSocketServer } = await import(pathToFileURL(require.resolve('@electric-sql/pglite-socket')).href);
const { migrate } = await import(pathToFileURL(path.join(root, 'src/lib/pg/migrate.ts')).href);

const db = new PGlite();
await db.waitReady;
const applied = await migrate(db, { dir: path.join(root, 'db/migrations'), runAs: 'app_owner' });
console.log('migrated', applied.length);
// E2E_SEED_DEMO=1（scripts/e2e/run-e2e.sh map-shots，#1324）：先灌示範種子再開放連線。
// E2E_SEED_DEMO=prepared（run-e2e.sh acceptance，#1774）：只灌部署後驗收的起點資料。其他用途不灌，資料庫維持全新。
if (process.env.E2E_SEED_DEMO === '1' || process.env.E2E_SEED_DEMO === 'prepared') {
  const { seedDemoInProcess } = await import(pathToFileURL(path.join(root, 'scripts/e2e/seed-demo-in-process.mjs')).href);
  await seedDemoInProcess(db, root, process.env.E2E_SEED_DEMO === 'prepared' ? 'prepared' : null);
}
await db.exec('SET ROLE app_rw');
const server = new PGLiteSocketServer({ db, port: Number(process.env.PG_PORT ?? 54388), host: '127.0.0.1' });
await server.start();
console.log('ready');
