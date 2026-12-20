import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLiveAssetInput } from '../asset-list/live-load';
import { EXPIRY_WARNING_DAYS, REPAIR_OVERDUE_DAYS, VACANCY_ATTENTION_DAYS, VACANCY_RISK_DAYS } from '../asset-list/live-health';
import { buildLiveAssetRows } from '../asset-list/live-rows';
import { createLocalFileStore } from '../file-store/local-file-store';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { loadAssetOverviewFacts } from './load';

// 資產列表與資產總覽對同一個物件說同樣的話（#963）。總覽第二版不顯示健康度的名稱，改寫事實與數字，
// 所以比的是事實：資產列表寫「空置 N 天」「修繕超過 14 天」「租約 60 天內到期」的物件，總覽的「要處理」有同一件事、同一個數字，反過來也是。
// 同一份種子資料，兩個載入函式各自讀資料庫，再用物件編號對到同一個物件雙向比對。

const NOW = new Date();
const ORGS = ['林小姐', '黃小姐', '陳家', '好室包租股份有限公司', '大城不動產經紀股份有限公司'];

let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'list-parity-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

const max = (days: number[]) => (days.length > 0 ? Math.max(...days) : null);

describe('同一個物件在資產列表與資產總覽的事實', () => {
  for (const orgName of ORGS) {
    it(`${orgName}：空置天數、逾期的修繕與快到期的租約相同`, async () => {
      const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName])).rows[0].id);
      const overview = await withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewFacts(tx, NOW));
      const list = await withTx({ kind: 'org', orgId }, async (tx) => buildLiveAssetRows(await readLiveAssetInput(tx, orgId, NOW, { cases: true, movables: true })));

      // 用物件編號對（兩頁的列編號都是物件群組的編號），不用地址：同一個地址可以有多個物件
      const fromList = new Map(
        list.flatMap((r) => {
          if (r.view !== 'property' || !r.established) return [];
          const text = r.healthReasons.join('\n');
          return [
            [
              r.id,
              {
                vacantOverRisk: Number(/空置超過 \d+ 天（空置 (\d+) 天）/.exec(text)?.[1] ?? NaN) || null,
                vacantAttention: Number(/空置 \d+ 到 \d+ 天（空置 (\d+) 天）/.exec(text)?.[1] ?? NaN) || null,
                repairOverdue: text.includes('修繕開了超過'),
                leaseEnding: text.includes('天內到期'),
              },
            ] as const,
          ];
        }),
      );
      const fromOverview = new Map(
        overview.properties
          .filter((p) => p.registration === null)
          .map((p) => {
            const vacant = p.units.flatMap((u) => (u.vacantDays === null ? [] : [u.vacantDays]));
            return [
              p.id,
              {
                vacantOverRisk: max(vacant.filter((d) => d > VACANCY_RISK_DAYS)),
                vacantAttention: max(vacant.filter((d) => d >= VACANCY_ATTENTION_DAYS && d <= VACANCY_RISK_DAYS)),
                repairOverdue: p.repairs.some((r) => r.openDays > REPAIR_OVERDUE_DAYS),
                leaseEnding: p.leases.some((l) => l.daysLeft <= EXPIRY_WARNING_DAYS && !l.renewing),
              },
            ] as const;
          }),
      );
      expect(fromOverview.size).toBeGreaterThan(0);
      // 雙向：兩邊的物件集合相同，再逐一比事實
      expect([...fromList.keys()].sort()).toEqual([...fromOverview.keys()].sort());
      for (const [id, expected] of fromOverview) expect({ id, ...fromList.get(id) }).toEqual({ id, ...expected });
    });
  }
});
