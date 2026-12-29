import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { SeedStepResult } from './seed/ctx';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// #1721：示範資料（和示範站同一份種子）的入帳日期與押金金額都要合規則。
// 種子只呼叫正式的寫入函式：種子寫出不符的資料，或被新規則擋下而少寫，這裡會失敗。
// 這裡證明的是「種子新建的資料」合規則，不是示範站資料庫現有的資料：後者要看部署時 migration 0622 印出的筆數。

let kit: RouteDb;
let storeRoot: string;
let steps: SeedStepResult[];

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-receipt-limits-'));
  const ctx = createSeedCtx({ now: new Date(), store: createLocalFileStore(storeRoot) });
  steps = await kit.asSeed(() => runMockSeedWith(ctx));
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

/** 每個組織各跑一次 sql，把全部的列接在一起。 */
async function inEveryOrg<T>(sql: string): Promise<T[]> {
  const orgs = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE NOT is_platform ORDER BY id')).rows);
  const rows: T[] = [];
  for (const { id } of orgs) rows.push(...(await withTx({ kind: 'org', orgId: id }, async (tx) => (await tx.query<T>(sql)).rows)));
  return rows;
}

describe('示範資料的入帳日期與押金金額（#1721）', () => {
  it('每一類都是 0 筆，含分不清的三類；種子真的寫了入帳', async () => {
    const receipts = await inEveryOrg<{ n: number }>(`SELECT count(*)::int AS n FROM org.receipt_confirmations WHERE org_id = current_setting('app.org_id', true)`);
    expect(receipts.reduce((sum, r) => sum + r.n, 0)).toBeGreaterThan(20);
    const total: Record<string, number> = {};
    for (const row of await inEveryOrg<{ category: string; n: string }>('SELECT category, n::text AS n FROM org.receipt_limit_violations()')) total[row.category] = (total[row.category] ?? 0) + Number(row.n);
    expect(total).toEqual({ value_date_after_recorded_day: 0, value_date_before_lease: 0, deposit_over_expected: 0, journal_mismatch: 0, signing_date_missing: 0, term_start_missing: 0, case_signing_date_missing: 0 });
  });

  it('能登錄入帳的案件（有押金台帳）都查得到簽約日與租約開始日，不會因為缺來源被擋', async () => {
    const missing = await inEveryOrg<{ case_kind: string; state: string }>(
      `SELECT c.case_kind, c.state FROM org.deposit_ledgers d
         JOIN org.cases c ON c.org_id = d.org_id AND c.id = d.case_id
        WHERE d.org_id = current_setting('app.org_id', true) AND (SELECT f.before_problem FROM org.case_receipt_floor(d.case_id) f) IS DISTINCT FROM 'value_date_before_lease'`,
    );
    expect(missing).toEqual([]);
  });

  it('沒有入帳被新的檢查擋下', () => {
    expect(steps.filter((s) => s.result === 'blocked' && /value_date|signing_date_missing|term_start_missing|deposit_exceeds_expected/.test(s.reason ?? ''))).toEqual([]);
  });
});
