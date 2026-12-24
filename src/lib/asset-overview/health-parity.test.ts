import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLiveAssetInput } from '../asset-list/live-load';
import { buildLiveAssetRows } from '../asset-list/live-rows';
import { createLocalFileStore } from '../file-store/local-file-store';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { loadAssetOverviewSource } from './load';

// 資產列表與資產總覽對同一個物件顯示相同的健康度與原因（#963）。
// 同一份種子資料，兩個載入函式各自讀資料庫，再用物件編號對到同一個物件雙向比對。

const NOW = new Date();
const ORGS = ['林小姐', '黃小姐', '陳家'];
// 業者的流動狀況件數也要一致（#1114）：別人的案件與屋主的刊登都經 registry.unit_outside_flow 進同一個推導
// 好室包租是承租單位的包租業者：待轉租與招租中只有它看得到（#1323），兩頁的件數也要一致
const OPERATORS = ['大城不動產經紀股份有限公司', '全方位租賃股份有限公司', '安家租賃管理股份有限公司', '好室包租股份有限公司'];

let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'health-parity-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

describe('同一個物件在資產列表與資產總覽的健康度', () => {
  for (const orgName of ORGS) {
    it(`${orgName}：每個物件的健康度與原因相同`, async () => {
      const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName])).rows[0].id);
      const overview = await withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewSource(tx, NOW, orgId));
      const list = await withTx({ kind: 'org', orgId }, async (tx) => buildLiveAssetRows(await readLiveAssetInput(tx, orgId, NOW, { cases: true, movables: true })));

      // 用物件編號對（兩頁的列編號都是物件群組的編號），不用地址：同一個地址可以有多個物件
      const pick = <R extends { view: string; established?: boolean; id: string; health?: unknown; healthReasons?: unknown }>(rows: readonly R[]) =>
        new Map(rows.flatMap((r) => (r.view === 'property' && r.established ? [[r.id, { health: r.health, reasons: r.healthReasons }] as const] : [])));
      const fromOverview = pick(overview.rows);
      const fromList = pick(list);
      expect(fromOverview.size).toBeGreaterThan(0);
      // 雙向：兩邊的物件集合相同，再逐一比等級與原因
      expect([...fromList.keys()].sort()).toEqual([...fromOverview.keys()].sort());
      for (const [id, expected] of fromOverview) expect({ id, ...fromList.get(id) }).toEqual({ id, ...expected });
    });
  }
});

describe('同一個物件在資產列表與資產總覽的流動狀況件數（#912、#1111、#1114）', () => {
  for (const orgName of [...ORGS, ...OPERATORS]) {
    it(`${orgName}：每個物件的出租中、招租中、待轉租、閒置件數相同，整戶不算`, async () => {
      const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName])).rows[0].id);
      const overview = await withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewSource(tx, NOW, orgId));
      const list = await withTx({ kind: 'org', orgId }, async (tx) => buildLiveAssetRows(await readLiveAssetInput(tx, orgId, NOW, { cases: true, movables: true })));
      const pick = <R extends { view: string; established?: boolean; id: string; flowCounts?: unknown }>(rows: readonly R[]) =>
        new Map(rows.flatMap((r) => (r.view === 'property' && r.established ? [[r.id, r.flowCounts] as const] : [])));
      const fromOverview = pick(overview.rows);
      const fromList = pick(list);
      expect(fromOverview.size).toBeGreaterThan(0);
      for (const [id, counts] of fromOverview) expect({ id, counts: fromList.get(id) }).toEqual({ id, counts });
    });
  }
});

describe('待轉租只給承租單位的包租業者（#1323）', () => {
  const flowCountsOf = async (orgName: string) => {
    const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName])).rows[0].id);
    const list = await withTx({ kind: 'org', orgId }, async (tx) => buildLiveAssetRows(await readLiveAssetInput(tx, orgId, NOW, { cases: true, movables: true })));
    const overview = await withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewSource(tx, NOW, orgId));
    const pickOf = (rows: readonly { view: string; title?: string; flowCounts?: unknown }[]) => rows.find((r) => r.view === 'property' && r.title?.includes('文化路一段（示範）66 號 4 樓'))?.flowCounts;
    return { list: pickOf(list), overview: pickOf(overview.rows) };
  };

  it('好室包租（承租 RE-10 的五個單位）：轉租生效的是出租中，草擬與簽署中的是招租中；兩頁相同', async () => {
    const { list, overview } = await flowCountsOf('好室包租股份有限公司');
    expect(list).toEqual({ renting: 1, letting: 4, awaiting_sublease: 0, idle: 0 });
    expect(overview).toEqual(list);
  });

  it('屋主（好居投資）看到五個單位都是出租中，沒有待轉租；兩頁相同', async () => {
    const { list, overview } = await flowCountsOf('好居投資股份有限公司');
    expect(list).toEqual({ renting: 5, letting: 0, awaiting_sublease: 0, idle: 0 });
    expect(overview).toEqual(list);
  });
});
