// 本機起一個灌好完整示範種子（含驗收專用組織）的 PGlite socket。在 repo 根目錄執行。
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const require = createRequire(path.join(root, 'package.json'));
const at = (rel) => pathToFileURL(path.join(root, rel)).href;
const { PGlite } = await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
const { PGLiteSocketServer } = await import(pathToFileURL(require.resolve('@electric-sql/pglite-socket')).href);
const { migrate } = await import(at('src/lib/pg/migrate.ts'));
const { registerTsHooks } = await import(at('scripts/ts-hooks.mjs'));

const db = new PGlite();
await db.waitReady;
await migrate(db, { dir: path.join(root, 'db/migrations'), runAs: 'app_owner' });
registerTsHooks();
await db.exec(readFileSync(path.join(root, 'db', 'demo-seeder.sql'), 'utf8'));
const { useTxDriver: install } = await import(at('src/lib/pg/database.ts'));
const { pgliteDriver } = await import(at('src/lib/pg/drivers.ts'));
const { runMockSeed } = await import(at('src/lib/demo-seed/mock-data/seed/run.ts'));
const env = { ...process.env };
delete env.DOTTEDSIGN_CLIENT_ID;
delete env.DOTTEDSIGN_CLIENT_SECRET;
install(pgliteDriver(db));
await db.exec('SET SESSION AUTHORIZATION demo_seeder');
const steps = await runMockSeed({ now: new Date(), env }, {});
await db.exec('SET SESSION AUTHORIZATION postgres');
install(undefined);
console.log('seeded', steps.length);
await db.exec('SET ROLE app_rw');
const server = new PGLiteSocketServer({ db, port: 54999, host: '127.0.0.1' });
await server.start();
console.log('ready');
