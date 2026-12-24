import type { ContractDocView } from '@/lib/contract-doc/view';

// 文件頁元件測試用的資料（#986）：測試自己的資料，不依賴示範資料或資料庫。
// 形狀與正式畫面相同（ContractDocView）。資料庫版的推導在 src/lib/contract-doc/derive.test.ts 與 load.test.ts 檢查。

export const CONTRACT_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
export const CASE_ID = '01JABCDEFGHJKMNPQRSTVWCASE';

/** 簽署中的住宅租賃契約書：出租人已簽，輪到承租人，執業人員還沒輪到。沒有操作。 */
export function contractDoc(over: Partial<ContractDocView> = {}): ContractDocView {
  return {
    id: CONTRACT_ID,
    caseId: CASE_ID,
    caseTitle: '臺北市測試區測試路 1 號 4 樓',
    caseKind: 'lease',
    caseName: '租賃案件',
    documentName: '住宅租賃契約書',
    statusLabel: '待承租人簽',
    host: '甲管理公司',
    nextStep: { headline: '等承租人簽署', owner: '許志偉', tone: 'progress' },
    parties: [
      { relation: 'lessor', title: '出租人', names: ['陳大明'], note: null },
      { relation: 'lessee', title: '承租人', names: ['許志偉'], note: null },
    ],
    signing: [
      { order: 1, role: '出租人', name: '陳大明', note: null, status: 'signed', statusLabel: '已簽署', signedOn: '2026-12-15' },
      { order: 2, role: '承租人', name: '許志偉', note: '負責人：許志偉；第一份合約租金打錯成 15,000，改過後重新送簽', status: 'current', statusLabel: '輪到簽署', signedOn: null },
      { order: 3, role: '執業人員', name: '王經理', note: null, status: 'waiting', statusLabel: '等待中', signedOn: null },
    ],
    facts: [
      { label: '狀態', value: '待承租人簽' },
      { label: '案件種類', value: '租賃案件' },
      { label: '主辦', value: '甲管理公司' },
      { label: '月租金', value: '11,500 元' },
      { label: '押金', value: '23,000 元' },
      { label: '租期', value: '2026-12-20 至 2027-12-19' },
      { label: '入住點交', value: '尚未點交' },
    ],
    equipment: null,
    targets: null,
    conditionReport: null,
    listing: null,
    listingId: null,
    listingPublished: false,
    derivedFrom: null,
    linkedDocuments: [],
    history: [{ on: '2026-12-01', label: '建立合約' }],
    signingRecord: { downloadable: false, label: '簽署完成後才有簽署紀錄檔' },
    actions: [],
    currentSigner: null,
    contractDate: null,
    ...over,
  };
}

/** 包租契約書：乙方是主辦組織，有附件一與附件三。 */
export const masterLeaseDoc = (over: Partial<ContractDocView> = {}): ContractDocView =>
  contractDoc({
    caseKind: 'master_lease',
    caseName: '包租案件',
    documentName: '住宅包租契約書',
    parties: [
      { relation: 'lessor', title: '出租人', names: ['好居投資股份有限公司'], note: '由代表人簽署' },
      { relation: 'lessee', title: '承租人', names: ['乙包租公司'], note: null },
    ],
    host: '乙包租公司',
    ...over,
  });

export const ANNEX_LINKS: NonNullable<ContractDocView['attachments']> = [
  { kind: 'condition', label: '附件一　租賃標的現況確認書' },
  { kind: 'repair', label: '附件三　出租人負擔修繕費用之項目及範圍確認書' },
];
