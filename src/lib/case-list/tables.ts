import type { ListColumn, ListTableData, ListTableRow } from '@/components/reui/templates/list-table';
import { SPINE_STEP_LABELS } from '@/lib/case-model/labels';
import { SPINE_STEPS, type CaseKind, type CaseState } from '@/lib/case-model';
import { NAV_LABEL } from '@/lib/nav/labels';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import { CASE_STATUS_CLASS, CASE_STATUS_CLASS_LABEL, type CaseListRow } from './row';
import { prerequisiteText } from '../labels/prerequisite-labels';

// 案件列表的表格資料（#1222 的原型，#1392 串接）：正式頁（components/case-list/CaseListPage.tsx）與原型（lib/design-system/prototype-cases.ts）用同一份，
// 只差每一列連到哪裡（hrefOf）。欄位、檢視、篩選、搜尋與排序照使用者 2026-12-24 認可的原型（ADR-0119 決議 8，docs/ui/list-spec.md 的「案件列表」）。
// 種類、狀態、步驟的名稱取自系統現有的定義，不另寫。
// 原型沒有「文件狀態」與「租期」篩選，正式頁照原型拿掉（#1392 的留言）；找快到期的租約用迄日排序。

/** 頁首的標題與一行說明。 */
export const CASE_LIST_HEADING = { title: NAV_LABEL.cases, description: '每件案件進行到哪一步，被什麼擋住，在這裡一次看完。' } as const;

/** 讀取失敗時的原因。 */
export const CASE_LIST_ERROR_TEXT = '案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。';

const caseLabel = (state: CaseState) => statusPresentation('case', state).label;
const STATES = statusValues('case') as readonly CaseState[];
const KINDS = statusValues('caseKind') as readonly CaseKind[];

const COLUMNS: readonly ListColumn[] = [
  { key: 'title', label: '物件', kind: 'title' },
  { key: 'kind', label: '案件種類', kind: 'text' },
  { key: 'state', label: '狀態', kind: 'status', order: STATES.map(caseLabel) },
  { key: 'progress', label: '到簽約的進度', kind: 'text' },
  { key: 'host', label: '主辦', kind: 'text', hidden: true },
  { key: 'termEnd', label: '迄日', kind: 'date', hidden: true },
];

const stepText = (row: CaseListRow) => (row.blockedBy.length > 0 ? prerequisiteText(row.blockedBy, row.endedPrerequisites) : SPINE_STEP_LABELS[row.step]);

/** 步驟欄照底層的步驟排序：被擋住的列寫「等…生效」，和它底層的步驟排在同一個位置。 */
function columnsOf(rows: readonly CaseListRow[]): ListColumn[] {
  const order = SPINE_STEPS.map((step) => [SPINE_STEP_LABELS[step], ...new Set(rows.filter((r) => r.step === step && r.blockedBy.length > 0).map(stepText))]);
  return [...COLUMNS.slice(0, 3), { key: 'step', label: '步驟', kind: 'text', order }, ...COLUMNS.slice(3)];
}

const tableRow = (row: CaseListRow, hrefOf: (id: string) => string): ListTableRow => ({
  id: row.id,
  href: hrefOf(row.id),
  values: {
    title: row.title,
    kind: statusPresentation('caseKind', row.kind).label,
    state: statusPresentation('case', row.state),
    step: stepText(row),
    progress: row.progress.total > 0 ? `簽約 ${row.progress.done}/${row.progress.total}` : undefined,
    host: row.host,
    termEnd: row.termEnd ?? undefined,
    keywords: row.keywords,
  },
});

/** 三個檢視：進行中（未開始加進行中，預設）、全部、已結束。hrefOf 是一列連到的網址（正式頁是案件詳情）。 */
export function caseTables(cases: readonly CaseListRow[], hrefOf: (id: string) => string): ListTableData[] {
  const table = (id: string, label: string, emptyText: string, keep: (row: CaseListRow) => boolean): ListTableData => {
    const rows = cases.filter(keep);
    const kept = STATES.filter((state) => keep({ statusClass: CASE_STATUS_CLASS[state] } as CaseListRow));
    return {
      id,
      label,
      columns: columnsOf(rows),
      rows: rows.map((row) => tableRow(row, hrefOf)),
      facets: [
        { key: 'state', label: '狀態', options: kept.map(caseLabel) },
        { key: 'kind', label: '案件種類', options: KINDS.map((kind) => statusPresentation('caseKind', kind).label) },
        { key: 'host', label: '主辦', options: [...new Set(rows.map((row) => row.host))] },
      ],
      search: { label: '搜尋物件、案件種類或當事人', placeholder: '物件或當事人', keys: ['title', 'keywords'] },
      emptyText,
      noMatchText: '找不到符合的案件。換個關鍵字，或清除篩選。',
      hiddenUnit: '件',
      sort: { key: 'termEnd', direction: 'asc' },
    };
  };
  return [
    table('active', CASE_STATUS_CLASS_LABEL.in_progress, '沒有進行中的案件。按「新增案件」建立第一件。', (row) => row.statusClass !== 'ended'),
    table('all', '全部', '還沒有案件。按「新增案件」建立第一件。', () => true),
    table('ended', CASE_STATUS_CLASS_LABEL.ended, '還沒有結束的案件。', (row) => row.statusClass === 'ended'),
  ];
}
