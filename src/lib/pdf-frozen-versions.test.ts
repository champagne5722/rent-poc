import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { contractPdfRenderer } from './contract-pdf';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from './lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS, FILLED_MASTER_LEASE_NOTICE_TERMS } from './lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from './lease-notice/premises-fixtures';
import { FILLED_MASTER_LEASE_CONTACTS, FILLED_SUBLEASE_CONTACTS } from './lease-party-contact/fixtures';
import { FILLED_PREMISES_FIELDS } from './lease-premises/fixtures';
import { FILLED_LEASE_PAYMENT_TERMS, FILLED_MASTER_LEASE_PAYMENT_TERMS } from './lease-payment-terms/fixtures';
import { LETTING, REVIEW_DELIVERED_ON } from './letting-mandate/fixtures';
import { NOTICE_FIELDS, NOTICE_FIELDS_CO_OWNED, NOTICE_FIELDS_V5, NOTICE_ITEMS } from './management-notice-fixtures';
import { FILLED_MASTER_ANNEXES } from './master-lease-annex/filled.fixture';
import goldenSubleaseV4 from './pdf-sublease-v4.golden.json';
import { SUBLEASE_FIELDS_V3, SUBLEASE_FIELDS_V4, SUBLEASE_FIELDS_V5 } from './pdf-sublease.fixture';
import { readPdfItems } from './pdf-text-kit';
import { defaultStatusAnnex, statusAnnexOf } from './status-annex';
import type { ContractType } from './labels';
import type { ContractFields, LeaseContractFields, ManagementContractFields, MasterLeaseContractFields, SubleaseContractFields } from './types';

// 已登錄的範本版本，內容與版面不變（ADR-0005）。基準在加入轉租範本 v5（#1319）之前產出。
// 委託管理、委託租賃與有權利範圍的租賃樣本，基準在 #1316 第 2 段改程式之前產出。
// 指紋是每一頁每一段文字與位置的 SHA-256；轉租 v4 另有逐字位置的對照檔，看得出哪裡變了。
// 指紋不含框線、底色與圖片；位置格局示意圖由 pdf-layout-diagram.test.ts 測。
// 已經開放給新草稿的版本，指紋不得改。住宅租賃 v7、包租 v6 與轉租 v5 還沒開放（後兩個由 #1316 加入）：有意改它們時，照失敗訊息的新值更新那一列，並在 PR 說明改了什麼。

const LEASE: LeaseContractFields = {
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小華',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [
    { movableId: '01MVB0000000000000BHVEJFK1', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' },
    { movableId: '01MVB0000000000000BHVEJFK2', provider: 'host', name: '燈泡', quantity: 6, repair: 'tenant', note: '' },
  ],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  routing: { caseKind: 'lease', businessType: 'self_managed', brokerMediated: false },
  templateId: 'residential-lease',
  clauses: [],
};
const LEASE_V7: LeaseContractFields = {
  ...LEASE,
  ...FILLED_LEASE_PREMISES_FIELDS,
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  paymentTerms: FILLED_LEASE_PAYMENT_TERMS,
  conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
  tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
};
const MASTER: MasterLeaseContractFields = {
  landlordName: '林雅華',
  landlordEmail: 'owner@example.com',
  tenantName: '安居包租股份有限公司',
  tenantEmail: 'ops@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  rent: 38000,
  deposit: 76000,
  startDate: '2027-01-01',
  endDate: '2029-12-31',
  payDay: 5,
  extra: '',
  equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
  routing: { caseKind: 'master_lease', brokerMediated: false },
  terms: { repairScopeNote: '熱水器' },
  templateId: 'master-lease-agreement',
  clauses: [],
};
/** 附件一與附件三都填好（範本 v4 起）。 */
const MASTER_ANNEXED: MasterLeaseContractFields = { ...MASTER, ...FILLED_MASTER_ANNEXES };
/** 租金支付、費用負擔與雙方約定事項都選好（#1316），租賃標的與當事人資料填好（#1317）。 */
const MASTER_V6: MasterLeaseContractFields = { ...MASTER_ANNEXED, ...FILLED_PREMISES_FIELDS, terms: { ...MASTER_ANNEXED.terms, ...FILLED_MASTER_LEASE_CONTACTS }, paymentTerms: FILLED_MASTER_LEASE_PAYMENT_TERMS, leaseTerms: FILLED_MASTER_LEASE_NOTICE_TERMS };
const SUBLEASE_V5: SubleaseContractFields = { ...SUBLEASE_FIELDS_V5, ...FILLED_PREMISES_FIELDS, terms: { ...SUBLEASE_FIELDS_V5.terms, ...FILLED_SUBLEASE_CONTACTS }, paymentTerms: FILLED_LEASE_PAYMENT_TERMS, leaseTerms: FILLED_LEASE_NOTICE_TERMS };

/** 出租人是共有人、應有部分二分之一：範本 v4 起第一條印權利範圍（MIL-226）。 */
const HALF_SHARE = { kind: 'share', num: 1, den: 2 } as const;
const LEASE_SHARED: LeaseContractFields = { ...LEASE, rightsScope: HALF_SHARE };

/** 委託人還沒選是否收電子通知：v6 印「尚未選擇」（#1321）。選過的樣本 v5 與 v6 印的相同。 */
const MANAGEMENT_NOT_CHOSEN: ManagementContractFields = { ...NOTICE_FIELDS_V5, managementTerms: { ...NOTICE_FIELDS_V5.managementTerms, electronicNotice: undefined } };

/** 委託管理的委託標的與現況確認書。其他合約類型不看委託標的。 */
const attachmentsOf = (type: ContractType, fields: ContractFields) => {
  if (type === 'management') return { mandateItems: NOTICE_ITEMS, statusAnnex: statusAnnexOf('draft', 'management', fields), reviewDeliveredOn: '2027-01-20' };
  if (type === 'letting_mandate') return { statusAnnex: null, reviewDeliveredOn: REVIEW_DELIVERED_ON };
  const annexed = type === 'sublease' && ((fields as { templateVersion?: number }).templateVersion ?? 1) < 4;
  return { statusAnnex: annexed ? defaultStatusAnnex() : null, reviewDeliveredOn: '2027-01-20' };
};

const itemsOf = async (type: ContractType, fields: ContractFields, signingMethod: 'online' | 'paper') => {
  const { pdf } = await contractPdfRenderer(type)!.renderWithPages(fields, {}, { ...attachmentsOf(type, fields), signingMethod });
  return readPdfItems(pdf);
};
const fingerprint = (items: unknown) => createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0, 16);

/** 最後一欄是樣本的說明，同一個版本有兩種樣本時才寫。 */
const FROZEN: [ContractType, ContractFields, number, { online: string; paper: string }, string?][] = [
  ['sublease', SUBLEASE_FIELDS_V3, 1, { online: '943a0b1c339d6f86', paper: '943a0b1c339d6f86' }],
  ['sublease', SUBLEASE_FIELDS_V3, 2, { online: '43aa706f5420c81a', paper: '43aa706f5420c81a' }],
  ['sublease', SUBLEASE_FIELDS_V3, 3, { online: 'b83e5c7aabd6db00', paper: 'b83e5c7aabd6db00' }],
  ['sublease', SUBLEASE_V5, 5, { online: '3f20ec860e48c836', paper: 'b66952b403b35aa2' }],
  ['master_lease', MASTER, 1, { online: 'fae2905b3052385f', paper: 'fae2905b3052385f' }],
  ['master_lease', MASTER, 2, { online: 'e606d7f59ee4063b', paper: 'e606d7f59ee4063b' }],
  ['master_lease', MASTER, 3, { online: 'fae2905b3052385f', paper: 'fae2905b3052385f' }],
  ['master_lease', MASTER_ANNEXED, 4, { online: '2b1da467a66f219a', paper: '2ac9cc0626628341' }],
  ['master_lease', MASTER_ANNEXED, 5, { online: '94c2b416db3f6987', paper: 'bfc96069d34e64b1' }],
  ['master_lease', MASTER_V6, 6, { online: '1cb47afb872da14e', paper: '6622248e274e1226' }],
  ['lease', LEASE, 2, { online: '085b38555250b54a', paper: '085b38555250b54a' }],
  ['lease', LEASE, 3, { online: 'b575fd461337e894', paper: 'b575fd461337e894' }],
  ['lease', LEASE, 4, { online: 'b575fd461337e894', paper: 'b575fd461337e894' }],
  ['lease', LEASE, 5, { online: '785c9a2858221559', paper: '785c9a2858221559' }],
  ['lease', LEASE, 6, { online: 'f0b5ee962394e8ef', paper: 'f0b5ee962394e8ef' }],
  ['lease', LEASE_V7, 7, { online: 'b9c557e0dc9b3c6a', paper: '8e0ddf6d7757743a' }],
  ['lease', LEASE_SHARED, 4, { online: '48997f22c38c0a23', paper: '48997f22c38c0a23' }, '應有部分二分之一'],
  ['lease', LEASE_SHARED, 5, { online: '7c79b110ba6ff2b5', paper: '7c79b110ba6ff2b5' }, '應有部分二分之一'],
  ['lease', LEASE_SHARED, 6, { online: '836c2b6ac05d5066', paper: '836c2b6ac05d5066' }, '應有部分二分之一'],
  ['lease', { ...LEASE_V7, rightsScope: HALF_SHARE }, 7, { online: '5e774b36f4d1e660', paper: '02d2cd3123477c4a' }, '應有部分二分之一'],
  ['management', NOTICE_FIELDS, 1, { online: '2849a538f5a0a7af', paper: '2849a538f5a0a7af' }],
  ['management', NOTICE_FIELDS, 2, { online: 'be2d1e052f61e294', paper: 'be2d1e052f61e294' }],
  ['management', NOTICE_FIELDS, 3, { online: 'b16cd980165c4f0c', paper: 'b16cd980165c4f0c' }],
  ['management', NOTICE_FIELDS, 4, { online: '89c050bde0eeacdf', paper: '89c050bde0eeacdf' }],
  ['management', NOTICE_FIELDS_V5, 5, { online: 'de0c3defb1e29df8', paper: 'de0c3defb1e29df8' }],
  ['management', NOTICE_FIELDS_V5, 6, { online: 'de0c3defb1e29df8', paper: 'de0c3defb1e29df8' }],
  ['management', MANAGEMENT_NOT_CHOSEN, 6, { online: 'be4ce8a28e7b41f6', paper: 'be4ce8a28e7b41f6' }, '委託人還沒選電子通知'],
  ['management', NOTICE_FIELDS_CO_OWNED, 3, { online: '8a13e0d8e37c00bc', paper: '8a13e0d8e37c00bc' }, '應有部分二分之一'],
  ['letting_mandate', { ...LETTING, extra: '' }, 1, { online: 'd2d23a1c3f014488', paper: 'daadb93523645483' }],
];

describe('已登錄的範本版本內容與版面不變', () => {
  it.each(FROZEN.map(([type, base, version, expected, sample]) => [`${type} v${version}${sample ? `（${sample}）` : ''}`, type, { ...base, templateVersion: version } as ContractFields, expected] as const))('%s', async (_name, type, fields, expected) => {
    const actual = { online: fingerprint(await itemsOf(type, fields, 'online')), paper: fingerprint(await itemsOf(type, fields, 'paper')) };
    expect(actual).toEqual(expected);
  });

  it('轉租 v4：逐字位置和加入 v5 之前一致；紙本只有附件一的簽章日期不同', async () => {
    expect(await itemsOf('sublease', SUBLEASE_FIELDS_V4, 'online')).toEqual(goldenSubleaseV4);
    const paper = goldenSubleaseV4.map((page) => page.map((item) => (item.str === '簽章日期：以電子簽署完成日為準' ? { ...item, str: '簽章日期：＿年＿月＿日' } : item)));
    expect(await itemsOf('sublease', SUBLEASE_FIELDS_V4, 'paper')).toEqual(paper);
  });
});
