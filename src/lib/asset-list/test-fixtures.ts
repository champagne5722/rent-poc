import { buildLiveAssetRows, type LiveAssetInput, type LiveCase, type LiveHolder, type LiveMovable, type LiveProperty } from './live-rows';
import type { AssetListRow, MovableAssetRow, PropertyAssetRow } from './row';

// 資產列表與資產總覽的畫面測試用的資料（#1242）。
// 手寫的事實（物件、案件、動產）經 buildLiveAssetRows 產生列：畫面吃的列和正式站是同一條路，沒有另一份示範列的程式。
// 事實是虛構的，欄位只填畫面測試用得到的。今天是 FIXTURE_TODAY。

export const FIXTURE_TODAY = '2026-12-17';
export const FIXTURE_OWNER_ORG = 'ORG-OWNER';
export const FIXTURE_OPERATOR_ORG = 'ORG-OPERATOR';

const holder = (name: string, mode: LiveHolder['mode'], shareNum: number | null = null, shareDen: number | null = null): LiveHolder => ({ name, mode, shareNum, shareDen, presumed: false });
const unit = (rentalUnitId: string, label = '整戶') => ({ rentalUnitId, label });

export const ADDRESS = {
  /** 1 個租賃單位、租約生效中、修繕開了 27 天：需要注意。 */
  heping: '臺北市大安區和平東路二段（範例）18 號 5 樓',
  /** 4 個租賃單位：1 出租中、3 招租中；0001 的租約 45 天後到期：需要注意。 */
  minsheng: '臺北市中山區民生東路三段（範例）52 號 4 樓',
  /** 租約 2026-10-01 結束後沒有新案件，空置 77 天：有風險。 */
  roosevelt: '臺北市大安區羅斯福路三段（範例）11 號 8 樓',
  /** 租約生效中，沒有問題：正常。 */
  muzha: '臺北市文山區木柵路一段（範例）77 號 3 樓',
  /** 審核中的登錄申請：尚未成立。 */
  xinhai: '臺北市大安區辛亥路三段（範例）5 號 2 樓',
} as const;

const properties: LiveProperty[] = [
  { id: 'P-HEPING', address: ADDRESS.heping, stage: 'property', failed: false, type: '套房', size: 12, owned: true, units: [unit('U-HEPING')], holders: [holder('林○萱', 'sole')] },
  {
    id: 'P-MINSHENG',
    address: ADDRESS.minsheng,
    stage: 'property',
    failed: false,
    type: '分租',
    size: 32,
    owned: true,
    units: [unit('U-M1', '0001 套房'), unit('U-M2', '0002 套房'), unit('U-M3', '0003 雅房'), unit('U-M4', '0004 雅房')],
    holders: [holder('陳○明', 'common', 1, 2), holder('陳○華', 'common', 1, 2)],
  },
  { id: 'P-ROOSEVELT', address: ADDRESS.roosevelt, stage: 'property', failed: false, type: '套房', size: 10, owned: true, units: [unit('U-ROOSEVELT')], holders: [holder('林○萱', 'sole')] },
  { id: 'P-MUZHA', address: ADDRESS.muzha, stage: 'property', failed: false, type: '整層住家', size: 25, owned: true, units: [unit('U-MUZHA')], holders: [holder('黃○芳', 'joint', 1, 2), holder('黃○偉', 'joint', 1, 2)] },
  { id: 'P-XINHAI', address: ADDRESS.xinhai, stage: 'registration', failed: false, type: '整層住家', size: null, owned: true, units: [unit('U-XINHAI')], holders: [] },
];

const lcase = (over: Partial<LiveCase> & Pick<LiveCase, 'id' | 'kind' | 'state' | 'unitIds'>): LiveCase => ({
  hostOrgId: FIXTURE_OWNER_ORG,
  hostOrgName: '範例屋主',
  businessType: over.kind === 'lease' ? 'self_managed' : null,
  termStart: null,
  termEnd: null,
  ...over,
});
const operator = { hostOrgId: FIXTURE_OPERATOR_ORG, hostOrgName: '範例租賃管理公司' } as const;

const cases: LiveCase[] = [
  lcase({ id: 'K-HEPING', kind: 'lease', state: 'active', unitIds: ['U-HEPING'], termStart: '2026-01-01', termEnd: '2027-12-31' }),
  lcase({ id: 'K-M1', kind: 'lease', state: 'active', unitIds: ['U-M1'], termStart: '2026-02-01', termEnd: '2027-01-31' }),
  lcase({ id: 'K-M2', kind: 'lease', state: 'draft', unitIds: ['U-M2'] }),
  lcase({ id: 'K-M3', kind: 'lease', state: 'signing', unitIds: ['U-M3'] }),
  lcase({ id: 'K-M4', kind: 'lease', state: 'settling', unitIds: ['U-M4'], termStart: '2025-01-01', termEnd: '2026-12-10' }),
  lcase({ id: 'K-MGMT', kind: 'management', state: 'active', unitIds: ['U-M1', 'U-M2', 'U-M3', 'U-M4'], ...operator }),
  lcase({ id: 'K-LET', kind: 'letting_mandate', state: 'active', unitIds: ['U-M2', 'U-M3', 'U-M4'], ...operator }),
  lcase({ id: 'K-ROOSEVELT', kind: 'lease', state: 'closed', unitIds: ['U-ROOSEVELT'], termStart: '2025-10-01', termEnd: '2026-10-01' }),
  lcase({ id: 'K-MUZHA', kind: 'lease', state: 'active', unitIds: ['U-MUZHA'], termStart: '2026-01-01', termEnd: '2027-12-31' }),
];

const movable = (over: Partial<LiveMovable> & Pick<LiveMovable, 'id' | 'kindName'>): LiveMovable => ({
  categoryName: '家電',
  physical: true,
  name: null,
  quantity: 1,
  usage: 'in_use',
  retiredOn: null,
  retiredReason: null,
  rentalUnitId: null,
  locationNote: null,
  holders: [holder('林○萱', 'sole')],
  unconfirmed: false,
  ...over,
});

const movables: LiveMovable[] = [
  movable({ id: 'M-AC', kindName: '冷氣', name: '變頻冷氣 2.8kW', quantity: 2, rentalUnitId: 'U-HEPING' }),
  movable({ id: 'M-WASHER', kindName: '洗衣機', name: '直立式 12kg', rentalUnitId: 'U-HEPING' }),
  movable({ id: 'M-OLD-AC', kindName: '冷氣', name: '舊窗型冷氣', usage: 'retired', retiredOn: '2026-08-31', retiredReason: 'replaced', rentalUnitId: 'U-HEPING' }),
  movable({ id: 'M-GIVEN', kindName: '電視', name: '舊電視', usage: 'retired', retiredOn: '2026-09-01', retiredReason: 'removed_out' }),
  movable({ id: 'M-NET', categoryName: '服務', physical: false, kindName: '網路', name: '光纖 300M', quantity: null, rentalUnitId: 'U-HEPING' }),
  movable({ id: 'M-CABLE', categoryName: '服務', physical: false, kindName: '第四台', name: '有線電視基本頻道', quantity: null }),
  movable({ id: 'M-SHELF', kindName: '書櫃', name: '木製書櫃', locationNote: '倉庫' }),
  movable({ id: 'M-UNCLAIMED', kindName: '電鍋', name: '大同電鍋', holders: [], unconfirmed: true }),
];

/** 屋主看到的全部資產。 */
export function fixtureInput(over: Partial<LiveAssetInput> = {}): LiveAssetInput {
  return {
    viewer: { orgId: FIXTURE_OWNER_ORG, capabilities: [] },
    today: FIXTURE_TODAY,
    properties,
    movables,
    cases,
    publishedUnitIds: new Set(),
    openRepairs: new Map([['U-HEPING', ['2026-11-20']]]),
    ...over,
  };
}

/** 屋主看到的全部資產列：不動產依地址排序，動產接在後面。 */
export function fixtureRows(): AssetListRow[] {
  return buildLiveAssetRows(fixtureInput());
}

export const propertyRowOf = (rows: readonly AssetListRow[], address: string): PropertyAssetRow => rows.find((r) => r.title === address) as PropertyAssetRow;
export const movableRowOf = (rows: readonly AssetListRow[], id: string): MovableAssetRow => rows.find((r) => r.id === id) as MovableAssetRow;
