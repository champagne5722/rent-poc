import { buildLiveAssetDetail, type LiveAssetInput, type LiveCase } from '@/lib/asset-detail/live';
import type { AssetDetailView } from '@/lib/asset-detail/view';
import type { AssetHolding } from '@/lib/asset-list/row';

// 資產詳情元件測試用的資料（#986）：測試自己的資料，不依賴示範資料或資料庫。
// 一律經 buildLiveAssetDetail 組出畫面的形狀，所以案件時間軸、流動狀況、屬性欄與正式畫面走同一組推導。
// 資料庫版的讀取與看得到的範圍，在 src/lib/asset-detail/load.test.ts 用種子資料庫檢查。

export const TODAY = '2026-12-17';

export const SOLE: AssetHolding = { form: 'sole', text: '單獨所有', lines: [{ label: '所有權人', value: '林○○' }] };
export const COMMON: AssetHolding = {
  form: 'tenants_in_common',
  text: '分別共有',
  lines: [
    { label: '所有權人', value: '陳○明 1/2' },
    { label: '所有權人', value: '陳○華 1/2' },
  ],
};
export const JOINT_INHERITED: AssetHolding = {
  form: 'joint_ownership',
  text: '公同共有（繼承）',
  lines: [
    { label: '共有人', value: '陳○明' },
    { label: '共有人', value: '陳○華' },
    { label: '依據', value: '繼承' },
  ],
};
export const TRUST: AssetHolding = {
  form: 'trust',
  text: '信託（受託人 ○○信託商業銀行；關係人 張○德）',
  lines: [
    { label: '受託人', value: '○○信託商業銀行' },
    { label: '關係人', value: '張○德（委託人兼受益人）' },
  ],
};

const caseOf = (over: Partial<LiveCase> & Pick<LiveCase, 'id' | 'caseKind' | 'state' | 'hostOrgName'>): LiveCase => ({
  businessType: null,
  termStart: null,
  termEnd: null,
  rentalUnitIds: ['U0'],
  ...over,
});

/** 進行中、即將開始、已結束各一件，兩家不同的主辦組織。 */
export const CASES_ON_PROPERTY: readonly LiveCase[] = [
  caseOf({ id: 'C-ACTIVE', caseKind: 'management', state: 'active', hostOrgName: '安家租賃管理股份有限公司', termStart: '2026-01-01', termEnd: '2027-12-31' }),
  caseOf({ id: 'C-LEASE', caseKind: 'lease', businessType: 'managed', state: 'active', hostOrgName: '大城不動產經紀股份有限公司', termStart: '2026-03-01', termEnd: '2027-02-28' }),
  caseOf({ id: 'C-NEXT', caseKind: 'letting_mandate', state: 'draft', hostOrgName: '大城不動產經紀股份有限公司', termStart: '2027-03-01', termEnd: '2028-02-29' }),
  caseOf({ id: 'C-ENDED', caseKind: 'lease', businessType: 'managed', state: 'expired', hostOrgName: '陳○明', termStart: '2024-01-01', termEnd: '2025-12-31' }),
];

export function liveInput(over: Partial<LiveAssetInput> = {}): LiveAssetInput {
  return {
    id: '01JABCDEFGHJKMNPQRSTVWXYZ0',
    address: '臺北市大安區和平東路二段 18 號 5 樓',
    type: '整層住家',
    size: 25,
    units: [{ rentalUnitId: 'U0', suffix: '0000', label: null }],
    cases: CASES_ON_PROPERTY,
    publicListingUnitIds: new Set(),
    holding: SOLE,
    movables: [{ name: '雙人布沙發', quantity: 1, service: false, rentalUnitId: 'U0', holders: [{ name: '林○○', mode: 'sole', shareNum: null, shareDen: null }] }],
    availableKinds: ['lease'],
    ...over,
  };
}

export const assetDetail = (over: Partial<LiveAssetInput> = {}): AssetDetailView => buildLiveAssetDetail(liveInput(over), TODAY);

/** 只看得到自己主辦案件的業者：資料庫的讀取政策已經把別家的案件濾掉，這裡照同樣的結果給。 */
export const assetDetailForHost = (hostOrgName: string, over: Partial<LiveAssetInput> = {}): AssetDetailView =>
  assetDetail({ cases: CASES_ON_PROPERTY.filter((c) => c.hostOrgName === hostOrgName), holding: null, ...over });
