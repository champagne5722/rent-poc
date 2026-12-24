import { describe, expect, it } from 'vitest';
import type { CaseKind } from '../case-model';
import type { AssetHolding } from '../asset-list/row';
import { buildLiveAssetDetail, unitLabelOf, type LiveAssetInput, type LiveCase } from './live';

// 新版資產詳情的資料庫版（#915）。輸入是資料庫讀出的列，輸出是畫面的形狀。

const TODAY = '2026-12-17';
const WHOLE = { rentalUnitId: 'U0', suffix: '0000', label: null };
const ROOM_A = { rentalUnitId: 'U1', suffix: '0001', label: 'A 房' };
const ROOM_B = { rentalUnitId: 'U2', suffix: '0002', label: 'B 房' };

const kase = (id: string, caseKind: CaseKind, state: LiveCase['state'], over: Partial<LiveCase> = {}): LiveCase => ({
  id,
  caseKind,
  state,
  businessType: caseKind === 'lease' ? 'self_managed' : null,
  hostOrgName: '林小姐',
  termStart: '2026-01-01',
  termEnd: '2026-12-31',
  rentalUnitIds: ['U0'],
  ...over,
});

const SOLE: AssetHolding = { form: 'sole', text: '單獨所有', lines: [{ label: '所有權人', value: '林○○' }] };

const input = (over: Partial<LiveAssetInput> = {}): LiveAssetInput => ({
  id: 'P1',
  address: '臺北市大安區和平東路二段 18 號 5 樓',
  type: '整層住家',
  size: 25,
  units: [WHOLE],
  cases: [],
  publicListingUnitIds: new Set(),
  holding: SOLE,
  movables: [],
  availableKinds: ['lease'],
  ...over,
});

const fact = (d: ReturnType<typeof buildLiveAssetDetail>, label: string) => d.facts.filter((f) => f.label === label).map((f) => f.value);

describe('租賃單位的名稱', () => {
  it('整戶寫「整戶」，分租單位寫房號，沒有房號時寫後綴', () => {
    expect(unitLabelOf(WHOLE)).toBe('整戶');
    expect(unitLabelOf(ROOM_A)).toBe('A 房');
    expect(unitLabelOf({ suffix: '0003', label: null })).toBe('0003');
  });
});

describe('沒有案件的資產', () => {
  const d = buildLiveAssetDetail(input(), TODAY);
  it('健康度是沒有業務，出租方式是還沒有出租安排，管理方與動產照實寫', () => {
    expect(d.healthLabel).toBe('沒有業務');
    expect(fact(d, '出租方式')).toEqual(['還沒有出租安排']);
    expect(fact(d, '管理方')).toEqual(['沒有委託的管理方']);
    expect(fact(d, '動產')).toEqual(['沒有放在這件資產裡的動產']);
    expect(d.units).toMatchObject([{ label: '整戶', flow: 'idle', rentalMode: null, cases: [] }]);
    expect(d.timeline).toEqual([]);
    expect(d.caseCount).toBe(0);
  });
  it('屬性欄有地址、型態與坪數、持有方式與所有權人，標題是地址', () => {
    expect(d.title).toBe('臺北市大安區和平東路二段 18 號 5 樓');
    expect(fact(d, '型態與坪數')).toEqual(['整層住家 25 坪']);
    expect(fact(d, '持有方式')).toEqual(['單獨所有']);
    expect(fact(d, '所有權人')).toEqual(['林○○']);
  });
  it('資產自動帶入的新增案件：選項來自傳入的種類，名稱是案件種類的名稱', () => {
    expect(d.actions).toEqual([{ kind: 'lease', label: '新增租賃案件' }]);
  });
  it('沒有坪數時只寫型態', () => {
    expect(fact(buildLiveAssetDetail(input({ size: null }), TODAY), '型態與坪數')).toEqual(['整層住家']);
  });
});

describe('案件與推導', () => {
  const cases = [
    kase('M1', 'management', 'active', { hostOrgName: '安家租賃' }),
    kase('L1', 'lease', 'active', { businessType: 'managed', hostOrgName: '安家租賃', termStart: '2026-03-01', termEnd: '2027-02-28' }),
    kase('L0', 'lease', 'closed', { termStart: '2025-01-01', termEnd: '2025-12-31' }),
  ];
  const d = buildLiveAssetDetail(input({ cases }), TODAY);
  it('出租方式由 case-model 推導：委託管理加代管的租賃是純代管；租賃單位出租中', () => {
    expect(d.units[0]).toMatchObject({ flow: 'renting', rentalMode: '純代管' });
    expect(fact(d, '出租方式')).toEqual(['純代管']);
  });
  it('管理方由案件推導：生效中的委託方', () => {
    expect(fact(d, '管理方')).toEqual(['安家租賃（委託管理案件）']);
  });
  it('租賃單位列只列進行中的案件；時間軸含已結束，順序是進行中、已結束', () => {
    expect(d.units[0].cases.map((c) => c.caseName)).toEqual(['租賃案件', '委託管理案件']);
    expect(d.timeline.map((g) => g.group)).toEqual(['in_progress', 'ended']);
    expect(d.timeline[0].entries.map((e) => e.id)).toEqual(['M1', 'L1']);
    expect(d.timeline[1].entries.map((e) => e.id)).toEqual(['L0']);
    expect(d.caseCount).toBe(3);
  });
  it('每一筆寫種類、狀態、期間與主辦', () => {
    const l1 = d.timeline[0].entries.find((e) => e.id === 'L1')!;
    expect(l1).toMatchObject({ caseName: '租賃案件', stateLabel: '生效中', term: '2026-03-01 至 2027-02-28', host: '安家租賃', units: ['整戶'] });
  });
  it('有進行中的案件，健康度寫正常，並註明還沒納入帳務與修繕', () => {
    expect(d.healthLabel).toBe('正常');
    expect(fact(d, '健康度')[0]).toContain('尚未納入帳務與修繕');
  });
  it('草稿的委託不算管理方，也不決定出租方式', () => {
    const draft = buildLiveAssetDetail(input({ cases: [kase('M2', 'management', 'draft', { hostOrgName: '安家租賃' })] }), TODAY);
    expect(fact(draft, '管理方')).toEqual(['沒有委託的管理方']);
    expect(draft.units[0].rentalMode).toBeNull();
    expect(draft.timeline[0].group).toBe('upcoming');
  });
  it('有公開刊登而沒有出租中的案件是招租中', () => {
    const d2 = buildLiveAssetDetail(input({ publicListingUnitIds: new Set(['U0']) }), TODAY);
    expect(d2.units[0].flow).toBe('letting');
  });
  it('別的組織造成的狀況碼（#1114）：rented 是出租中，listed 是招租中，與資產列表同一個推導', () => {
    expect(buildLiveAssetDetail(input({ outsideFlow: new Map([['U0', 'rented']]) }), TODAY).units[0].flow).toBe('renting');
    expect(buildLiveAssetDetail(input({ outsideFlow: new Map([['U0', 'listed']]) }), TODAY).units[0].flow).toBe('letting');
  });
  it('轉租案件不當成屋主的案件推導，轉租中的單位是出租中', () => {
    const d3 = buildLiveAssetDetail(input({ cases: [kase('S1', 'sublease', 'active', { hostOrgName: '好室包租' })] }), TODAY);
    expect(d3.units[0].flow).toBe('renting');
    expect(fact(d3, '管理方')).toEqual(['沒有委託的管理方']);
  });
});

describe('多個租賃單位', () => {
  it('依後綴排；案件只出現在它的標的單位；跨單位的案件時間軸只出現一次', () => {
    const cases = [kase('L2', 'lease', 'active', { rentalUnitIds: ['U1'] }), kase('M3', 'management', 'active', { rentalUnitIds: ['U1', 'U2'], hostOrgName: '安家租賃' })];
    const d = buildLiveAssetDetail(input({ units: [ROOM_B, ROOM_A], cases }), TODAY);
    expect(d.units.map((u) => u.label)).toEqual(['A 房', 'B 房']);
    expect(d.units[0].cases.map((c) => c.caseName)).toEqual(['租賃案件', '委託管理案件']);
    expect(d.units[1].cases.map((c) => c.caseName)).toEqual(['委託管理案件']);
    expect(d.timeline.flatMap((g) => g.entries).map((e) => e.id).sort()).toEqual(['L2', 'M3']);
    expect(d.timeline[0].entries.find((e) => e.id === 'M3')!.units).toEqual(['A 房', 'B 房']);
  });
  it('出租方式不同時每種寫出租賃單位數', () => {
    const cases = [kase('L2', 'lease', 'active', { rentalUnitIds: ['U1'] })];
    expect(fact(buildLiveAssetDetail(input({ units: [ROOM_A, ROOM_B], cases }), TODAY), '出租方式')).toEqual(['自己出租（1 個租賃單位）、還沒有出租安排（1 個租賃單位）']);
  });
  it('不在這件資產的租賃單位上的案件不列', () => {
    const d = buildLiveAssetDetail(input({ cases: [kase('X', 'lease', 'active', { rentalUnitIds: ['OTHER'] })] }), TODAY);
    expect(d.caseCount).toBe(0);
  });
});

describe('動產', () => {
  const movables = [
    { name: '冷氣', quantity: 2, service: false, rentalUnitId: 'U0', holders: [{ name: '林○○', mode: 'sole', shareNum: 1, shareDen: 1 }] },
    { name: '網路', quantity: null, service: true, rentalUnitId: 'U0', holders: [] },
  ];
  const d = buildLiveAssetDetail(input({ movables }), TODAY);
  it('動產的持有讀資料庫：沒有有效的持有關係是歸屬待確認；服務類不計入件數', () => {
    expect(d.movables).toEqual([
      { name: '冷氣', quantity: 2, service: false, place: '整戶', holding: '單獨所有：林○○' },
      { name: '網路', quantity: null, service: true, place: '整戶', holding: '歸屬待確認' },
    ]);
    expect(fact(d, '動產')).toEqual(['1 項放在這件資產裡（另有 1 項服務）']);
    expect(d.units[0].movables).toEqual([{ name: '冷氣', quantity: 2 }]);
  });
});

describe('受託的業者', () => {
  it('讀不到所有權資料時，屬性欄寫明不顯示，不寫持有方式', () => {
    const d = buildLiveAssetDetail(input({ holding: null }), TODAY);
    expect(fact(d, '持有方式')).toEqual([]);
    expect(fact(d, '所有權人')).toEqual(['不顯示（受託管理的物件，或所有權還沒核對）']);
  });
});

describe('公同共有與信託', () => {
  it('公同共有：持有方式與依據（沒記時未載明）都寫得出來', () => {
    const joint: AssetHolding = { form: 'joint_ownership', text: '公同共有', lines: [{ label: '共有人', value: '陳○明' }, { label: '共有人', value: '陳○華' }] };
    const d = buildLiveAssetDetail(input({ holding: joint }), TODAY);
    expect(fact(d, '持有方式')).toEqual(['公同共有']);
    expect(fact(d, '依據')).toEqual(['未載明']);
    expect(fact(d, '所有權人')).toEqual(['陳○明、陳○華']);
  });
});

describe('整戶被分租單位取代之後，整戶上的案件（#1258）', () => {
  const S1 = { rentalUnitId: 'U1', suffix: '0001', label: '301' };
  const S2 = { rentalUnitId: 'U2', suffix: '0002', label: '302' };
  const base = (cases: LiveCase[]) => input({ units: [WHOLE, S1, S2], retiredUnitIds: ['U0'], cases });
  const mk = (over: Partial<LiveCase> = {}) => kase('KW', 'master_lease', 'active', { hostOrgName: '小日子', termStart: '2026-01-01', termEnd: '2028-12-31', ...over });

  it('整戶上的案件列在「整戶上的案件」，與資產列表同一種寫法，帶案件編號', () => {
    const d = buildLiveAssetDetail(base([mk()]), TODAY);
    expect(d.wholeCases).toEqual([{ id: 'KW', kind: 'master_lease', caseName: '包租案件', state: 'active', stateLabel: '生效中', host: '小日子', term: '2026-01-01 至 2028-12-31' }]);
  });

  it('被取代的整戶不列成租賃單位，也不算進租賃單位數；案件仍在時間軸與案件數裡', () => {
    const d = buildLiveAssetDetail(base([mk()]), TODAY);
    const without = buildLiveAssetDetail(base([]), TODAY);
    expect(d.units.map((u) => u.label)).toEqual(['301', '302']);
    expect(d.units).toEqual(without.units);
    expect(d.caseCount).toBe(1);
    expect(d.timeline.flatMap((g) => g.entries.map((e) => [e.id, e.units]))).toEqual([['KW', ['整戶']]]);
    expect(fact(d, '出租方式')).toEqual(['整戶：包租包管；各租賃單位：還沒有出租安排']); // 整戶不計入單位數
    expect(d.wholeCases).toHaveLength(1);
  });

  it('出租方式：整戶有安排時先寫整戶的安排，再寫分租單位的；整戶不計入單位數；整戶沒有安排時不寫整戶', () => {
    const modeOf = (cases: LiveCase[], viewer?: { orgId: string; owned: boolean }) => fact(buildLiveAssetDetail({ ...base(cases), ...(viewer ? { viewer } : {}) }, TODAY), '出租方式');
    expect(modeOf([mk()])).toEqual(['整戶：包租包管；各租賃單位：還沒有出租安排']);
    expect(modeOf([mk({ caseKind: 'management' })])).toEqual(['整戶：純代管；各租賃單位：還沒有出租安排']);
    expect(modeOf([])).toEqual(['還沒有出租安排']);
    // 分租單位有自己的安排時，單位數只算分租單位
    const room = kase('KR', 'lease', 'active', { rentalUnitIds: ['U1'] });
    expect(modeOf([mk(), room])).toEqual(['整戶：包租包管；各租賃單位：自己出租（1 個租賃單位）、還沒有出租安排（1 個租賃單位）']);
    // 可見範圍同「整戶上的案件」：受託的物件看不到別家主辦的案件，就不寫整戶的安排
    expect(modeOf([mk({ hostOrgId: 'ORG-ELSE' })], { orgId: 'ORG-ME', owned: false })).toEqual(['還沒有出租安排']);
  });

  it('整戶原本能做的事沒有消失：放在整戶的動產仍列在動產區（位置寫整戶）；管理方照舊', () => {
    const movables = [{ name: '冷氣', quantity: 1, service: false, rentalUnitId: 'U0', holders: [] }];
    const d = buildLiveAssetDetail({ ...base([mk({ caseKind: 'management' })]), movables }, TODAY);
    expect(d.movables).toMatchObject([{ name: '冷氣', place: '整戶' }]);
    expect(fact(d, '動產')[0]).toContain('1 項');
    expect(fact(d, '管理方')[0]).toContain('小日子');
  });

  it('可見範圍和資產列表同一個條件：受託的物件只列自己主辦的案件，自己的物件列出讀得到的全部', () => {
    const other = mk({ id: 'KO', hostOrgId: 'ORG-ELSE', hostOrgName: '別家業者' });
    const mine = mk({ id: 'KM', hostOrgId: 'ORG-ME' });
    const ids = (viewer: { orgId: string; owned: boolean }) => (buildLiveAssetDetail({ ...base([other, mine]), viewer }, TODAY).wholeCases ?? []).map((c) => c.id);
    expect(ids({ orgId: 'ORG-ME', owned: false })).toEqual(['KM']);
    expect(ids({ orgId: 'ORG-ME', owned: true })).toEqual(['KM', 'KO']);
  });

  it('已結束的案件、沒有被取代的整戶：整戶上的案件是空的', () => {
    expect(buildLiveAssetDetail(base([mk({ state: 'closed' })]), TODAY).wholeCases ?? []).toEqual([]);
    expect(buildLiveAssetDetail(input({ cases: [mk()] }), TODAY).wholeCases ?? []).toEqual([]);
    expect(buildLiveAssetDetail(input({ cases: [mk()] }), TODAY).units.map((u) => u.label)).toEqual(['整戶']); // 沒被取代的整戶照舊是租賃單位
  });
});

// 待轉租（#1323）：資產詳情與資產列表同一個推導，用「看的人是不是承租這個單位的包租業者」分辨。
describe('待轉租：只有承租這個單位的包租業者看得到（#1323）', () => {
  const OPERATOR = 'ORG-OP';
  const OWNER = 'ORG-OWNER';
  const master = kase('M1', 'master_lease', 'active', { hostOrgName: '全方位', hostOrgId: OPERATOR });
  const sub = (state: LiveCase['state'], unit = 'U0') => kase('S1', 'sublease', state, { hostOrgName: '全方位', hostOrgId: OPERATOR, rentalUnitIds: [unit] });
  const flowsOf = (viewerOrg: string, cases: LiveCase[], over: Partial<LiveAssetInput> = {}) =>
    buildLiveAssetDetail(input({ cases, viewer: { orgId: viewerOrg, owned: viewerOrg === OWNER }, ...over }), TODAY).units.map((u) => u.flow);

  it('包租生效，沒有轉租，也還沒招租：包租業者看到待轉租，屋主看到出租中', () => {
    expect(flowsOf(OPERATOR, [master])).toEqual(['awaiting_sublease']);
    expect(flowsOf(OWNER, [master])).toEqual(['renting']);
  });

  it('已公開刊登，或轉租草擬、簽署中：包租業者看到招租中；轉租生效、退租中：出租中', () => {
    expect(flowsOf(OPERATOR, [master], { publicListingUnitIds: new Set(['U0']) })).toEqual(['letting']);
    expect(flowsOf(OPERATOR, [master, sub('draft')])).toEqual(['letting']);
    expect(flowsOf(OPERATOR, [master, sub('signing')])).toEqual(['letting']);
    expect(flowsOf(OPERATOR, [master, sub('active')])).toEqual(['renting']);
    expect(flowsOf(OPERATOR, [master, sub('move_out')])).toEqual(['renting']);
  });

  it('屋主與受委託招租的另一家業者：看不到待轉租', () => {
    expect(flowsOf('ORG-OTHER', [master])).toEqual(['renting']);
    expect(flowsOf('ORG-OTHER', [], { outsideFlow: new Map([['U0', 'rented']]) })).toEqual(['renting']);
    expect(flowsOf(OWNER, [master, sub('draft')])).toEqual(['renting']);
  });

  it('沒有 viewer 時（呼叫端沒給）不判斷待轉租', () => {
    expect(buildLiveAssetDetail(input({ cases: [master] }), TODAY).units.map((u) => u.flow)).toEqual(['renting']);
  });

  it('整戶包租後分出的單位：每一間各自判斷；包租結束後不再顯示待轉租', () => {
    const rooms = { units: [ROOM_A, ROOM_B] };
    const both = { ...master, rentalUnitIds: ['U1', 'U2'] };
    expect(flowsOf(OPERATOR, [both, sub('active', 'U1')], rooms)).toEqual(['renting', 'awaiting_sublease']);
    // 租期屆滿不轉移狀態（ADR-0016）：狀態仍是生效中、迄日已過（今天 2026-12-17）也不是待轉租
    expect(flowsOf(OPERATOR, [{ ...both, termEnd: '2026-12-16' }], rooms)).not.toContain('awaiting_sublease');
    expect(flowsOf(OPERATOR, [{ ...both, state: 'closed' }], rooms)).toEqual(['idle', 'idle']);
  });
});
