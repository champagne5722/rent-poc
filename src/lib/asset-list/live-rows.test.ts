import { describe, expect, it } from 'vitest';
import { buildLiveAssetRows, type LiveAssetInput, type LiveCase, type LiveMovable, type LiveProperty } from './live-rows';
import type { MovableAssetRow, PropertyAssetRow } from './row';

// 新版資產列表的真實資料列（#912）。輸入是從資料庫讀出的事實，輸出是和示範資料同一種列（#873）。
// 流動狀況由案件與公開刊登推導，列上沒有狀態欄；看得到哪些資產由資料庫的權限決定，這裡只驗推導。

const TODAY = '2026-12-18';
const OWNER = 'ORG-OWNER';
const OPERATOR = 'ORG-OPERATOR';

const unit = (id: string, label = '整戶') => ({ rentalUnitId: id, label });
const property = (over: Partial<LiveProperty> & Pick<LiveProperty, 'id'>): LiveProperty => ({
  address: `臺北市大安區測試路 ${over.id} 號`,
  stage: 'property',
  failed: false,
  type: '整層住家',
  size: 20,
  owned: true,
  units: [unit(`${over.id}-U1`)],
  holders: [{ name: '王**', mode: 'sole', shareNum: null, shareDen: null, presumed: false }],
  ...over,
});
const lcase = (over: Partial<LiveCase> & Pick<LiveCase, 'id' | 'kind' | 'state' | 'unitIds'>): LiveCase => ({
  hostOrgId: OWNER,
  hostOrgName: '王家',
  businessType: over.kind === 'lease' ? 'self_managed' : null,
  termStart: null,
  termEnd: null,
  ...over,
});
const movable = (over: Partial<LiveMovable> & Pick<LiveMovable, 'id'>): LiveMovable => ({
  categoryName: '家電',
  physical: true,
  kindName: '冷氣',
  name: null,
  quantity: 1,
  usage: 'in_use',
  retiredOn: null,
  retiredReason: null,
  rentalUnitId: null,
  locationNote: null,
  holders: [{ name: '王**', mode: 'sole', shareNum: null, shareDen: null, presumed: false }],
  unconfirmed: false,
  ...over,
});
const input = (over: Partial<LiveAssetInput> = {}): LiveAssetInput => ({
  viewer: { orgId: OWNER, capabilities: [] },
  today: TODAY,
  properties: [],
  movables: [],
  cases: [],
  publishedUnitIds: new Set(),
  ...over,
});
const props = (rows: ReturnType<typeof buildLiveAssetRows>) => rows.filter((r): r is PropertyAssetRow => r.view === 'property');
const movs = (rows: ReturnType<typeof buildLiveAssetRows>) => rows.filter((r): r is MovableAssetRow => r.view !== 'property');

describe('流動狀況：由案件與公開刊登推導，資料沒有狀態欄', () => {
  const p = property({ id: 'P1', units: [unit('A'), unit('B', '分租 301'), unit('C', '分租 302'), unit('D', '分租 303')] });
  const cases = [
    lcase({ id: 'K1', kind: 'lease', state: 'active', unitIds: ['A'], businessType: 'self_managed', termStart: '2026-01-01', termEnd: '2027-12-31' }),
    lcase({ id: 'K2', kind: 'letting_mandate', state: 'active', unitIds: ['B'], hostOrgId: OPERATOR, hostOrgName: '小日子' }),
    lcase({ id: 'K3', kind: 'lease', state: 'draft', unitIds: ['C'] }),
  ];

  it('租約生效是出租中；委託租賃生效、租約草稿是招租中；什麼都沒有是閒置', () => {
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases })));
    expect(row.units.map((u) => [u.label, u.flow])).toEqual([
      ['整戶', 'renting'],
      ['分租 301', 'letting'],
      ['分租 302', 'letting'],
      ['分租 303', 'idle'],
    ]);
    expect(row.flowCounts).toEqual({ renting: 1, letting: 2, awaiting_sublease: 0, idle: 1 });
  });

  it('單位有自己的公開刊登時，沒有案件的單位也是招租中', () => {
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases, publishedUnitIds: new Set(['D']) })));
    expect(row.units.find((u) => u.label === '分租 303')?.flow).toBe('letting');
  });

  it('別的組織的租賃或包租案件生效中或退租中（#1114）：業者讀不到那件案件，只靠狀態碼也是出租中；屋主的刊登是招租中', () => {
    const outsideFlow = new Map<string, 'rented' | 'listed'>([['A', 'rented'], ['B', 'listed']]);
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases: [], outsideFlow, viewer: { orgId: OPERATOR, capabilities: [] } })));
    expect(row.units.map((u) => [u.label, u.flow])).toEqual([
      ['整戶', 'renting'],
      ['分租 301', 'letting'],
      ['分租 302', 'idle'],
      ['分租 303', 'idle'],
    ]);
    // 列上的案件仍只列自己主辦的：狀態碼不帶案件，不出現別人的案件
    expect(row.units.every((u) => u.cases.length === 0)).toBe(true);
    expect(row.currentFlow).toBe('沒有進行中的案件');
  });

  it('已結束的案件不算：租約已結案的單位是閒置', () => {
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases: [lcase({ id: 'K9', kind: 'lease', state: 'closed', unitIds: ['A'] })] })));
    expect(row.units[0].flow).toBe('idle');
    expect(row.currentFlow).toBe('沒有進行中的案件');
  });

  it('包租案件生效的單位是出租中，轉租生效也是', () => {
    const rows = props(
      buildLiveAssetRows(
        input({
          properties: [property({ id: 'P2', units: [unit('X'), unit('Y')] })],
          cases: [
            lcase({ id: 'M1', kind: 'master_lease', state: 'active', unitIds: ['X'], hostOrgId: OPERATOR, hostOrgName: '全方位' }),
            lcase({ id: 'S1', kind: 'sublease', state: 'active', unitIds: ['Y'], hostOrgId: OPERATOR, hostOrgName: '全方位' }),
          ],
        }),
      ),
    );
    expect(rows[0].units.map((u) => u.flow)).toEqual(['renting', 'renting']);
  });

  it('出租方式、案件與「目前的流動」照案件推導', () => {
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases })));
    expect(row.units[0].rentalMode).toBe('自己出租');
    expect(row.units[1].rentalMode).toBe('純代租');
    expect(row.units[0].cases[0]).toMatchObject({ kind: 'lease', stateLabel: '生效中', host: '王家', term: '2026-01-01 至 2027-12-31' });
    expect(row.currentFlow).toBe('租賃案件 2 件（草稿、生效中）・委託租賃案件（生效中）');
  });

  it('列上沒有任何流動狀況的欄位，只有推導出來的計數', () => {
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases })));
    expect(Object.keys(row)).not.toContain('flow');
    expect(Object.keys(row)).not.toContain('flowStatus');
  });
});

describe('看得到的範圍：業者只列自己主辦的案件，物件持有人資料屬屋主', () => {
  const p = property({ id: 'P3', owned: false, holders: null, units: [unit('U')] });
  const cases = [
    lcase({ id: 'L1', kind: 'letting_mandate', state: 'active', unitIds: ['U'], hostOrgId: OPERATOR, hostOrgName: '小日子' }),
    lcase({ id: 'L2', kind: 'management', state: 'active', unitIds: ['U'], hostOrgId: 'ORG-OTHER', hostOrgName: '別家' }),
  ];

  it('受託的物件：只列自己主辦的案件，持有寫明資料在屋主那裡', () => {
    const [row] = props(buildLiveAssetRows(input({ viewer: { orgId: OPERATOR, capabilities: ['rental_management'] }, properties: [p], cases })));
    expect(row.units[0].cases.map((c) => c.host)).toEqual(['小日子']);
    expect(row.holding.form).toBe('none');
    expect(row.holding.text).toContain('屋主');
  });

  it('自己的物件：列出讀得到的全部案件', () => {
    const own = property({ id: 'P4', units: [unit('V')] });
    const [row] = props(buildLiveAssetRows(input({ properties: [own], cases: cases.map((c) => ({ ...c, unitIds: ['V'] })) })));
    expect(row.units[0].cases).toHaveLength(2);
  });
});

describe('發起流動：業者不能發起專屬期間已有進行中案件的類型', () => {
  it('屋主的物件列出可新增的案件；單位已有委託管理時不再列委託管理', () => {
    const p = property({ id: 'P5', units: [unit('W')] });
    const [free] = props(buildLiveAssetRows(input({ properties: [p] })));
    expect(free.actions.map((a) => a.kind)).toEqual(['lease', 'management', 'letting_mandate']);
    const [busy] = props(buildLiveAssetRows(input({ properties: [p], cases: [lcase({ id: 'G', kind: 'management', state: 'active', unitIds: ['W'], hostOrgId: OPERATOR, hostOrgName: '甲' })] })));
    expect(busy.actions.map((a) => a.kind)).not.toContain('management');
  });

  it('受託的物件，業者只能發起自己業別的案件', () => {
    const p = property({ id: 'P6', owned: false, holders: null });
    const [row] = props(buildLiveAssetRows(input({ viewer: { orgId: OPERATOR, capabilities: ['rental_management'] }, properties: [p] })));
    expect(row.actions.map((a) => a.kind)).toEqual(['lease']);
  });
});

describe('登錄申請與健康度', () => {
  it('審核中與被退回的登錄申請標尚未成立，不評健康度、沒有租賃單位', () => {
    const rows = props(buildLiveAssetRows(input({ properties: [property({ id: 'R1', stage: 'registration' }), property({ id: 'R2', stage: 'registration', failed: true })] })));
    for (const r of rows) {
      expect(r.established).toBe(false);
      expect(r.health).toBe('not_established');
      expect(r.units).toEqual([]);
    }
    expect(rows.find((r) => r.id === 'R1')?.healthReasons[0]).toContain('審核中');
    expect(rows.find((r) => r.id === 'R2')?.healthReasons[0]).toContain('退回');
  });

  it('沒有進行中的案件是沒有業務，有案件而沒有問題是正常', () => {
    const [none] = props(buildLiveAssetRows(input({ properties: [property({ id: 'H1' })] })));
    expect(none.health).toBe('no_business');
    const [ok] = props(
      buildLiveAssetRows(input({ properties: [property({ id: 'H2', units: [unit('H2U')] })], cases: [lcase({ id: 'Z', kind: 'lease', state: 'active', unitIds: ['H2U'], termEnd: '2027-12-31' })] })),
    );
    expect(ok.health).toBe('on_track');
  });

  it('租約 60 天內到期而且沒有續約，是需要注意；有後續案件就不算', () => {
    const p = property({ id: 'H3', units: [unit('H3U')] });
    const expiring = lcase({ id: 'E1', kind: 'lease', state: 'active', unitIds: ['H3U'], termEnd: '2027-01-31' });
    const [warn] = props(buildLiveAssetRows(input({ properties: [p], cases: [expiring] })));
    expect(warn.health).toBe('attention');
    expect(warn.healthReasons.join()).toContain('60 天內到期');
    const [renewed] = props(buildLiveAssetRows(input({ properties: [p], cases: [expiring, lcase({ id: 'E2', kind: 'lease', state: 'draft', unitIds: ['H3U'] })] })));
    expect(renewed.health).toBe('on_track');
  });

  it('空置超過 60 天是有風險，30 到 60 天是需要注意', () => {
    const p = property({ id: 'H4', units: [unit('H4U')] });
    const ended = (termEnd: string) => lcase({ id: `V${termEnd}`, kind: 'lease', state: 'closed', unitIds: ['H4U'], termStart: '2025-01-01', termEnd });
    expect(props(buildLiveAssetRows(input({ properties: [p], cases: [ended('2026-10-01')] })))[0].health).toBe('at_risk');
    expect(props(buildLiveAssetRows(input({ properties: [p], cases: [ended('2026-11-10')] })))[0].health).toBe('attention');
    expect(props(buildLiveAssetRows(input({ properties: [p], cases: [ended('2026-12-10')] })))[0].health).toBe('no_business');
  });

  it('沒有結束的租約可推算時，空置從單位公開中刊登的發布日起算（#937）', () => {
    const p = property({ id: 'H7', units: [unit('H7U')] });
    const draft = lcase({ id: 'L7', kind: 'lease', state: 'draft', unitIds: ['H7U'] });
    const at = (listedSince: string) => props(buildLiveAssetRows(input({ properties: [p], cases: [draft], publishedUnitIds: new Set(['H7U']), listedSince: new Map([['H7U', listedSince]]) })))[0];
    expect(at('2026-11-05').health).toBe('attention');
    expect(at('2026-11-05').healthReasons.join()).toContain('空置 43 天');
    expect(at('2026-10-01').health).toBe('at_risk');
    expect(at('2026-12-01').health).toBe('on_track');
    // 有結束的租約時，以租約的結束日為準，不看刊登
    const ended = lcase({ id: 'E7', kind: 'lease', state: 'closed', unitIds: ['H7U'], termStart: '2025-01-01', termEnd: '2026-12-10' });
    const row = props(buildLiveAssetRows(input({ properties: [p], cases: [draft, ended], listedSince: new Map([['H7U', '2026-10-01']]) })))[0];
    expect(row.health).toBe('on_track');
    // 租約生效中的單位不算空置，即使還有公開中的刊登
    const active = lcase({ id: 'A7', kind: 'lease', state: 'active', unitIds: ['H7U'], termStart: '2026-01-01', termEnd: '2027-12-31' });
    expect(props(buildLiveAssetRows(input({ properties: [p], cases: [active], listedSince: new Map([['H7U', '2026-10-01']]) })))[0].health).toBe('on_track');
  });

  it('修繕開了超過 14 天還沒完成是需要注意；14 天內的不算（#937）', () => {
    const p = property({ id: 'H8', units: [unit('H8U')] });
    const active = lcase({ id: 'A8', kind: 'lease', state: 'active', unitIds: ['H8U'], termStart: '2026-01-01', termEnd: '2027-12-31' });
    const at = (reportedOn: string) => props(buildLiveAssetRows(input({ properties: [p], cases: [active], openRepairs: new Map([['H8U', [reportedOn]]]) })))[0];
    expect(at('2026-11-28').health).toBe('attention');
    expect(at('2026-11-28').healthReasons.join()).toContain('修繕開了超過 14 天還沒完成');
    expect(at('2026-12-04').health).toBe('on_track');
    expect(at('2026-12-03').health).toBe('attention');
  });

  it('所有權已變更的物件要注意，歸屬待確認的動產列在原因裡但不影響健康度', () => {
    const changed = property({ id: 'H5', stage: 'ownership_changed' });
    expect(props(buildLiveAssetRows(input({ properties: [changed] })))[0].health).toBe('attention');
    const p = property({ id: 'H6', units: [unit('H6U')] });
    const [row] = props(buildLiveAssetRows(input({ properties: [p], movables: [movable({ id: 'M', rentalUnitId: 'H6U', holders: [], unconfirmed: true })] })));
    expect(row.health).toBe('no_business');
    expect(row.healthReasons.join()).toContain('1 件動產歸屬待確認');
  });
});

describe('持有', () => {
  const holderRow = (holders: LiveProperty['holders']) => props(buildLiveAssetRows(input({ properties: [property({ id: 'O', holders })] })))[0].holding;
  it('單獨所有、分別共有、公同共有各自帶所有權人', () => {
    expect(holderRow([{ name: '王**', mode: 'sole', shareNum: null, shareDen: null, presumed: false }])).toMatchObject({ form: 'sole', text: '單獨所有' });
    const common = holderRow([
      { name: '王**', mode: 'common', shareNum: 1, shareDen: 2, presumed: false },
      { name: '李**', mode: 'common', shareNum: 1, shareDen: 2, presumed: false },
    ]);
    expect(common.form).toBe('tenants_in_common');
    expect(common.lines.map((l) => l.value)).toEqual(['王** 1/2', '李** 1/2']);
    expect(holderRow([{ name: '陳**', mode: 'joint', shareNum: 1, shareDen: 3, presumed: false }]).form).toBe('joint_ownership');
  });
  it('沒有有效的持有關係是尚未登記', () => {
    expect(holderRow([])).toMatchObject({ form: 'none', text: '尚未登記' });
  });
});

describe('動產與服務', () => {
  const p = property({ id: 'Q', units: [unit('QU', '分租 301')] });
  it('實體動產與服務分開；放在租賃單位的動產位置寫「地址 › 單位」，也出現在該單位底下', () => {
    const rows = buildLiveAssetRows(
      input({
        properties: [p],
        movables: [
          movable({ id: 'M1', kindName: '冷氣', name: '客廳', rentalUnitId: 'QU', quantity: 2 }),
          movable({ id: 'M2', categoryName: '服務', physical: false, kindName: '網路', quantity: null }),
        ],
      }),
    );
    const [ac, net] = movs(rows);
    expect(ac).toMatchObject({ view: 'movable', title: '冷氣（客廳）', location: '臺北市大安區測試路 Q 號 › 分租 301', content: '家電／冷氣 ×2' });
    expect(net).toMatchObject({ view: 'service', location: '沒有位置' });
    expect(props(rows)[0].units[0].movables).toEqual([{ name: '冷氣（客廳）', quantity: 2 }]);
  });

  it('不再使用的動產標明日期與原因，歸屬待確認的動產狀況寫歸屬待確認', () => {
    const [gone, unknown] = movs(
      buildLiveAssetRows(
        input({
          movables: [
            movable({ id: 'M3', usage: 'retired', retiredOn: '2026-10-01', retiredReason: 'replaced' }),
            movable({ id: 'M4', holders: [], unconfirmed: true }),
          ],
        }),
      ),
    );
    expect(gone.stateText).toBe('不再使用');
    expect(gone.facts.find((f) => f.label === '使用狀態')?.value).toBe('不再使用：2026-10-01，汰換');
    expect(unknown.stateText).toBe('歸屬待確認');
    expect(unknown.holding.form).toBe('unknown');
  });

  it('列的文字不出現資料庫的編號', () => {
    const rows = buildLiveAssetRows(input({ properties: [p], movables: [movable({ id: '01HZZZZZZZZZZZZZZZZZZZZZZZ', rentalUnitId: 'QU' })] }));
    // 編號只放在 id（連結用），列上顯示的文字都不含它
    const text = JSON.stringify(rows.map(({ id, ...rest }) => (void id, rest)));
    expect(text).not.toContain('01HZZZ');
    expect(movs(rows)[0].id).toBe('01HZZZZZZZZZZZZZZZZZZZZZZZ');
  });
});

describe('包租的建立入口（#947）：已接受的住宅包租申請涵蓋的受託物件才列包租', () => {
  const viewer = { orgId: OPERATOR, capabilities: ['master_lease_business' as const] };
  const p = property({ id: 'P7', owned: false, holders: null, units: [unit('U1'), unit('U2', '分租 2')] });
  const kindsOf = (over: Partial<LiveAssetInput>) => props(buildLiveAssetRows(input({ viewer, properties: [p], ...over })))[0]!.actions.map((a) => a.kind);

  it('申請涵蓋其中一個單位就列包租與它的名稱', () => {
    expect(kindsOf({ sourceRequestUnitIds: { masterLease: new Set(['U2']) } })).toEqual(['master_lease']);
    const [row] = props(buildLiveAssetRows(input({ viewer, properties: [p], sourceRequestUnitIds: { masterLease: new Set(['U2']) } })));
    expect(row.actions[0]).toEqual({ kind: 'master_lease', label: '新增包租案件' });
  });

  it('沒有申請，或申請不涵蓋這件資產，不列包租', () => {
    expect(kindsOf({})).toEqual([]);
    expect(kindsOf({ sourceRequestUnitIds: { masterLease: new Set(['OTHER']) } })).toEqual([]);
  });
});

describe('委託管理與委託租賃的建立入口（#1249）：已接受的申請涵蓋的受託物件才列', () => {
  const p = property({ id: 'P8', owned: false, holders: null, units: [unit('U1'), unit('U2', '分租 2')] });
  const kindsOf = (viewer: LiveAssetInput['viewer'], over: Partial<LiveAssetInput> = {}) => props(buildLiveAssetRows(input({ viewer, properties: [p], ...over })))[0]!.actions.map((a) => a.kind);
  const mgr = { orgId: OPERATOR, capabilities: ['rental_management' as const] };
  const brk = { orgId: OPERATOR, capabilities: ['brokerage' as const] };

  it('申請涵蓋其中一個單位就列，名稱照案件種類', () => {
    expect(kindsOf(mgr, { sourceRequestUnitIds: { management: new Set(['U2']) } })).toEqual(['lease', 'management']);
    expect(kindsOf(brk, { sourceRequestUnitIds: { lettingMandate: new Set(['U1']) } })).toEqual(['letting_mandate']);
    const [row] = props(buildLiveAssetRows(input({ viewer: brk, properties: [p], sourceRequestUnitIds: { lettingMandate: new Set(['U1']) } })));
    expect(row.actions[0]).toEqual({ kind: 'letting_mandate', label: '新增委託租賃案件' });
  });

  it('沒有申請、申請不涵蓋這件資產、業別不符、唯讀成員，都不列', () => {
    expect(kindsOf(brk)).toEqual([]);
    expect(kindsOf(brk, { sourceRequestUnitIds: { lettingMandate: new Set(['OTHER']) } })).toEqual([]);
    expect(kindsOf(brk, { sourceRequestUnitIds: { management: new Set(['U1']) } })).toEqual([]);
    expect(kindsOf({ ...mgr, canCreate: false }, { sourceRequestUnitIds: { management: new Set(['U1']) } })).toEqual([]);
  });
});

describe('預設帶入來源要跳過的單位（#1249）：列帶出已有進行中同種案件的租賃單位', () => {
  it('只算進行中的同種案件，已結束的不算', () => {
    const p = property({ id: 'P9', units: [unit('U1'), unit('U2', '分租 2'), unit('U3', '分租 3')] });
    const cases = [
      lcase({ id: 'K1', kind: 'letting_mandate', state: 'active', unitIds: ['U1'] }),
      lcase({ id: 'K2', kind: 'letting_mandate', state: 'closed', unitIds: ['U2'] }),
      lcase({ id: 'K3', kind: 'management', state: 'draft', unitIds: ['U3'] }),
    ];
    const [row] = props(buildLiveAssetRows(input({ properties: [p], cases })));
    expect(row.occupiedUnitIds).toEqual({ management: ['U3'], letting_mandate: ['U1'] });
  });
});

describe('整戶被分租單位取代之後，整戶上的案件仍列在列上（#1258）', () => {
  // 整戶 W 被分租單位 S1、S2 取代：不列成租賃單位，但整戶上的案件仍有效
  const split = (over: Partial<LiveProperty> = {}) => property({ id: 'PW', units: [unit('S1', '分租 301'), unit('S2', '分租 302')], retiredUnitIds: ['W'], ...over });
  const onWhole = lcase({ id: 'KW', kind: 'master_lease', state: 'active', unitIds: ['W'], hostOrgId: OPERATOR, hostOrgName: '小日子', termStart: '2026-01-01', termEnd: '2028-12-31' });
  const rowOf = (over: Partial<LiveAssetInput> = {}, p: LiveProperty = split()) => props(buildLiveAssetRows(input({ viewer: { orgId: OPERATOR, capabilities: [] }, properties: [p], ...over })))[0]!;

  it('整戶上有生效的包租、委託管理、委託租賃案件：列出案件，寫明涵蓋整戶，帶案件編號供點進詳情', () => {
    for (const [kind, caseName] of [['master_lease', '包租案件'], ['management', '委託管理案件'], ['letting_mandate', '委託租賃案件']] as const) {
      const row = rowOf({ cases: [{ ...onWhole, kind }] });
      expect(row.wholeCases).toEqual([{ id: 'KW', kind, caseName, state: 'active', stateLabel: '生效中', host: '小日子', term: '2026-01-01 至 2028-12-31' }]);
      expect(row.currentFlow).toContain(caseName);
    }
  });

  it('不改租賃單位數、流動狀況與出租方式的計數：整戶不算進去', () => {
    const without = rowOf({ cases: [] });
    const withCase = rowOf({ cases: [onWhole] });
    expect(withCase.flowCounts).toEqual(without.flowCounts);
    expect(withCase.units).toEqual(without.units);
    expect(withCase.content).toBe(without.content);
    expect(withCase.content).toContain('2 個租賃單位');
    expect(withCase.health).toBe(without.health);
    expect(withCase.occupiedUnitIds).toEqual(without.occupiedUnitIds);
  });

  it('沒有案件、案件已結束、案件標的是分租單位：整戶上的案件是空的', () => {
    expect(rowOf({ cases: [] }).wholeCases ?? []).toEqual([]);
    expect(rowOf({ cases: [{ ...onWhole, state: 'closed' }] }).wholeCases ?? []).toEqual([]);
    expect(rowOf({ cases: [{ ...onWhole, unitIds: ['S1'] }] }).wholeCases ?? []).toEqual([]);
  });

  it('沒有被取代的整戶（一般物件）：沒有整戶上的案件', () => {
    const plain = property({ id: 'PX', units: [unit('A')] });
    expect(rowOf({ cases: [lcase({ id: 'K1', kind: 'lease', state: 'active', unitIds: ['A'] })] }, plain).wholeCases ?? []).toEqual([]);
  });

  it('可見範圍沿用既有的讀取：受託的物件只列自己主辦的；自己的物件列出讀得到的全部', () => {
    const byOther = { ...onWhole, hostOrgId: 'ORG-ELSE', hostOrgName: '別家業者' };
    expect(rowOf({ cases: [byOther] }, split({ owned: false, holders: null })).wholeCases ?? []).toEqual([]);
    expect(rowOf({ cases: [onWhole] }, split({ owned: false, holders: null })).wholeCases).toHaveLength(1);
    expect(rowOf({ viewer: { orgId: OWNER, capabilities: [] }, cases: [byOther] }).wholeCases).toHaveLength(1);
  });

  it('沒有讀到案件（沒有查看案件的權限，cases 是空的）：不列', () => {
    expect(rowOf({ cases: [] }).wholeCases ?? []).toEqual([]);
  });
});

// 待轉租（#1323）：看的人是承租這個單位的包租業者時，包租生效而還沒轉租、也還沒招租。屋主與其他業者看不到。
describe('待轉租：只有承租這個單位的包租業者看得到（#1323）', () => {
  const OTHER_OPERATOR = 'ORG-OTHER-OPERATOR';
  const master = (unitIds: string[], over: Partial<LiveCase> = {}) => lcase({ id: 'M1', kind: 'master_lease', state: 'active', unitIds, hostOrgId: OPERATOR, hostOrgName: '全方位', termStart: '2026-01-01', termEnd: '2028-12-31', ...over });
  const sublease = (id: string, state: LiveCase['state'], unitIds: string[]) => lcase({ id, kind: 'sublease', state, unitIds, hostOrgId: OPERATOR, hostOrgName: '全方位' });
  const flowOf = (viewerOrgId: string, cases: LiveCase[], over: Partial<LiveAssetInput> = {}, owned = viewerOrgId === OWNER) => {
    const p = property({ id: 'P9', owned, units: [unit('X')] });
    const [row] = props(buildLiveAssetRows(input({ viewer: { orgId: viewerOrgId, capabilities: [] }, properties: [p], cases, ...over })));
    return { row, flow: row.units[0].flow };
  };

  it('包租生效，沒有轉租，也還沒招租：包租業者看到待轉租，屋主看到出租中', () => {
    expect(flowOf(OPERATOR, [master(['X'])]).flow).toBe('awaiting_sublease');
    expect(flowOf(OWNER, [master(['X'])]).flow).toBe('renting');
  });

  it('包租生效，已公開刊登：包租業者看到招租中，屋主看到出租中', () => {
    expect(flowOf(OPERATOR, [master(['X'])], { publishedUnitIds: new Set(['X']) }).flow).toBe('letting');
    expect(flowOf(OWNER, [master(['X'])], { publishedUnitIds: new Set() }).flow).toBe('renting');
  });

  it.each(['draft', 'signing'] as const)('包租生效，轉租契約%s：包租業者看到招租中，屋主看到出租中', (state) => {
    // 屋主不是轉租的當事人，讀不到簽署前的轉租；包租業者自己主辦，讀得到
    expect(flowOf(OPERATOR, [master(['X']), sublease('S1', state, ['X'])]).flow).toBe('letting');
    expect(flowOf(OWNER, [master(['X'])]).flow).toBe('renting');
  });

  it.each(['active', 'move_out'] as const)('包租生效，轉租%s：包租業者與屋主都看到出租中', (state) => {
    expect(flowOf(OPERATOR, [master(['X']), sublease('S1', state, ['X'])]).flow).toBe('renting');
    expect(flowOf(OWNER, [master(['X']), sublease('S1', state, ['X'])]).flow).toBe('renting');
  });

  it('列上的數量與狀況一致：待轉租計入 flowCounts，不計入出租中', () => {
    const { row } = flowOf(OPERATOR, [master(['X'])]);
    expect(row.flowCounts).toEqual({ renting: 0, letting: 0, awaiting_sublease: 1, idle: 0 });
  });

  it('屋主的列：不論包租業者在哪個狀況，數量與單位都沒有待轉租', () => {
    for (const cases of [[master(['X'])], [master(['X']), sublease('S1', 'draft', ['X'])], [master(['X']), sublease('S1', 'active', ['X'])]]) {
      const { row } = flowOf(OWNER, cases);
      expect(row.flowCounts.awaiting_sublease).toBe(0);
      expect(row.units.map((u) => u.flow)).not.toContain('awaiting_sublease');
    }
  });

  it('整戶包租後分出的單位：每一間各自判斷', () => {
    const p = property({ id: 'P10', owned: false, units: [unit('A', '分租 301'), unit('B', '分租 302'), unit('C', '分租 303'), unit('D', '分租 304')] });
    const cases = [master(['A', 'B', 'C', 'D']), sublease('S1', 'active', ['A']), sublease('S2', 'draft', ['B'])];
    const [row] = props(buildLiveAssetRows(input({ viewer: { orgId: OPERATOR, capabilities: [] }, properties: [p], cases, publishedUnitIds: new Set(['C']) })));
    expect(row.units.map((u) => [u.label, u.flow])).toEqual([
      ['分租 301', 'renting'],
      ['分租 302', 'letting'],
      ['分租 303', 'letting'],
      ['分租 304', 'awaiting_sublease'],
    ]);
    expect(row.flowCounts).toEqual({ renting: 1, letting: 2, awaiting_sublease: 1, idle: 0 });
  });

  it.each(['closed', 'aborted', 'move_out', 'settling', 'signing'] as const)('包租案件%s：不再顯示待轉租', (state) => {
    expect(flowOf(OPERATOR, [master(['X'], { state })]).flow).not.toBe('awaiting_sublease');
  });

  it('包租退租中：業者看到出租中，不是待轉租', () => {
    expect(flowOf(OPERATOR, [master(['X'], { state: 'move_out' })]).flow).toBe('renting');
  });

  it('包租結束後：沒有其他案件時是閒置', () => {
    expect(flowOf(OPERATOR, [master(['X'], { state: 'closed' })]).flow).toBe('idle');
    expect(flowOf(OPERATOR, [master(['X'], { state: 'aborted' })]).flow).toBe('idle');
  });

  // 租期屆滿不轉移狀態（ADR-0016）：案件仍是生效中，但迄日已過（今天是 2026-12-18）。業者不再看到待轉租
  it('包租租期屆滿（狀態仍是生效中、迄日已過）：業者不再看到待轉租；迄日當天還在', () => {
    expect(flowOf(OPERATOR, [master(['X'], { termEnd: '2026-12-17' })]).flow).not.toBe('awaiting_sublease');
    expect(flowOf(OPERATOR, [master(['X'], { termEnd: '2026-12-18' })]).flow).toBe('awaiting_sublease');
  });

  it('受委託招租的另一家業者：包租生效中或退租中時看到出租中（狀態碼 rented），看不到待轉租', () => {
    const { row, flow } = flowOf(OTHER_OPERATOR, [], { outsideFlow: new Map([['X', 'rented']]) }, false);
    expect(flow).toBe('renting');
    expect(row.flowCounts.awaiting_sublease).toBe(0);
    // 另一家業者讀得到的案件裡，包租案件不是自己主辦的：同樣不是待轉租
    expect(flowOf(OTHER_OPERATOR, [master(['X'])], {}, false).flow).toBe('renting');
  });

  it('已出租的狀態碼不蓋掉包租業者自己的狀況：自己的包租案件不產生 rented，所以待轉租與招租中照常', () => {
    // 資料庫的 registry.unit_outside_flow 不回呼叫者自己主辦的案件（outside-flow-suite.ts 守住）；沒有狀態碼時推導不受影響
    expect(flowOf(OPERATOR, [master(['X'])], { outsideFlow: new Map() }).flow).toBe('awaiting_sublease');
    expect(flowOf(OPERATOR, [master(['X'])], { outsideFlow: new Map(), publishedUnitIds: new Set(['X']) }).flow).toBe('letting');
  });

  it('受委託招租的業者有生效中的委託租賃，同時承租這個單位：招租中', () => {
    expect(flowOf(OPERATOR, [master(['X']), lcase({ id: 'L1', kind: 'letting_mandate', state: 'active', unitIds: ['X'], hostOrgId: OPERATOR })]).flow).toBe('letting');
  });
});
