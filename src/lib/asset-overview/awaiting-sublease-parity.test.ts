import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadAssetDetailIn } from '../asset-detail/load';
import { abandonCase } from '../case-store/case-abandon';
import { readLiveAssetInput } from '../asset-list/live-load';
import { buildLiveAssetRows } from '../asset-list/live-rows';
import type { PropertyAssetRow } from '../asset-list/row';
import { createLocalFileStore } from '../file-store/local-file-store';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { toDbContext, type RequestContext } from '../request-context';
import { taipeiDateOf } from '../review-period';
import { loadAssetOverviewSource } from './load';

// 待轉租（#1323）：資產列表、資產總覽、資產詳情對同一組資料的流動狀況相同，而且待轉租至少有 1 件。
// 資料：示範種子的包租（好室包租承租 RE-10 的五個單位）。種子裡 0001 的轉租生效中、0002 簽署中、0003 到 0005 草擬中。
// 這個測試用正式的放棄轉移（abandonCase）放棄三件草擬中的轉租，不碰生效中與簽署中的：
// 種子裡 0004、0005 有公開刊登。結果：0001 出租中、0002 招租中（轉租簽署中）、0003 待轉租、0004 與 0005 招租中（公開刊登），三種狀況都出現。只改這個測試自己的資料庫，不改示範種子。

type OrgRc = Extract<RequestContext, { kind: 'org' }>;

const NOW = new Date();
const TODAY = taipeiDateOf(NOW);
const OPERATOR = '好室包租股份有限公司';
const OWNER = '好居投資股份有限公司';
let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'awaiting-sublease-parity-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
  const rc = await rcOf(OPERATOR);
  await withTx(toDbContext(rc), async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.cases WHERE case_kind = 'sublease' AND state = 'draft' ORDER BY id`);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(await abandonCase(tx, row.id, { actorPartyId: rc.partyId })).toMatchObject({ ok: true, state: 'aborted' });
  });
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function rcOf(orgName: string): Promise<OrgRc> {
  return kit.asOwner(async (db) => {
    const { rows } = await db.query<{ org_id: string; user_id: string; party_id: string }>(
      `SELECT m.org_id, u.id AS user_id, u.party_id FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
        WHERE o.name = $1 AND m.role = 'admin' ORDER BY m.created_at LIMIT 1`,
      [orgName],
    );
    return { kind: 'org', orgId: rows[0].org_id, hasPracticeEntity: false, userId: rows[0].user_id, partyId: rows[0].party_id, role: 'admin', requestId: 'test' };
  });
}

async function threeViews(orgName: string) {
  const rc = await rcOf(orgName);
  const input = await withTx(toDbContext(rc), (tx) => readLiveAssetInput(tx, rc.orgId, NOW, { cases: true, movables: true }));
  const list = buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established);
  const overview = await withTx(toDbContext(rc), (tx) => loadAssetOverviewSource(tx, NOW));
  const overviewCounts = new Map(overview.rows.flatMap((r) => (r.view === 'property' && r.established ? [[r.id, r.flowCounts] as const] : [])));
  const details = new Map<string, string[][]>();
  for (const row of list) {
    const result = await withTx(toDbContext(rc), (tx) => loadAssetDetailIn(tx, rc, row.id, TODAY));
    if (result.kind !== 'ok') throw new Error(`${orgName} 讀不到 ${row.title}：${result.kind}`);
    details.set(row.id, result.detail.units.map((u) => [u.label, u.flow]));
  }
  return { list, overviewCounts, details };
}

describe('待轉租：資產列表、資產總覽、資產詳情一致（#1323）', () => {
  it('包租業者：三處的狀況與件數相同，待轉租至少 1', async () => {
    const { list, overviewCounts, details } = await threeViews(OPERATOR);
    const re10 = list.find((r) => r.title.includes('66 號 4 樓'))!;
    expect(re10.flowCounts).toEqual({ renting: 1, letting: 3, awaiting_sublease: 1, idle: 0 });
    for (const row of list) {
      expect({ id: row.id, counts: overviewCounts.get(row.id) }).toEqual({ id: row.id, counts: row.flowCounts });
      expect(details.get(row.id), row.title).toEqual(row.units.map((u) => [u.label, u.flow]));
    }
  });

  it('屋主：同一組資料，三處都沒有待轉租，單位是出租中', async () => {
    const { list, overviewCounts, details } = await threeViews(OWNER);
    expect(list.find((r) => r.title.includes('66 號 4 樓'))!.flowCounts).toEqual({ renting: 5, letting: 0, awaiting_sublease: 0, idle: 0 });
    for (const row of list) {
      expect(row.flowCounts.awaiting_sublease).toBe(0);
      expect({ id: row.id, counts: overviewCounts.get(row.id) }).toEqual({ id: row.id, counts: row.flowCounts });
      expect(details.get(row.id), row.title).toEqual(row.units.map((u) => [u.label, u.flow]));
    }
  });
});
