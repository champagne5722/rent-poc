import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { demoAssetRows } from '../demo-seed/mock-data/asset-list-rows';
import type { SpecDate } from '../demo-seed/mock-data/dates';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { loadAssetDetailIn } from '../asset-detail/load';
import { withTx } from '../pg/database';
import { listRegistrations } from '../properties';
import { toDbContext, type RequestContext } from '../request-context';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { deriveAssetOverview } from './derive';
import { loadAssetOverviewSource } from './load';

// 資產總覽讀真實資料（#916）。資料庫是 PGlite（app_rw，RLS 生效），資料由示範資料寫入（runMockSeed，含第二批的生效中租約）。
// 看得到的範圍由登入者的組織脈絡決定：這裡逐一用不同組織的脈絡讀，確認互相看不到對方的資產。

const NOW = new Date();
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(NOW) as SpecDate;

let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'overview-load-'));
  await kit.asSeed(() => runMockSeed({ now: NOW, store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

async function overviewOf(orgName: string) {
  const orgId = await withTx({ kind: 'control' }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM control.orgs WHERE name = $1', [orgName])).rows[0].id);
  return overviewOfOrgId(orgId);
}

async function overviewOfOrgId(orgId: string) {
  const source = await withTx({ kind: 'org', orgId }, (tx) => loadAssetOverviewSource(tx, NOW));
  return { source, overview: deriveAssetOverview(source.rows, (row) => source.hrefs.get(row.id) ?? null) };
}

describe('loadAssetOverviewSource：資料庫已有的資料', () => {
  it('林小姐：件數與示範資料規格一致（不動產 3、動產 7，不計入：不再使用 2、服務 2）', async () => {
    const { overview } = await overviewOf('林小姐');
    expect(overview.sections.map((s) => [s.category, s.count])).toEqual([['property', 3], ['movable', 7]]);
    expect(overview.total).toBe(10);
    expect(overview.notCounted).toEqual({ retired: 2, service: 2, notEstablished: 0 });
    // 與示範資料推導的件數相同：第一批寫進資料庫的資產，數量沒有走樣
    const demo = deriveAssetOverview(demoAssetRows('lin@example.com', TODAY), () => null);
    expect(overview.sections.map((s) => s.count)).toEqual(demo.sections.map((s) => s.count));
    expect(overview.notCounted).toEqual(demo.notCounted);
  });

  it('不動產的標題是地址，每一列有原因，可開到資產詳情', async () => {
    const { overview } = await overviewOf('林小姐');
    const property = overview.sections[0];
    const demoTitles = demoAssetRows('lin@example.com', TODAY).filter((r) => r.view === 'property').map((r) => r.title).sort();
    expect(property.rows.map((r) => r.title).sort()).toEqual(demoTitles);
    for (const row of property.rows) {
      expect(row.reasons.length).toBeGreaterThan(0);
      expect(row.href).toMatch(/^\/properties\/[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(row.title).not.toMatch(/RE-\d/);
    }
  });

  it('目前的流動來自資料庫的案件：草稿的租賃案件算招租中，生效中的租賃案件算出租中', async () => {
    const { overview, source } = await overviewOf('林小姐');
    const rows = overview.sections[0].rows;
    // 資料庫有生效中的租約（和平東路）、草稿與已中止的案件（松仁路）、沒有案件的物件（羅斯福路）
    const byAddress = (keyword: string) => rows.find((r) => r.title.includes(keyword))!;
    const active = byAddress('和平東路');
    expect(active.currentFlow).toBe('租賃案件（生效中）');
    expect(active.flowSummary).toBe('出租中 1');
    const draft = byAddress('松仁路');
    // 已中止的案件不算進行中；只剩草稿，算招租中，不算出租中
    expect(draft.currentFlow).toBe('租賃案件（草稿）');
    expect(draft.flowSummary).toBe('招租中 1');
    const none = byAddress('羅斯福路');
    expect(none.currentFlow).toBe('沒有進行中的案件');
    expect(none.flowSummary).not.toContain('出租中');
    expect(none.flowSummary).not.toContain('招租中');
    const drafts = source.rows.filter((r) => r.view === 'property' && r.flowCounts.letting > 0);
    expect(drafts.length).toBeGreaterThan(0);
  });

  it('動產：服務類與不再使用的都列出但不計入，位置寫物件地址', async () => {
    const { overview } = await overviewOf('林小姐');
    const movable = overview.sections[1];
    expect(movable.rows.filter((r) => !r.counted)).toHaveLength(4);
    expect(movable.rows.filter((r) => r.notCountedReason === 'retired')).toHaveLength(2);
    expect(movable.rows).toHaveLength(11);
    expect(movable.count).toBe(7);
    expect(movable.rows.some((r) => r.location && r.location !== '沒有位置' && r.href !== null)).toBe(true);
    expect(movable.rows.every((r) => !/RE-\d|MV-\d/.test(r.title))).toBe(true);
  });

  it('黃小姐：登錄申請列在不動產段，不計入小計', async () => {
    const { overview } = await overviewOf('黃小姐');
    expect(overview.notCounted.notEstablished).toBe(1);
    const row = overview.sections[0].rows.find((r) => !r.counted)!;
    expect(row.health).toBe('not_established');
    expect(row.reasons[0]).toContain('登錄申請');
    expect(overview.sections[0].count).toBe(overview.sections[0].rows.length - 1);
  });

  it('看得到的範圍依組織脈絡：陳家看不到林小姐的資產', async () => {
    const lin = await overviewOf('林小姐');
    const chen = await overviewOf('陳家');
    const titles = (o: typeof lin) => new Set(o.overview.sections.flatMap((s) => s.rows.map((r) => r.title)));
    for (const t of titles(chen)) expect(titles(lin).has(t)).toBe(false);
    expect(chen.overview.total).toBeGreaterThan(0);
  });

  it('沒有任何資產的組織是空的', async () => {
    const { overview, source } = await overviewOfOrgId(kit.orgA);
    expect(source.rows).toEqual([]);
    expect(overview).toEqual({ total: 0, sections: [expect.objectContaining({ count: 0, rows: [] }), expect.objectContaining({ count: 0, rows: [] })], notCounted: { retired: 0, service: 0, notEstablished: 0 } });
  });

  it('列沒有估值、報酬率與投資建議的欄位', async () => {
    const { source } = await overviewOf('林小姐');
    const keys = new Set(source.rows.flatMap((r) => Object.keys(r)));
    for (const bad of ['value', 'valuation', 'roi', 'yield', 'price']) expect(keys.has(bad)).toBe(false);
  });
});

// 資產總覽每個連結的目的地，這個帳號都打得開（#986 第二段：原本在示範資料的 asset-overview.test.ts，示範資料刪除後改用種子資料庫）。
// 連結都開到 /properties/<編號>：已成立的物件與放在物件裡的動產開到資產詳情（loadAssetDetailIn 讀得到）；
// 登錄申請沒有資產詳情，資產詳情頁（properties/[id]/(detail)/page.tsx）會導到申請詳情，所以它必須是這個組織自己的登錄申請。
describe('每個連結的目的地，這個帳號都打得開', () => {
  type OrgRc = Extract<RequestContext, { kind: 'org' }>;
  const ACCOUNTS = [
    '林小姐',
    '陳家',
    '好居投資股份有限公司',
    '張先生',
    '黃小姐',
    '王先生',
    '全方位租賃股份有限公司',
    '大城不動產經紀股份有限公司',
    '安家租賃管理股份有限公司',
  ];

  async function rcOf(orgName: string): Promise<OrgRc> {
    return kit.asOwner(async (db) => {
      const { rows } = await db.query<{ org_id: string; user_id: string; party_id: string; role: OrgRc['role'] }>(
        `SELECT m.org_id, u.id AS user_id, u.party_id, m.role FROM control.org_memberships m JOIN control.users u ON u.id = m.user_id JOIN control.orgs o ON o.id = m.org_id
          WHERE o.name = $1 ORDER BY (m.role = 'admin') DESC, m.created_at LIMIT 1`,
        [orgName],
      );
      return { kind: 'org', orgId: rows[0].org_id, hasPracticeEntity: false, userId: rows[0].user_id, partyId: rows[0].party_id, role: rows[0].role, requestId: 'test' };
    });
  }

  for (const orgName of ACCOUNTS) {
    it(`${orgName}：總覽的每個連結開得到資產詳情，或是自己的登錄申請`, async () => {
      const rc = await rcOf(orgName);
      const { source, overview } = await overviewOfOrgId(rc.orgId);
      const linked = overview.sections.flatMap((s) => s.rows).filter((r) => r.href !== null);
      expect(linked.length, orgName).toBeGreaterThan(0);
      const registrationIds = await withTx(toDbContext(rc), async (tx) => new Set((await listRegistrations(tx)).map((r) => r.id)));
      for (const r of linked) {
        const id = decodeURIComponent(r.href!.split('?')[0]!.split('/')[2]!);
        const result = await withTx(toDbContext(rc), (tx) => loadAssetDetailIn(tx, rc, id, TODAY));
        if (result.kind === 'ok') continue;
        expect(result.kind, `${orgName} ${r.title}`).toBe('not_found');
        expect(registrationIds.has(id), `${orgName} ${r.title} 不是這個組織的登錄申請`).toBe(true);
      }
      expect(source.hrefs.size).toBeGreaterThan(0);
    });
  }
});
