import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalFileStore } from '../file-store/local-file-store';
import { PROPERTIES } from '../demo-seed/mock-data/properties';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { withTx } from '../pg/database';
import { setupRouteDb, type RouteDb } from '../pg/route-test-kit';
import { taipeiDateOf } from '../review-period';
import { toDbContext, type RequestContext } from '../request-context';
import { loadAssetDetailIn, type AssetDetailLoad } from './load';

// 新版資產詳情改讀資料庫（#915）。資料庫是 PGlite（app_rw，RLS 生效），資料是示範資料第一批（#856）。
// 看得到的範圍依登入者和資料的關係決定：屋主是案件的當事人，業者是主辦。

type OrgRc = Extract<RequestContext, { kind: 'org' }>;

const TODAY = taipeiDateOf(new Date());
let kit: RouteDb;
let storeRoot: string;

beforeAll(async () => {
  kit = await setupRouteDb();
  await kit.reset();
  storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-detail-load-'));
  await kit.asSeed(() => runMockSeed({ now: new Date(), store: createLocalFileStore(storeRoot) }));
}, 300_000);
afterAll(async () => {
  await kit.close();
  fs.rmSync(storeRoot, { recursive: true, force: true });
});

/** 組織的第一位管理員身分。 */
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

const addressOf = (code: string) => {
  const p = PROPERTIES.find((x) => x.code === code)!;
  return `${p.city}${p.district}${p.address}`;
};

/** 組織自己的營運資料編號：同一個物件有好幾列時取最早建立的。 */
async function propertyIdOf(rc: OrgRc, address: string): Promise<string> {
  return withTx(toDbContext(rc), async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE address = $1 OR name = $1 ORDER BY created_at LIMIT 1', [address])).rows[0].id);
}

const load = (rc: OrgRc, id: string): Promise<AssetDetailLoad> => withTx(toDbContext(rc), (tx) => loadAssetDetailIn(tx, rc, id, TODAY));
async function detailOf(orgName: string, code: string) {
  const rc = await rcOf(orgName);
  const result = await load(rc, await propertyIdOf(rc, addressOf(code)));
  if (result.kind !== 'ok') throw new Error(`${orgName} 讀不到 ${code}：${result.kind}`);
  return result.detail;
}
const fact = (d: Awaited<ReturnType<typeof detailOf>>, label: string) => d.facts.filter((f) => f.label === label).map((f) => f.value);

describe('屋主讀自己的資產', () => {
  it('單獨所有：標題是地址，屬性欄有健康度、持有方式、所有權人、管理方、出租方式、動產', async () => {
    const d = await detailOf('林小姐', 'RE-01');
    expect(d.title).toBe(addressOf('RE-01'));
    expect(d.facts.map((f) => f.label)).toEqual(['健康度', '地址', '型態與坪數', '持有方式', '所有權人', '管理方', '出租方式', '動產']);
    expect(fact(d, '持有方式')).toEqual(['單獨所有']);
    expect(fact(d, '所有權人')).toHaveLength(1);
    expect(d.units.map((u) => u.label)).toEqual(['整戶']);
  });

  it('分別共有：每位所有權人寫應有部分；整戶與分租單位都列出來，整戶排第一', async () => {
    const d = await detailOf('陳家', 'RE-03');
    expect(fact(d, '持有方式')).toEqual(['分別共有']);
    expect(fact(d, '所有權人')[0]).toMatch(/1\/2/);
    // 物件的整戶單位（後綴 0000）加四個分租單位，整戶排第一
    expect(d.units).toHaveLength(5);
    expect(d.units.map((u) => u.label)).toEqual(['整戶', '0001 套房', '0002 套房', '0003 雅房', '0004 雅房']);
  });

  it('公同共有：持有方式與依據寫得出來，資料沒記依據時寫未載明', async () => {
    const d = await detailOf('陳家', 'RE-04');
    expect(fact(d, '持有方式')).toEqual(['公同共有']);
    expect(fact(d, '依據')).toEqual(['未載明']);
  });

  it('信託：持有方式、受託人、關係人與依據讀謄本送件的信託欄位', async () => {
    const d = await detailOf('張先生', 'RE-09');
    expect(fact(d, '持有方式')[0]).toMatch(/^信託（受託人 .+；關係人 .+）$/);
    expect(fact(d, '受託人')).toHaveLength(1);
    expect(fact(d, '關係人')[0]).toContain('委託人兼受益人');
    expect(fact(d, '依據')[0]).toContain('信託登記');
  });

  it('物件管理資料（#1123）：屋主自己登錄的物件能封存與新增分租單位，並帶出所有權部', async () => {
    const d = await detailOf('陳家', 'RE-03');
    expect(d.management).toMatchObject({ archived: false, canManage: true, canArchive: true });
    expect(d.management?.ownershipRoster?.ownership_type).toBe('common');
    expect(d.management?.ownershipRoster?.rows.filter((r) => r.is_mine)).toHaveLength(1);
  });

  it('動產：讀組織登記的動產與它的持有關係，沒有持有關係的是歸屬待確認', async () => {
    const lin = await detailOf('林小姐', 'RE-01');
    expect(lin.movables.length).toBeGreaterThan(0);
    for (const m of lin.movables) expect(m.holding).toMatch(/^(單獨所有|分別共有|公同共有|信託|歸屬待確認)/);
    expect(fact(lin, '動產')[0]).toMatch(/^\d+ 項放在這件資產裡/);
  });

  it('屋主看得到自己主辦與業者主辦的案件（屋主是當事人），每一筆有種類、狀態、期間欄與主辦', async () => {
    // RE-17：屋主委託全方位租賃招租（委託租賃 R-04，第二批已送簽，輪到屋主簽）
    const d = await detailOf('林小姐', 'RE-17');
    const entries = d.timeline.flatMap((g) => g.entries);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ caseName: '委託租賃案件', host: '全方位租賃股份有限公司', stateLabel: '簽署中', units: ['整戶'] });
    expect(d.timeline.map((g) => g.label)).toEqual(['即將開始']);
    // 送簽之後的委託租賃算管理方，出租方式是純代租（case-model 的 deriveManagers 不算草稿與已結束）
    expect(fact(d, '管理方')).toEqual(['全方位租賃股份有限公司（委託租賃案件）']);
    expect(fact(d, '出租方式')).toEqual(['純代租']);
    // RE-02：屋主自己主辦的租賃案件，已放棄的排在已結束
    const own = await detailOf('林小姐', 'RE-02');
    expect(own.timeline.map((g) => g.label)).toEqual(['即將開始', '已結束']);
    expect(own.timeline.flatMap((g) => g.entries).every((e) => e.host === '林小姐')).toBe(true);
  });

  it('同一件資產上兩家業者各辦一件，屋主兩件都看得到（另有屋主自己的租約 L-06e）', async () => {
    const d = await detailOf('王先生', 'RE-08');
    expect(d.timeline.flatMap((g) => g.entries).map((e) => e.host).sort()).toEqual(['大城不動產經紀股份有限公司', '安家租賃管理股份有限公司', '王先生']);
  });

  it('新增案件的選項來自資料庫判定的案件種類', async () => {
    const d = await detailOf('林小姐', 'RE-01');
    expect(d.actions.map((a) => a.kind)).toContain('lease');
    expect(d.actions.every((a) => a.label.startsWith('新增'))).toBe(true);
  });
});

describe('業者讀受託的資產', () => {
  it('看不到別家業者主辦的案件，只看到自己主辦的', async () => {
    const a = await detailOf('安家租賃管理股份有限公司', 'RE-08');
    expect(a.timeline.flatMap((g) => g.entries).map((e) => e.host)).toEqual(['安家租賃管理股份有限公司']);
    const c = await detailOf('大城不動產經紀股份有限公司', 'RE-08');
    expect(c.timeline.flatMap((g) => g.entries).map((e) => e.host)).toEqual(['大城不動產經紀股份有限公司']);
  });

  it('讀不到所有權資料：屬性欄寫明不顯示，沒有持有方式與信託欄位', async () => {
    const d = await detailOf('安家租賃管理股份有限公司', 'RE-08');
    expect(fact(d, '持有方式')).toEqual([]);
    expect(fact(d, '所有權人')).toEqual(['不顯示（受託管理的物件，或所有權還沒核對）']);
    expect(d.title).toBe(addressOf('RE-08'));
  });

  it('業者自己放在受託單位裡的動產讀得到', async () => {
    const d = await detailOf('全方位租賃股份有限公司', 'RE-03');
    expect(d.movables.length).toBeGreaterThan(0);
  });
});

describe('刊登區（#965）', () => {
  it('屋主自己的空屋：有刊登權，能建立與發布，沒有原因；刊登掛在網址上的物件編號，地圖從物件的行政區開始', async () => {
    const rc = await rcOf('林小姐');
    const id = await propertyIdOf(rc, addressOf('RE-02'));
    const result = await load(rc, id);
    if (result.kind !== 'ok') throw new Error(result.kind);
    const { listing } = result.detail;
    expect(listing).toMatchObject({ propertyId: id, listing: { property_id: id, city: '臺北市', district: '信義區' }, canEdit: true, canPublish: true, blockedReason: null, brokers: null });
    expect(listing!.place.area).toBe('臺北市信義區');
  });

  it('屋主自己的物件但單位已出租：能先建立草稿，不能發布，寫原因', async () => {
    const d = await detailOf('林小姐', 'RE-01');
    expect(d.listing).toMatchObject({ canEdit: true, canPublish: false, blockedReason: '這個租賃單位有簽署中或生效中的租約，不能刊登' });
  });

  it('業者的受託物件，包租或委託租賃案件還沒生效：沒有刊登權，寫原因，不給建立與發布', async () => {
    const d = await detailOf('安家租賃管理股份有限公司', 'RE-08');
    expect(d.listing).toMatchObject({ canEdit: false, canPublish: false, blockedReason: '這個物件是經申請持有的。包租案件或委託租賃案件生效後，才能刊登' });
  });
});

describe('業者的刊登（#1024）', () => {
  it('詳情帶出 hostedListings：沒有業者刊登時是空陣列，業者讀自己受託的物件也是空陣列（自己的刊登在刊登區）', async () => {
    expect((await detailOf('林小姐', 'RE-02')).hostedListings).toEqual([]);
    expect((await detailOf('安家租賃管理股份有限公司', 'RE-08')).hostedListings).toEqual([]);
  });
});

describe('看不到的資產', () => {
  it('別的組織的物件、不存在的編號、格式錯誤的編號，對外同一個結果：找不到', async () => {
    const chen = await rcOf('陳家');
    const lin = await rcOf('林小姐');
    const linsId = await propertyIdOf(lin, addressOf('RE-01'));
    expect(await load(chen, linsId)).toEqual({ kind: 'not_found' });
    expect(await load(chen, '01ARZ3NDEKTSV4RRFFQ69G5FAV')).toEqual({ kind: 'not_found' });
    expect(await load(chen, 'RE-01')).toEqual({ kind: 'not_found' });
  });
});
