import type { CaseListRow } from '@/lib/case-list/row';

// 案件列表元件測試用的資料（#986）：測試自己的資料，不依賴示範資料或資料庫。
// 資料庫的列怎麼組出來，在 src/lib/case-list/db-row.test.ts 檢查。

/** 一列：預設是租賃案件、簽署中、進度 1/2。 */
export function caseRow(over: Partial<CaseListRow> = {}): CaseListRow {
  return {
    id: 'C-SIGNING',
    title: '臺北市測試區測試路 1 號 4 樓，0002 套房',
    property: '臺北市測試區測試路 1 號 4 樓',
    kind: 'lease',
    state: 'signing',
    statusClass: 'in_progress',
    step: 'signing',
    blockedBy: [],
    progress: { done: 1, total: 2 },
    host: '甲管理公司',
    termStart: '2026-12-20',
    termEnd: '2027-12-19',
    documentStates: ['completed', 'signing'],
    keywords: '租賃案件 許志偉',
    facts: [
      { label: '主辦', value: '甲管理公司' },
      { label: '承租人', value: '許志偉' },
      { label: '期間', value: '2026-12-20 至 2027-12-19' },
      { label: '建立日期', value: '2026-11-20' },
    ],
    documents: [
      { title: '共有人同意書', status: 'done', required: true },
      { title: '住宅租賃契約書', status: 'signing', required: true },
    ],
    ...over,
  };
}

/** 一個帳號的案件：委託管理、租賃（簽署中、生效中）與一件已放棄。 */
export const CASE_ROWS: readonly CaseListRow[] = [
  caseRow(),
  caseRow({ id: 'C-MGMT', title: '臺北市測試區測試路 1 號 4 樓', kind: 'management', state: 'active', statusClass: 'in_progress', step: 'ongoing', progress: { done: 2, total: 2 }, documentStates: ['completed'], keywords: '委託管理案件 王出租' }),
  caseRow({ id: 'C-ACTIVE', title: '新北市測試區測試路 2 號', kind: 'lease', state: 'active', statusClass: 'in_progress', step: 'ongoing', progress: { done: 3, total: 3 }, documentStates: ['completed'] }),
  caseRow({ id: 'C-ABORTED', title: '臺北市測試區測試路 3 號 7 樓', kind: 'lease', state: 'aborted', statusClass: 'ended', step: 'ended', progress: { done: 0, total: 0 }, documentStates: [], termStart: null, termEnd: null }),
];
