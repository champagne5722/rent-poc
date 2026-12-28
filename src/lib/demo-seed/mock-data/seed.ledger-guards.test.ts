import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../../file-store/local-file-store';
import { withTx } from '../../pg/database';
import { setupRouteDb, type RouteDb } from '../../pg/route-test-kit';
import type { SeedCtx, SeedStepResult } from './seed/ctx';
import { createSeedCtx, runMockSeedWith } from './seed/run';

// #1721：示範資料（和示範站同一份種子）有幾筆不符合帳務的資料庫規則。
// 種子只呼叫正式的寫入函式，所以它也是一個自動檢查：種子寫出不符的資料，或被新規則擋下而少寫，這裡會失敗。
// 筆數由 org.ledger_guard_violations() 數（migration 0621），和部署時印出的是同一份算法。資料庫是 PGlite（app_rw，RLS 生效）。

let kit: RouteDb;
let storeRoot: string;
let ctx: SeedCtx;
let steps: SeedStepResult[];

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-seed-ledger-guards-'));
  ctx = createSeedCtx({ now: new Date(), store: createLocalFileStore(storeRoot) });
  steps = await kit.asSeed(() => runMockSeedWith(ctx));
}, 600_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const orgIds = async () => withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE NOT is_platform ORDER BY id')).rows.map((r) => r.id));

describe('示範資料與帳務的資料庫規則（#1721）', () => {
  it('五類不符的資料都是 0 筆', async () => {
    const total: Record<string, number> = {};
    let receipts = 0;
    for (const orgId of await orgIds()) {
      await withTx({ kind: 'org', orgId }, async (tx) => {
        for (const row of (await tx.query<{ category: string; n: string }>('SELECT category, n::text AS n FROM org.ledger_guard_violations()')).rows) {
          total[row.category] = (total[row.category] ?? 0) + Number(row.n);
        }
        receipts += Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.receipt_confirmations WHERE org_id = current_setting('app.org_id', true)`)).rows[0].n);
      });
    }
    // 控制組：種子真的寫了入帳，0 筆不是因為沒有資料
    expect(receipts).toBeGreaterThan(20);
    expect(total).toEqual({ allocation_on_cancelled_period: 0, period_over_allocated: 0, receipt_after_case_ended: 0, receipt_dated_in_future: 0, deposit_over_expected: 0 });
  });

  it('入帳確認沒有被新的檢查擋下：案件狀態、入帳日的範圍、押金上限', () => {
    const refused = steps.filter((s) => s.result === 'blocked' && /wrong_state|value_date_out_of_range|deposit_exceeds_expected/.test(s.reason ?? ''));
    expect(refused).toEqual([]);
  });
});
