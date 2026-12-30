import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { holdingFacts } from './derive';
import { createLocalFileStore } from '../file-store/local-file-store';
import { PROPERTIES } from '../demo-seed/mock-data/properties';
import { runMockSeed } from '../demo-seed/mock-data/seed/run';
import { readLiveAssetInput } from '../asset-list/live-load';
import { buildLiveAssetRows } from '../asset-list/live-rows';
import type { PropertyAssetRow } from '../asset-list/row';
import { withTx } from '../pg/test-tx';
import { readRepoFile } from '../ui-structure/source-scan';
import { ensureMember, setupRouteDb, type RouteDb } from '../pg/route-test-kit';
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

/** 以唯讀成員的身分做：交易開頭會核對角色（議題 #1789），所以先把這位在資料庫裡的角色真的改成唯讀，做完改回管理員。 */
async function asViewerOf<T>(admin: OrgRc, run: (viewer: OrgRc) => Promise<T>): Promise<T> {
  const viewer: OrgRc = { ...admin, role: 'viewer' };
  await ensureMember(viewer);
  try {
    return await run(viewer);
  } finally {
    await ensureMember(admin);
  }
}

const load = (rc: OrgRc, id: string): Promise<AssetDetailLoad> => withTx(toDbContext(rc), (tx) => loadAssetDetailIn(tx, rc, id, TODAY));
async function detailOf(orgName: string, code: string) {
  const rc = await rcOf(orgName);
  const result = await load(rc, await propertyIdOf(rc, addressOf(code)));
  if (result.kind !== 'ok') throw new Error(`${orgName} 讀不到 ${code}：${result.kind}`);
  return result.detail;
}
const fact = (d: Awaited<ReturnType<typeof detailOf>>, label: string) => d.facts.filter((f) => f.label === label).map((f) => f.value);

describe('業者的流動狀況與資產列表一致（#1114）', () => {
  for (const orgName of ['大城不動產經紀股份有限公司', '全方位租賃股份有限公司', '安家租賃管理股份有限公司']) {
    it(`${orgName}：每個物件的各租賃單位，詳情與列表的流動狀況相同，列上的案件只列自己主辦的`, async () => {
      const rc = await rcOf(orgName);
      const input = await withTx(toDbContext(rc), (tx) => readLiveAssetInput(tx, rc.orgId, new Date(), { cases: true, movables: true }));
      const rows = buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const result = await load(rc, row.id);
        if (result.kind !== 'ok') throw new Error(`${orgName} 讀不到 ${row.title}：${result.kind}`);
        expect(result.detail.units.map((u) => [u.label, u.flow]), row.title).toEqual(row.units.map((u) => [u.label, u.flow]));
        // 受託的物件：列上只列自己主辦的案件，別人的案件不出現
        if (!input.properties.find((p) => p.id === row.id)?.owned) for (const u of row.units) for (const c of u.cases) expect(c.host, `${row.title} 列上不得出現別人的案件`).toBe(orgName);
      }
    });
  }
});

describe('屋主讀自己的資產', () => {
  it('單獨所有：標題是地址，屬性欄有健康度、持有方式、所有權人、管理方、出租方式、動產', async () => {
    const d = await detailOf('林小姐', 'RE-01');
    expect(d.title).toBe(addressOf('RE-01'));
    expect(d.facts.map((f) => f.label)).toEqual(['健康度', '地址', '型態與坪數', '持有方式', '所有權人', '管理方', '出租方式', '動產']);
    expect(fact(d, '持有方式')).toEqual(['單獨所有']);
    expect(fact(d, '所有權人')).toHaveLength(1);
    expect(d.units.map((u) => u.label)).toEqual(['整戶']);
  });

  it('分別共有：每位所有權人寫應有部分；被分租單位取代的整戶不列成租賃單位，詳情與列表的租賃單位相同', async () => {
    const d = await detailOf('陳家', 'RE-03');
    expect(fact(d, '持有方式')).toEqual(['分別共有']);
    expect(fact(d, '所有權人')[0]).toMatch(/1\/2/);
    // 物件的整戶單位（後綴 0000）已被四個分租單位取代：租賃單位是可單獨出租的單位（GLOSSARY），只列四個分租單位
    expect(d.units.map((u) => u.label)).toEqual(['0001 套房', '0002 套房', '0003 雅房', '0004 雅房']);
    // 兩頁的單位數相同：資產列表的同一件物件
    const rc = await rcOf('陳家');
    const input = await withTx(toDbContext(rc), (tx) => readLiveAssetInput(tx, rc.orgId, new Date(), { cases: true, movables: true }));
    const row = buildLiveAssetRows(input).find((r): r is PropertyAssetRow => r.view === 'property' && r.established && r.id === d.id);
    expect(row!.units).toHaveLength(d.units.length);
    expect(row!.units.map((u) => u.label)).toEqual(d.units.map((u) => u.label));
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

  // 唯讀成員看不到信託的關係人（#416、#1272）：由伺服端拿掉，受託人只顯示核對後的遮罩姓名，仍看得到持有方式是信託
  it('信託：唯讀成員的資產詳情沒有關係人，也沒有「關係人」後面空白的字樣；管理員照舊', async () => {
    const admin = await rcOf('張先生');
    const id = await propertyIdOf(admin, addressOf('RE-09'));
    const asAdmin = await load(admin, id);
    const asViewer = await asViewerOf(admin, (viewer) => load(viewer, id));
    if (asAdmin.kind !== 'ok' || asViewer.kind !== 'ok') throw new Error('RE-09 讀不到');
    expect(fact(asAdmin.detail, '關係人')[0]).toContain('委託人兼受益人');
    expect(fact(asViewer.detail, '持有方式')[0]).toMatch(/^信託（受託人 [^；）]+）$/);
    expect(fact(asViewer.detail, '受託人')).toHaveLength(1);
    expect(fact(asViewer.detail, '關係人')).toEqual([]);
    expect(fact(asViewer.detail, '依據')[0]).toContain('信託登記');
    const text = JSON.stringify(asViewer.detail);
    expect(text).not.toContain('關係人');
    expect(text).not.toContain('委託人兼受益人');
    // 主張的所有權人原名（#1384）：唯讀成員的資產詳情不帶，來源是送件的 claimed_owner_name。
    // 排除條件從資料庫讀，不從輸出讀（從輸出讀的話，規則被拿掉時原文出現在輸出裡就被排除，測試變弱）：
    // 主張姓名和所屬節點的 holder_masked 相同的那幾筆不列入。法人不遮罩，示範資料的信託受託人就是這樣，那個姓名核對後本來就會顯示。
    const claimed = await withTx(toDbContext(admin), async (tx) =>
      (
        await tx.query<{ name: string }>(
          'SELECT s.claimed_owner_name AS name FROM org.ownership_submissions s JOIN org.ownership_nodes n ON n.id = s.node_id WHERE s.claimed_owner_name IS DISTINCT FROM n.holder_masked',
        )
      ).rows.map((r) => r.name),
    );
    expect(claimed.length).toBeGreaterThan(0);
    for (const name of claimed) expect(text).not.toContain(name);
    // 其餘內容與管理員相同
    expect(fact(asViewer.detail, '依據')).toEqual(fact(asAdmin.detail, '依據'));
  });

  it('物件管理資料（#1123）：屋主自己登錄的物件能封存與新增分租單位，並帶出所有權部', async () => {
    const d = await detailOf('陳家', 'RE-03');
    expect(d.management).toMatchObject({ archived: false, canManage: true, canArchive: true });
    expect(d.management?.ownershipRoster?.ownership_type).toBe('common');
    expect(d.management?.ownershipRoster?.rows.filter((r) => r.is_mine)).toHaveLength(1);
  });

  it('已封存的資產不列任何可新增的案件（#1216）', async () => {
    const rc = await rcOf('林小姐');
    const id = await propertyIdOf(rc, addressOf('RE-01'));
    expect((await load(rc, id).then((r) => (r.kind === 'ok' ? r.detail.actions.length : 0)))).toBeGreaterThan(0);
    const setArchived = (on: boolean) => withTx(toDbContext(rc), (tx) => tx.query(`UPDATE org.properties SET archived_at = ${on ? 'now()' : 'NULL'} WHERE id = $1`, [id]));
    await setArchived(true);
    try {
      const after = await load(rc, id);
      if (after.kind === 'ok') expect(after.detail.actions).toEqual([]);
      else expect(after.kind).toBe('not_found');
    } finally {
      // 其他測試共用同一份種子資料，還原
      await setArchived(false);
    }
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

// 以下從示範資料的 asset-detail.test.ts 搬來（#986 第二段）：示範資料的資產詳情刪除後，仍有意義的檢查改讀種子資料庫。
// 搬走的對照：資產列表的每個物件都打得開、案件時間軸的內容與範圍、持有與可新增案件和列表相同、文字沒有內部代號、出租方式不在這一層判斷。
describe('資產詳情與資產列表、案件的對照（讀種子資料庫）', () => {
  const ORGS = [
    '林小姐',
    '陳家',
    '好居投資股份有限公司',
    '張先生',
    '黃小姐',
    '王先生',
    '安家租賃管理股份有限公司',
    '大城不動產經紀股份有限公司',
    '全方位租賃股份有限公司',
  ];

  /** 這個組織的資產列表（資料庫版）與列表的來源，以及列表上每個已成立物件的詳情。 */
  async function surveyOf(orgName: string) {
    const rc = await rcOf(orgName);
    const input = await withTx(toDbContext(rc), (tx) => readLiveAssetInput(tx, rc.orgId, new Date(), { cases: true, movables: true }));
    const properties = buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established);
    const details = new Map<string, Awaited<ReturnType<typeof detailOf>>>();
    for (const row of properties) {
      const result = await load(rc, row.id);
      if (result.kind !== 'ok') throw new Error(`${orgName} 列表上的物件 ${row.id} 打不開：${result.kind}`);
      details.set(row.id, result.detail);
    }
    return { rc, input, properties, details };
  }

  it('資產列表上每個已成立的物件，這個帳號都打得開', async () => {
    for (const orgName of ORGS) {
      const { properties, details } = await surveyOf(orgName);
      expect(properties.length, orgName).toBeGreaterThan(0);
      for (const row of properties) expect(details.get(row.id)!.id, `${orgName} ${row.id}`).toBe(row.id);
    }
  });

  it('案件時間軸：順序是進行中、即將開始、已結束；每一筆有案件種類、狀態、標的單位', async () => {
    const order = ['in_progress', 'upcoming', 'ended'];
    let entries = 0;
    for (const orgName of ORGS) {
      const { details } = await surveyOf(orgName);
      for (const [id, d] of details) {
        const groups = d.timeline.map((g) => g.group);
        expect(groups, `${orgName} ${id}`).toEqual(order.filter((g) => groups.includes(g as never)));
        for (const e of d.timeline.flatMap((g) => g.entries)) {
          entries += 1;
          expect(e.caseName, e.id).toMatch(/案件$/);
          expect(e.stateLabel, e.id).not.toBe('');
          expect(e.units.length, e.id).toBeGreaterThan(0);
        }
        expect(d.caseCount, `${orgName} ${id}`).toBe(d.timeline.reduce((n, g) => n + g.entries.length, 0));
      }
    }
    expect(entries).toBeGreaterThan(0);
  });

  it('時間軸是這個帳號讀得到的案件：屋主看得到自己資產上全部案件（含已結束），業者只看得到自己主辦的', async () => {
    let ended = 0;
    for (const orgName of ['林小姐', '陳家', '好居投資股份有限公司', '王先生', '黃小姐']) {
      const { input, details } = await surveyOf(orgName);
      const shown = new Set([...details.values()].flatMap((d) => d.timeline.flatMap((g) => g.entries.map((e) => e.id))));
      const visible = new Set(input.cases.filter((c) => c.unitIds.length > 0).map((c) => c.id));
      // 列表讀到的案件都出現在某件資產的時間軸上（詳情另外含已結束的案件，所以時間軸比列表的案件多）
      for (const id of visible) expect(shown.has(id), `${orgName} ${id} 沒有出現在任何資產的時間軸`).toBe(true);
      ended += [...details.values()].filter((d) => d.timeline.some((g) => g.group === 'ended')).length;
    }
    expect(ended).toBeGreaterThan(0);
    // 業者看不到別家業者的案件
    for (const orgName of ['安家租賃管理股份有限公司', '大城不動產經紀股份有限公司']) {
      const { details } = await surveyOf(orgName);
      for (const d of details.values()) for (const e of d.timeline.flatMap((g) => g.entries)) expect(e.host, `${orgName} ${e.id}`).toBe(orgName);
    }
  });

  it('一件案件有好幾個租賃單位時，時間軸只寫這件資產底下的那幾個', async () => {
    let checked = 0;
    for (const orgName of ORGS) {
      const { input, properties, details } = await surveyOf(orgName);
      const caseById = new Map(input.cases.map((c) => [c.id, c]));
      for (const row of properties) {
        const listed = new Set(input.properties.find((p) => p.id === row.id)!.units.map((u) => u.rentalUnitId));
        for (const e of details.get(row.id)!.timeline.flatMap((g) => g.entries)) {
          const c = caseById.get(e.id);
          if (!c || !c.unitIds.every((u) => listed.has(u))) continue;
          checked += 1;
          expect(e.units.length, `${orgName} ${e.id}`).toBe(c.unitIds.length);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  // 同一個帳號、同一件資產，詳情與列表的「發起流動」列出完全相同的案件種類（#1216）。
  it('可新增的案件與列表「發起流動」完全相同（種類與順序），新增的名稱照案件種類，資產資訊不另外輸入', async () => {
    let checked = 0;
    for (const orgName of ORGS) {
      const { properties, details } = await surveyOf(orgName);
      for (const row of properties) {
        const d = details.get(row.id)!;
        expect(d.actions.map((a) => a.kind), `${orgName} ${row.id}`).toEqual(row.actions.map((a) => a.kind));
        for (const a of d.actions) expect(a.label).toMatch(/^新增.+案件$/);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  // 委託管理與委託租賃的來源：已接受的申請涵蓋的租賃單位，只算對應業別的業者（#1249）
  it('來源申請涵蓋的租賃單位依業別讀出：代管業者讀委託管理，經紀業者讀委託租賃，別的種類是空的', async () => {
    const sourcesOf = async (orgName: string) => {
      const rc = await rcOf(orgName);
      return (await withTx(toDbContext(rc), (tx) => readLiveAssetInput(tx, rc.orgId, new Date(), { cases: true, movables: true }))).sourceRequestUnitIds!;
    };
    const mgr = await sourcesOf('安家租賃管理股份有限公司');
    expect(mgr.management!.size).toBeGreaterThan(0);
    expect(mgr.lettingMandate!.size).toBe(0);
    const brk = await sourcesOf('大城不動產經紀股份有限公司');
    expect(brk.lettingMandate!.size).toBeGreaterThan(0);
    expect(brk.management!.size).toBe(0);
    // 屋主沒有業別，不讀申請
    expect(await sourcesOf('林小姐')).toEqual({});
  });

  // 唯讀成員沒有建立案件的權限：兩頁都不列「發起流動」，詳情另外帶出「不能建立」讓對話框寫出權限不足（#1249）
  it('唯讀成員：兩頁都不列可新增的案件；管理員照列', async () => {
    let listed = 0;
    for (const orgName of ['林小姐', '陳家', '安家租賃管理股份有限公司']) {
      const admin = await rcOf(orgName);
      const seenAsViewer = await asViewerOf(admin, async (viewer) => {
        const input = await withTx(toDbContext(viewer), (tx) => readLiveAssetInput(tx, viewer.orgId, new Date(), { cases: true, movables: true, canCreate: false }));
        const rows = buildLiveAssetRows(input).filter((r): r is PropertyAssetRow => r.view === 'property' && r.established);
        const details: AssetDetailLoad[] = [];
        for (const row of rows) details.push(await load(viewer, row.id));
        return rows.map((row, i) => ({ row, detail: details[i] }));
      });
      for (const { row, detail: asViewer } of seenAsViewer) {
        expect(row.actions, `${orgName} ${row.id} 列表`).toEqual([]);
        const asAdmin = await load(admin, row.id);
        if (asViewer.kind !== 'ok' || asAdmin.kind !== 'ok') continue;
        expect(asViewer.detail.actions, `${orgName} ${row.id} 詳情`).toEqual([]);
        expect(asViewer.detail.canCreateCase).toBe(false);
        expect(asAdmin.detail.canCreateCase).toBe(true);
        listed += asAdmin.detail.actions.length;
      }
    }
    expect(listed, '管理員在同樣的資產上有可新增的案件，才證明不列是權限造成的').toBeGreaterThan(0);
  });

  // 整戶（代表單位）已封存、分租單位還在出租：建立案件送的是代表單位的編號，伺服端會以「物件已封存」拒絕，所以兩頁都不列（#1216）
  it('代表單位已封存的資產：兩頁都不列任何可新增的案件', async () => {
    let archivedRoots = 0;
    for (const orgName of ORGS) {
      const { properties, details, input } = await surveyOf(orgName);
      for (const row of properties) {
        if (!input.properties.find((p) => p.id === row.id)?.archived) continue;
        archivedRoots += 1;
        expect(row.actions, `${orgName} ${row.id} 列表`).toEqual([]);
        expect(details.get(row.id)!.actions, `${orgName} ${row.id} 詳情`).toEqual([]);
      }
    }
    expect(archivedRoots, '種子資料裡有代表單位已封存、分租單位還在的資產').toBeGreaterThan(0);
  });

  // 列表的所有權人寫潛在應有部分，詳情寫所有權部的人名，兩者的所有權人文字不同；持有方式（單獨所有、分別共有、公同共有）是同一個詞。
  // 信託的物件兩邊不同（列表寫單獨所有，詳情寫信託），已寫進 #986 第二段的 PR 本文，這裡不檢查信託（詳情的信託寫法在「信託」那一則）。
  it('持有方式與列表同一個詞', async () => {
    for (const orgName of ['林小姐', '陳家']) {
      const { properties, details } = await surveyOf(orgName);
      for (const row of properties) {
        const d = details.get(row.id)!;
        for (const f of holdingFacts(row.holding).filter((x) => x.label === '持有方式')) expect(d.facts, `${orgName} ${row.id}`).toContainEqual(f);
      }
    }
  });

  it('動產分開：屋主與業者各看到自己組織放在同一件資產裡的動產', async () => {
    const owner = await detailOf('陳家', 'RE-03');
    const operator = await detailOf('全方位租賃股份有限公司', 'RE-03');
    expect(owner.movables.length).toBeGreaterThan(0);
    expect(operator.movables.length).toBeGreaterThan(0);
    const names = (d: typeof owner) => d.movables.map((m) => m.name);
    for (const n of names(operator)) expect(names(owner), n).not.toContain(n);
    for (const m of [...owner.movables, ...operator.movables]) expect(m.holding.length).toBeGreaterThan(0);
  });

  it('出租方式取自 case-model 的推導，不在資料庫版的組裝程式寫死', () => {
    expect(readRepoFile('src/lib/asset-detail/live.ts')).not.toMatch(/'letting_only'|'management_only'|'master_lease'\s*\)/);
  });

  it('出租方式：好居投資整批包租是包租包管，陳家的分租物件有出租方式', async () => {
    const { properties, details } = await surveyOf('好居投資股份有限公司');
    expect(properties.some((r) => details.get(r.id)!.facts.some((f) => f.label === '出租方式' && f.value.includes('包租包管')))).toBe(true);
    expect(fact(await detailOf('陳家', 'RE-03'), '出租方式')[0]).toBeTruthy();
  });

  it('業者打不開別人的、沒有案件的物件：找不到', async () => {
    const lin = await rcOf('林小姐');
    const id = await propertyIdOf(lin, addressOf('RE-01'));
    expect(await load(await rcOf('大城不動產經紀股份有限公司'), id)).toEqual({ kind: 'not_found' });
  });

  it('文字不出現示範資料的內部代號', async () => {
    for (const orgName of ORGS) {
      const { details } = await surveyOf(orgName);
      for (const [id, d] of details) {
        const { id: _id, ...rest } = d;
        void _id;
        const text = JSON.stringify(rest, (k, v) => (k === 'id' || k === 'propertyId' ? undefined : v));
        expect(text, `${orgName} ${id}`).not.toMatch(/\b(?:RE-\d{2}|RA-\d{2}|MV-\d{2}|[LMPSR]-\d{2}[a-z]?)\b/);
      }
    }
  });
});
