import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fromPgClient } from './executor';
import { migrate } from './migrate';
import { createNoticePrinter } from './migrate-notice';
import { dropTestDatabase } from './pg-database-kit';
import { withClusterLock } from './pg-test-support';
import { MIGRATIONS_DIR } from './test-harness';

// MIL-234：RAISE NOTICE 的文字必須出現在 npm run db:migrate 的輸出，並標出來自哪一個 migration 檔。
// 只在有 TEST_DATABASE_URL 時執行（見 pg-integration.test.ts）。

const adminUrl = process.env.TEST_DATABASE_URL;
const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(MIGRATIONS_DIR, '..', '..');

describe.skipIf(!adminUrl)('migrate 的 NOTICE 輸出', () => {
  let dbName: string;
  let dbUrl: string;
  let dir: string;

  beforeEach(async () => {
    dbName = `notice_${Math.random().toString(36).slice(2, 10)}`;
    const root = new Client({ connectionString: adminUrl });
    await root.connect();
    await root.query(`CREATE DATABASE ${dbName}`);
    await root.end();
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    dbUrl = url.toString();
    dir = await mkdtemp(path.join(tmpdir(), 'migrate-notice-'));
  });
  afterEach(async () => {
    await dropTestDatabase(adminUrl!, dbName);
    await rm(dir, { recursive: true, force: true });
  });

  it('migrate 與 notice 事件：NOTICE 與 WARNING 標出檔名，INFO 不印', async () => {
    await writeFile(
      path.join(dir, '0001_first.sql'),
      `DO $$ BEGIN RAISE NOTICE '甲類轉換 % 筆', 3; RAISE INFO '不該印'; END $$;`,
    );
    await writeFile(path.join(dir, '0002_second.sql'), `DO $$ BEGIN RAISE WARNING '乙類略過 % 筆', 2; END $$;`);
    await writeFile(path.join(dir, '0003_quiet.sql'), 'CREATE TABLE t_quiet (id int);');

    const lines: string[] = [];
    const printer = createNoticePrinter((line) => lines.push(line));
    const client = new Client({ connectionString: dbUrl });
    client.on('notice', printer.onNotice);
    await client.connect();
    try {
      const applied = await migrate(fromPgClient(client), { dir, onStart: printer.onStart });
      expect(applied).toEqual(['0001_first.sql', '0002_second.sql', '0003_quiet.sql']);
    } finally {
      await client.end();
    }
    expect(lines).toEqual(['[0001_first.sql] NOTICE: 甲類轉換 3 筆', '[0002_second.sql] WARNING: 乙類略過 2 筆']);
  });

  it('scripts/migrate.mjs：真實 migration 的 NOTICE 出現在標準輸出，重跑時輸出與以前相同', async () => {
    const run = async () => {
      const { stdout } = await execFileAsync(
        process.execPath,
        ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/migrate.mjs'],
        { cwd: REPO_ROOT, env: { ...process.env, DATABASE_URL: dbUrl }, timeout: 120_000 },
      );
      return stdout;
    };

    // 動到角色的步驟必須排隊，與 createPgTestDatabase 相同
    const first = await withClusterLock(adminUrl!, run);
    // 0089 在空資料庫上印出各類轉換的筆數（全是 0）
    expect(first).toContain('[0089_registration_application_convert.sql] NOTICE: 0089：已成立的物件 0 筆');
    expect(first).toContain('[0089_registration_application_convert.sql] NOTICE: 0089：登錄申請 0 筆');
    // 0084 的 NOTICE 排在 0089 之前，而且每則 NOTICE 都在自己的檔案標籤下
    const noticeLines = first.split('\n').filter((l) => / (NOTICE|WARNING): /.test(l));
    expect(noticeLines.length).toBeGreaterThan(0);
    for (const l of noticeLines) expect(l).toMatch(/^\[(\d{4}_[a-z0-9_]+\.sql|migrate)\] (NOTICE|WARNING): /);
    expect(first.indexOf('[0084_')).toBeLessThan(first.indexOf('[0089_'));
    expect(first).toContain('已執行：');

    // 沒有待執行的 migration 時，不得有任何 NOTICE，輸出與以前相同
    const second = await withClusterLock(adminUrl!, run);
    expect(second).toBe('沒有待執行的 migration\n');
  }, 180_000);
});
