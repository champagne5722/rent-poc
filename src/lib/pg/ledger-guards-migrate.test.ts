import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate';
import { MIGRATIONS_DIR } from './test-harness';

// #1721 盲審必改 2 的演練：帳務的兩個 migration 分兩個交易執行，第二個失敗時會怎樣、重跑會怎樣。
// 用正式的 migration runner（src/lib/pg/migrate.ts）對一個全新的 PGlite 執行。
//   0620_ledger_guard_inventory.sql  盤點（只讀）
//   0621_ledger_guards.sql           第一階段的規則
// 另外演練第二階段的暫存檔（db/staged/）：在第一階段之後套上，能重複執行。

/** 帳務防線第二階段的 SQL。還不是 migration，測試跑完 db/migrations/ 之後自己套；搬成 migration 之後這一段拿掉。 */
const LEDGER_GUARDS_PHASE2_SQL = readFileSync(fileURLToPath(new URL('../../../db/staged/ledger_guards_phase2.sql', import.meta.url)), 'utf8');

const INVENTORY = '0620_ledger_guard_inventory.sql';
const GUARDS = '0621_ledger_guards.sql';
const GUARD_TRIGGERS = ['cases_note_ended', 'ledger_journals_case_guard', 'receipt_allocation_period_guard', 'receipt_confirmation_date_guard'];

describe('帳務 migration 的執行順序、失敗與重跑（#1721）', () => {
  let db: PGlite;
  let dirWithoutLedger: string;

  beforeAll(async () => {
    // 這兩個檔之前的全部 migration，當作部署前的資料庫
    dirWithoutLedger = mkdtempSync(path.join(os.tmpdir(), 'ledger-guards-migrate-'));
    for (const name of readdirSync(MIGRATIONS_DIR)) {
      if (name < INVENTORY) cpSync(path.join(MIGRATIONS_DIR, name), path.join(dirWithoutLedger, name));
    }
    db = new PGlite();
    await db.waitReady;
    await migrate(db, { dir: dirWithoutLedger, runAs: 'app_owner' });
  }, 300_000);
  afterAll(async () => {
    await db.close();
    rmSync(dirWithoutLedger, { recursive: true, force: true });
  });

  const applied = async () => (await db.query<{ filename: string }>(`SELECT filename FROM control.schema_migrations WHERE filename >= $1 ORDER BY filename`, [INVENTORY])).rows.map((r) => r.filename);
  const triggers = async () =>
    (await db.query<{ tgname: string }>(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgname = ANY($1::text[]) ORDER BY tgname`, [[...GUARD_TRIGGERS, 'receivable_period_cancel_guard']])).rows.map((r) => r.tgname);
  const inventoryExists = async () => (await db.query<{ t: string | null }>(`SELECT to_regprocedure('org.ledger_guard_violations()')::text AS t`)).rows[0].t !== null;
  const policies = async () => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_policies WHERE policyname = 'inventory_read'`)).rows[0].n;

  it('控制組：部署前沒有盤點函式，也沒有這些觸發器', async () => {
    expect(await inventoryExists()).toBe(false);
    expect(await triggers()).toEqual([]);
  });

  it('第二個 migration 失敗：整個檔回滾，盤點已經提交，資料庫沒有只裝一半的規則', async () => {
    // 讓 0621 失敗：先佔掉它要建立的一個函式名稱
    await db.exec(`CREATE FUNCTION org.receipt_confirmation_date_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`);
    await expect(migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' })).rejects.toThrow(/already exists/);

    expect(await applied()).toEqual([INVENTORY]);
    expect(await inventoryExists()).toBe(true);
    // 0621 裡排在失敗之前的觸發器也一起回滾了
    expect(await triggers()).toEqual([]);
    // 盤點用的暫時讀取政策沒有留下
    expect(await policies()).toBe(0);
  });

  it('排除原因後重跑：只執行第二個，四個觸發器都在', async () => {
    await db.exec(`DROP FUNCTION org.receipt_confirmation_date_guard()`);
    expect(await migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' })).toEqual([GUARDS]);
    expect(await applied()).toEqual([INVENTORY, GUARDS]);
    expect(await triggers()).toEqual([...GUARD_TRIGGERS].sort());
  });

  it('再跑一次：沒有待執行的 migration', async () => {
    expect(await migrate(db, { dir: MIGRATIONS_DIR, runAs: 'app_owner' })).toEqual([]);
  });

  it('第一階段不含第二階段的規則：取消期別的觸發器要等暫存檔', async () => {
    expect(await triggers()).not.toContain('receivable_period_cancel_guard');
  });

  it('第二階段的暫存檔：套一次、再套一次都成功，取消期別的觸發器只有一個', async () => {
    for (let i = 0; i < 2; i += 1) {
      await db.exec(`BEGIN; SET LOCAL ROLE app_owner;\n${LEDGER_GUARDS_PHASE2_SQL}\nCOMMIT;`);
    }
    expect(await triggers()).toEqual([...GUARD_TRIGGERS, 'receivable_period_cancel_guard'].sort());
  });
});
