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
// 同一份種子資料，兩個載入函式各自讀資料庫，再用地址對到同一個物件比對。

const NOW = new Date();
const ORGS = ['林小姐', '黃小姐', '陳家'];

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
      const overview = await withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewSource(tx, NOW));
      const list = await withTx({ kind: 'org', orgId }, async (tx) => buildLiveAssetRows(await readLiveAssetInput(tx, orgId, NOW, { cases: true, movables: true })));

      const fromOverview = new Map(overview.rows.flatMap((r) => (r.view === 'property' && r.established ? [[r.title, r] as const] : [])));
      const fromList = new Map(list.flatMap((r) => (r.view === 'property' && r.established ? [[r.title, r] as const] : [])));
      expect(fromOverview.size).toBeGreaterThan(0);
      for (const [title, row] of fromOverview) {
        const other = fromList.get(title);
        expect(other, `資產列表沒有物件 ${title}`).toBeDefined();
        expect({ title, health: other!.health, reasons: other!.healthReasons }).toEqual({ title, health: row.health, reasons: row.healthReasons });
      }
    });
  }
});
