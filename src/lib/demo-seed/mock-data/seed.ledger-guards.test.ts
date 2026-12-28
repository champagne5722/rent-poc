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
// 筆數由 org.ledger_guard_violations() 數（migration 0620），和部署時印出的是同一份算法。資料庫是 PGlite（app_rw，RLS 生效）。
// 這裡證明的是「種子新建的資料」沒有不符，不是示範站資料庫現有的資料：後者要等部署時印出的筆數。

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
  it('數得準的五類都是 0 筆；只能估計的兩類列出筆數，不當成不符', async () => {
    const total: Record<string, number> = {};
    const certainty: Record<string, string> = {};
    let receipts = 0;
    for (const orgId of await orgIds()) {
      await withTx({ kind: 'org', orgId }, async (tx) => {
        for (const row of (await tx.query<{ category: string; certainty: string; n: string }>('SELECT category, certainty, n::text AS n FROM org.ledger_guard_violations()')).rows) {
          total[row.category] = (total[row.category] ?? 0) + Number(row.n);
          certainty[row.category] = row.certainty;
        }
        receipts += Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM org.receipt_confirmations WHERE org_id = current_setting('app.org_id', true)`)).rows[0].n);
      });
    }
    // 控制組：種子真的寫了入帳，0 筆不是因為沒有資料
    expect(receipts).toBeGreaterThan(20);
    const exact = Object.fromEntries(Object.entries(total).filter(([category]) => certainty[category] === 'exact'));
    expect(exact).toEqual({ allocation_on_cancelled_period: 0, period_over_allocated: 0, receipt_dated_in_future: 0, deposit_balance_over_expected: 0, journal_after_case_ended: 0 });
    // 種子在同一次執行裡先入帳、再結案，兩者只隔幾秒，所以「案件結束前後 60 秒內的分錄」會數到正常的入帳。
    // 這一類是上限，不是不符；這裡只確認它被歸在只能估計
    const estimate = Object.fromEntries(Object.entries(total).filter(([category]) => certainty[category] === 'estimate'));
    expect(Object.keys(estimate).sort()).toEqual(['journal_in_ended_case_without_end_event', 'journal_near_case_end']);
    expect(estimate.journal_in_ended_case_without_end_event).toBe(0);
    // 2026-12-28 實測：入帳確認 160 筆，其中 86 筆落在這一類。數字隨種子執行的快慢變動，所以只確認不超過分錄的筆數
    expect(estimate.journal_near_case_end).toBeLessThanOrEqual(receipts);
  });

  it('入帳確認沒有被新的檢查擋下：案件狀態、入帳日的範圍、押金上限', () => {
    const refused = steps.filter((s) => s.result === 'blocked' && /wrong_state|value_date_out_of_range|deposit_exceeds_expected/.test(s.reason ?? ''));
    expect(refused).toEqual([]);
  });
});
