import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate';
import { MIGRATIONS_DIR } from './test-harness';

// #1781 的兩個 migration 各一個交易：0625 是規則，0626 是盤點。用正式的 migration runner 對一個全新的 PGlite 演練失敗與重跑。

const GUARD = '0625_ended_case_journal_guard.sql';
const INVENTORY = '0626_ended_case_journal_inventory.sql';

describe('已結束案件的規則與盤點：執行順序、失敗與重跑（#1781）', () => {
  let db: PGlite;
  let before: string;

  beforeAll(async () => {
    // 這兩個檔之前的全部 migration，當作部署前的資料庫
    before = mkdtempSync(path.join(os.tmpdir(), 'ended-case-migrate-'));
    for (const name of readdirSync(MIGRATIONS_DIR)) if (name < GUARD) cpSync(path.join(MIGRATIONS_DIR, name), path.join(before, name));
    db = new PGlite();
    await db.waitReady;
    await migrate(db, { dir: before, runAs: 'app_owner' });
  }, 300_000);
  afterAll(async () => {
    await db.close();
    rmSync(before, { recursive: true, force: true });
  });

  const run = () => migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' });
  const triggers = async () =>
    (await db.query<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('cases_note_ended', 'ledger_journals_case_guard') ORDER BY tgname`)).rows.map((r) => r.tgname);

  it('盤點失敗：規則已經提交並生效，暫時的讀取政策沒有留下', async () => {
    expect(await triggers()).toEqual([]);
    // 讓盤點失敗：先佔掉它要建立的政策名稱
    await db.exec(`CREATE POLICY inventory_read ON org.ledger_journals FOR SELECT TO app_owner USING (false)`);
    await expect(run()).rejects.toThrow(/already exists/);
    expect(await triggers()).toEqual(['cases_note_ended', 'ledger_journals_case_guard']);
    expect((await db.query<{ tablename: string }>(`SELECT tablename FROM pg_policies WHERE policyname = 'inventory_read'`)).rows).toEqual([{ tablename: 'ledger_journals' }]);
  });

  it('排除原因後重跑：只執行盤點；再跑一次沒有待執行的檔', async () => {
    await db.exec(`DROP POLICY inventory_read ON org.ledger_journals`);
    expect((await run())[0]).toBe(INVENTORY);
    expect(await run()).toEqual([]);
  });
});
