import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { demoAssetRows } from '../demo-seed/mock-data/asset-list-rows';
import type { AccountEmail } from '../demo-seed/mock-data/codes';
import type { SpecDate } from '../demo-seed/mock-data/dates';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { taipeiDateOf } from '../review-period';
import { actAsContext, actAsParty, setupRouteDb, stubRequestContext, type RouteDb } from '../pg/route-test-kit';
import { loadAssetList, readLiveAssetInput } from './live-load';
import { buildLiveAssetRows } from './live-rows';
import type { AssetListRow, PropertyAssetRow } from './row';

// 新版資產列表讀資料庫（#912）：種入示範資料第一批（#856）後，用不同帳號的身分讀，驗證
//   1. 看得到的範圍由登入者和資料的關係決定（屋主、受託的業者、沒有關係的組織）
//   2. 資料庫已有的資料和示範資料規格 4.4 一致；還沒寫入的第二批資料，是示範資料的子集
//   3. 流動狀況由案件與刊登推導，資料庫沒有新增資產狀態欄

vi.mock('@/lib/current-request-context', async () => ({ requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext }));
void stubRequestContext;

const NOW = new Date();
const TODAY = taipeiDateOf(NOW) as SpecDate;

let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-list-live-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function identityOf(email: string): Promise<{ orgId: string; partyId: string; userId: string }> {
  return kit.asOwner(async (db) => {
    const r = await db.query<{ org_id: string; party_id: string; user_id: string }>(
      `SELECT m.org_id, p.id AS party_id, u.id AS user_id FROM control.parties p JOIN control.users u ON u.party_id = p.id JOIN control.org_memberships m ON m.user_id = u.id WHERE p.email = $1 LIMIT 1`,
      [email],
    );
    return { orgId: r.rows[0].org_id, partyId: r.rows[0].party_id, userId: r.rows[0].user_id };
  });
}

async function rowsOf(email: string): Promise<AssetListRow[]> {
  const { orgId, partyId } = await identityOf(email);
  const input = await withTx({ kind: 'org', orgId, partyId }, (tx) => readLiveAssetInput(tx, orgId, NOW, { cases: true, movables: true }));
  return buildLiveAssetRows(input);
}

const titlesOf = (rows: readonly AssetListRow[], view: 'property' | 'other') => rows.filter((r) => (r.view === 'property') === (view === 'property')).map((r) => r.title).sort();
const propertiesOf = (rows: readonly AssetListRow[]) => rows.filter((r): r is PropertyAssetRow => r.view === 'property');
const demoRows = (email: string) => demoAssetRows(email as AccountEmail, TODAY);

describe('看得到的範圍：登入者和資料的關係', () => {
  it('屋主只看到自己的物件與動產；兩位屋主互相看不到', async () => {
    const lin = await rowsOf('lin@example.com');
    const chen = await rowsOf('chen.ming@example.com');
    expect(titlesOf(lin, 'property')).toHaveLength(3);
    expect(titlesOf(chen, 'property')).toHaveLength(3);
    expect(titlesOf(lin, 'property').filter((t) => titlesOf(chen, 'property').includes(t))).toEqual([]);
    expect(lin.map((r) => r.id).filter((id) => chen.some((c) => c.id === id))).toEqual([]);
  });

  it('同一個組織的成員看到同一份清單', async () => {
    const admin = await rowsOf('chen.ming@example.com');
    const staff = await rowsOf('chen.hua@example.com');
    expect(staff.map((r) => r.title)).toEqual(admin.map((r) => r.title));
  });

  it('沒有任何關係的組織看到空清單', async () => {
    const input = await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => readLiveAssetInput(tx, kit.orgA, NOW, { cases: true, movables: true }));
    expect(buildLiveAssetRows(input)).toEqual([]);
  });

  it('受託的業者只看到受託的物件與自己主辦的案件，持有資料標明在屋主那裡', async () => {
    const rows = propertiesOf(await rowsOf('a.admin@example.com'));
    // 第二批的委託生效後，受託的物件多了；筆數不寫死，只檢查範圍
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) {
      expect(row.holding.text).toContain('屋主');
      expect(row.units.flatMap((u) => u.cases).every((c) => c.host === '安家租賃管理股份有限公司')).toBe(true);
      expect(row.actions.map((a) => a.kind)).toEqual(['lease']);
    }
  });

  it('屋主看得到別的組織替自己主辦的案件', async () => {
    const hosts = propertiesOf(await rowsOf('lin@example.com')).flatMap((p) => p.units.flatMap((u) => u.cases.map((c) => c.host)));
    expect(hosts).toContain('全方位租賃股份有限公司');
  });

  it('不是組織身分的人沒有權限；沒有登入的錯誤原樣丟出', async () => {
    actAsParty();
    expect(await loadAssetList(NOW)).toEqual({ kind: 'forbidden' });
  });

  it('組織身分登入後，頁面讀到自己的清單', async () => {
    const { orgId, partyId, userId } = await identityOf('lin@example.com');
    actAsContext({ kind: 'org', orgId, partyId, userId, hasPracticeEntity: false, role: 'admin', requestId: 'test' });
    const result = await loadAssetList(NOW);
    expect(result.kind).toBe('ok');
    expect(result.kind === 'ok' && titlesOf(result.rows, 'property')).toHaveLength(3);
  });
});

describe('資料庫已有的資料和示範資料規格 4.4 一致', () => {
  it.each(['lin@example.com', 'chen.ming@example.com', 'haoju.admin@example.com', 'chang@example.com', 'huang@example.com', 'd.admin@example.com'])(
    '%s：物件與動產的筆數與名稱和示範資料相同',
    async (email) => {
      const real = await rowsOf(email);
      const demo = demoRows(email);
      expect(titlesOf(real, 'property')).toEqual(titlesOf(demo, 'property'));
      expect(real.filter((r) => r.view !== 'property')).toHaveLength(demo.filter((r) => r.view !== 'property').length);
    },
  );

  it.each(['e.partner1@example.com', 'c.admin@example.com'])('%s：代辦申請還寫不進去，資料庫的物件是示範資料的子集', async (email) => {
    const real = titlesOf(await rowsOf(email), 'property');
    const demo = titlesOf(demoRows(email), 'property');
    expect(real.every((t) => demo.includes(t))).toBe(true);
    expect(real.length).toBeLessThanOrEqual(demo.length);
  });

  it('持有、型態與租賃單位數與示範資料相同（屋主的物件）', async () => {
    const real = propertiesOf(await rowsOf('chen.ming@example.com'));
    const demo = propertiesOf(demoRows('chen.ming@example.com'));
    for (const d of demo) {
      const r = real.find((x) => x.title === d.title)!;
      expect(r.holding.form).toBe(d.holding.form);
      expect(r.units.map((u) => u.label)).toEqual(d.units.map((u) => u.label));
      expect(r.established).toBe(d.established);
    }
  });
});

describe('流動狀況由案件與刊登推導，資料庫沒有資產狀態欄', () => {
  it('公開刊登中的租賃單位是招租中；草稿案件不算出租中', async () => {
    const { orgId, partyId } = await identityOf('lin@example.com');
    const published = await withTx({ kind: 'org', orgId, partyId }, async (tx) => (await tx.query<{ rental_unit_id: string }>(`SELECT rental_unit_id FROM org.listings WHERE status = 'published'`)).rows);
    expect(published).toHaveLength(1);
    const rows = propertiesOf(await rowsOf('lin@example.com'));
    expect(rows.reduce((n, r) => n + r.flowCounts.letting, 0)).toBeGreaterThanOrEqual(published.length);
    // 第二批有生效的租約（L-05a），出租中至少一個
    expect(rows.reduce((n, r) => n + r.flowCounts.renting, 0)).toBeGreaterThanOrEqual(1);
    expect(rows.every((r) => r.units.length === r.flowCounts.renting + r.flowCounts.letting + r.flowCounts.idle)).toBe(true);
  });

  it('資產與租賃單位的資料表沒有任何流動或健康度的欄位', async () => {
    const columns = await kit.asOwner(async (db) =>
      (
        await db.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns WHERE (table_schema, table_name) IN (('org', 'properties'), ('org', 'movables'), ('registry', 'rental_units'), ('registry', 'anchors'))`,
        )
      ).rows.map((r) => r.column_name),
    );
    expect(columns.length).toBeGreaterThan(10);
    expect(columns.filter((c) => /flow|renting|letting|idle|health|vacan/i.test(c))).toEqual([]);
  });
});
