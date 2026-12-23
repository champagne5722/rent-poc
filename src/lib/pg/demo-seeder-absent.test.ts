import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// #856，ADR-0115：種子角色 demo_seeder 只在開發、測試與示範站的建置步驟建立，正式環境的設定不建立它。
// 這個測試掃描檔案，確認三件事：
// 1. db/migrations 沒有建立或授權這個角色（migration 在每個環境都會跑）。
// 2. 正式環境的部署設定（.github/workflows、Dockerfile、正式環境用的腳本）沒有建立或呼叫它。
//    deploy/ 只有兩個檔得建立它：映像冒煙測試（宿主機上的暫時容器）與示範站的切換 wizard。它們不是正式環境的部署。
// 3. 建立它的檔案只有一個白名單，新增建立它的檔案要先改這張表並說明理由。

const ROOT = path.resolve(__dirname, '../../..');
/** 示範站與冒煙測試的建置步驟：建立角色的地方，ADR-0115 決議 2。 */
const DEMO_BUILD_STEPS = ['deploy/smoke-test.sh', 'deploy/cloudsql-cutover-wizard.sh'];
const read = (p: string) => readFileSync(path.join(ROOT, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

/** 建立或授權這個角色的敘述。比對註解之外的文字不重要，所以連註解也算：註解裡也不該教人在 migration 建它。 */
const CREATES = /CREATE\s+ROLE\s+"?demo_seeder|GRANT\s+[\w\s,]*\s+TO\s+"?demo_seeder|ALTER\s+ROLE\s+"?demo_seeder|create-demo-seeder|demo-seeder\.sql/i;

describe('正式環境沒有 demo_seeder', () => {
  it('db/migrations 沒有建立、授權或修改這個角色，也沒有引用建立它的檔案', () => {
    const offenders = walk('db/migrations').filter((f) => CREATES.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it('部署設定沒有建立或呼叫它：deploy/（冒煙測試與示範站 wizard 除外）、.github/workflows、Dockerfile、正式環境用的腳本', () => {
    const files = [...walk('deploy').filter((f) => !DEMO_BUILD_STEPS.includes(f)), ...walk('.github/workflows'), 'Dockerfile', 'package.json', 'scripts/migrate.mjs', 'scripts/seed-owner.mjs'];
    const offenders = files.filter((f) => /demo_seeder|demo-seeder/i.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it('建立它的地方只有白名單：db/demo-seeder.sql、scripts/db/create-demo-seeder.mjs 與測試的建置', () => {
    const roots = ['src', 'scripts', 'db', 'deploy', '.github'];
    const holders = roots
      .flatMap((r) => (statSync(path.join(ROOT, r), { throwIfNoEntry: false }) ? walk(r) : []))
      .filter((f) => !f.includes('node_modules') && /\.(ts|mjs|sql|sh|ya?ml)$/.test(f))
      .filter((f) => /demo-seeder\.sql|create-demo-seeder/.test(read(f)))
      .sort();
    expect(holders).toEqual(
      [
        'db/demo-seeder.sql', // 角色的內容
        'deploy/cloudsql-cutover-wizard.sh', // 示範站的建置步驟
        'deploy/smoke-test.sh', // 映像冒煙測試的建置步驟（宿主機上的暫時容器）
        'scripts/db/create-demo-seeder.mjs', // 示範站與本機開發的建置步驟
        'scripts/demo-backfill/rehearse-local.sh', // #1091 補示範資料的本機演練，在演練用的容器建立它
        'scripts/demo-reset/rehearse-local.sh', // #860 示範站清空的本機演練，在演練用的容器建立它
        'scripts/demo-reset/reset-demo.sh', // #860 示範站清空腳本的 seeder 階段，只對示範站執行
        'scripts/e2e/seed-demo-in-process.mjs', // #1324 前台地圖截圖：在 CI 執行機內的記憶體 PGlite 灌示範種子（run-e2e.sh map-shots），不連任何已部署的資料庫
        'scripts/seed.mjs', // 示範資料的種子：用 demo_seeder 連線，說明裡指向建立它的腳本（只在示範站與本機開發執行）
        'src/lib/pg/demo-backfill-gate.pg.test.ts', // #1252 補示範資料的登入閘門，在測試用的 PostgreSQL 建立它
        'src/lib/pg/demo-seeder-absent.test.ts', // 本檔
        'src/lib/pg/test-harness.ts', // 測試的建置步驟
      ].sort(),
    );
  });

  it('補示範資料的登入閘門（#1252）只由設定腳本安裝：migration、deploy/、workflow 與映像都不安裝它', () => {
    const holders = ['src', 'scripts', 'db', 'deploy', '.github']
      .flatMap((r) => walk(r))
      .filter((f) => !f.includes('node_modules') && !/\.test\.(ts|mjs)$/.test(f) && /demo-backfill-gate\.(sql|mjs)/.test(read(f)))
      .sort();
    expect(holders).toEqual([
      'db/demo-backfill-gate.sql', // 說明裡寫安裝它的腳本
      'scripts/db/create-demo-backfill-gate.mjs', // 安裝腳本
      'scripts/demo-backfill/seeder-login.mjs', // 說明裡指向函式的位置
      'scripts/demo-backfill/setup-access.mjs', // 示範站的一次性設定
      'src/lib/pg/demo-backfill-gate-kit.ts', // 測試用的常數
    ]);
    expect(read('Dockerfile')).not.toMatch(/demo-backfill-gate/);
  });

  it('migration 之後、建置步驟之前，資料庫裡沒有 demo_seeder：角色的存在完全來自建置步驟', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const { migrate } = await import('./migrate');
    const { MIGRATIONS_DIR } = await import('./test-harness');
    const db = new PGlite();
    try {
      await migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
      const { rows } = await db.query(`SELECT 1 FROM pg_roles WHERE rolname = 'demo_seeder'`);
      expect(rows).toEqual([]);
      // 沒有這個角色時，時間的規則對所有身分一視同仁：超過 5 分鐘的過去時間被擋
      await db.exec('SET ROLE app_rw');
      await expect(db.query(`SELECT control.require_clock(now() - interval '1 hour')`)).rejects.toThrow('p_now');
    } finally {
      await db.close();
    }
  }, 60_000);
});
