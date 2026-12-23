import type { ListTemplateProps } from '@/components/reui/templates/ListTemplate';
import type { ListColumn, ListTableData, ListTableRow } from '@/components/reui/templates/list-table';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import { isSigningStatus, type ContractStatus } from '@/lib/types';
import { COMPOSITION_CRUMB } from './demo-shell';
import { demoStateOf } from './demo-state';

// 資料列表的示範資料（#1222）：租賃管理業者的合約與應收款項。固定的內容與日期，不讀資料庫。
// 版型示範（templates/list 的 ReUI 版）與應用組合（compositions/list）用同一份。狀態的名稱與顏色取自狀態呈現表，不另寫。

export const LIST_COMPOSITION_HREF = `${DESIGN_SYSTEM_HREF}/compositions/list`;
const DETAIL_HREF = `${DESIGN_SYSTEM_HREF}/templates/info`;

const LEASE = '租賃合約';
const MANAGEMENT = '委託管理合約';
const MASTER = '包租合約';
const SUBLEASE = '轉租合約';
const ENTRUSTED = '委託租賃合約';

type Contract = readonly [title: string, type: string, party: string, status: ContractStatus, wait: number | undefined, rent: number, updatedOn: string];

// 由新到舊
const CONTRACTS: readonly Contract[] = [
  ['信義路三段 120 號 5 樓', LEASE, '屋主 王小明', 'awaiting_tenant', 2, 25000, '2026-12-19'],
  ['民生東路二段 88 號 3 樓之 2', MASTER, '屋主 陳美玲', 'awaiting_landlord', 6, 32000, '2026-12-18'],
  ['中山北路一段 33 號 7 樓', MANAGEMENT, '屋主 張家豪', 'completed', undefined, 28500, '2026-12-17'],
  ['新北市板橋區文化路一段 188 巷 25 弄 7 號 12 樓之 3', SUBLEASE, '承租人 歐陽志明', 'draft', undefined, 21000, '2026-12-16'],
  ['南京東路五段 250 號 9 樓', LEASE, '屋主 林淑芬', 'declined', undefined, 36000, '2026-12-15'],
  ['忠孝東路四段 216 號 6 樓', LEASE, '承租人 許雅婷', 'awaiting_practitioner', 1, 42000, '2026-12-15'],
  ['桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（含地下二層平面車位編號 137）', LEASE, '屋主 黃國華', 'awaiting_landlord', 12, 18500, '2026-12-14'],
  ['和平東路二段 96 號 4 樓', ENTRUSTED, '屋主 吳佩珊', 'completed', undefined, 30000, '2026-12-12'],
  ['新竹市東區光復路二段 101 號 11 樓', MANAGEMENT, '屋主 劉建良', 'voided', undefined, 24000, '2026-12-11'],
  ['羅斯福路三段 128 號 2 樓', SUBLEASE, '承租人 蔡宜庭', 'completed', undefined, 19800, '2026-12-10'],
  ['基隆路一段 180 號 8 樓', LEASE, '屋主 鄭文傑', 'draft', undefined, 27000, '2026-12-09'],
  ['松江路 77 號 10 樓', MASTER, '屋主 謝佳穎', 'awaiting_tenant', 4, 55000, '2026-12-08'],
  ['敦化南路二段 65 號 13 樓', LEASE, '承租人 洪俊宏', 'completed', undefined, 88000, '2026-12-05'],
  ['新北市中和區景平路 420 號 5 樓', LEASE, '屋主 郭怡君', 'completed', undefined, 16500, '2026-12-03'],
  ['台中市西屯區市政路 500 號 18 樓', MANAGEMENT, '屋主 邱志偉', 'awaiting_practitioner', 8, 38000, '2026-12-02'],
  ['建國北路二段 145 號 3 樓', LEASE, '承租人 曾雅雯', 'completed', undefined, 23500, '2026-11-28'],
  ['八德路四段 311 號 7 樓', ENTRUSTED, '屋主 廖明哲', 'draft', undefined, 26000, '2026-11-26'],
  ['新北市新店區北新路三段 88 號 9 樓', LEASE, '屋主 賴淑惠', 'completed', undefined, 20500, '2026-11-24'],
  ['延平北路三段 52 號 4 樓', LEASE, '承租人 周柏翰', 'voided', undefined, 17000, '2026-11-20'],
  ['台南市東區中華東路三段 332 號 6 樓', SUBLEASE, '承租人 徐心怡', 'completed', undefined, 14800, '2026-11-18'],
  ['內湖路一段 285 號 5 樓', LEASE, '屋主 蘇冠宇', 'completed', undefined, 33000, '2026-11-14'],
  ['承德路六段 120 號 2 樓', MASTER, '屋主 葉美惠', 'declined', undefined, 29000, '2026-11-11'],
  ['高雄市左營區博愛二路 366 號 21 樓', LEASE, '承租人 潘子軒', 'completed', undefined, 22000, '2026-11-07'],
  ['木柵路二段 109 號 3 樓', MANAGEMENT, '屋主 簡麗華', 'completed', undefined, 18000, '2026-11-03'],
  ['林森北路 380 號 12 樓', LEASE, '承租人 江承恩', 'completed', undefined, 31500, '2026-10-30'],
  ['新北市三重區重新路四段 97 號 8 樓', LEASE, '屋主 范秀英', 'draft', undefined, 15800, '2026-10-27'],
];

const unique = (labels: readonly string[]) => [...new Set(labels)];
const CONTRACT_STATUS_ORDER = unique(statusValues('contract').map((s) => statusPresentation('contract', s).label));

const TITLE: ListColumn = { key: 'title', label: '物件', kind: 'title' };
const RENT: ListColumn = { key: 'rent', label: '月租金', kind: 'amount' };
const CONTRACT_COLUMNS: readonly ListColumn[] = [
  TITLE,
  { key: 'type', label: '合約類型', kind: 'text' },
  { key: 'party', label: '對象', kind: 'text' },
  { key: 'status', label: '狀態', kind: 'status', order: CONTRACT_STATUS_ORDER },
  { key: 'wait', label: '等待', kind: 'days', warnFrom: 5 },
  { key: 'updatedOn', label: '更新日期', kind: 'date' },
];

const contractRow = ([title, type, party, status, wait, rent, updatedOn]: Contract, i: number): ListTableRow => ({
  id: `contract-${i + 1}`,
  href: DETAIL_HREF,
  values: { title, type, party, status: statusPresentation('contract', status), wait, rent, updatedOn },
});

const NO_CONTRACT = '還沒有合約。物件通過審核後，就能建立第一份合約。';

const contractTable = (id: string, label: string, rows: readonly ListTableRow[], emptyText: string, columns = CONTRACT_COLUMNS): ListTableData => ({
  id,
  label,
  columns,
  rows,
  facets: [
    { key: 'status', label: '狀態', options: CONTRACT_STATUS_ORDER },
    { key: 'type', label: '合約類型', options: [LEASE, MANAGEMENT, MASTER, SUBLEASE, ENTRUSTED] },
  ],
  search: { label: '搜尋物件或對象', placeholder: '物件或對象', keys: ['title', 'party'] },
  emptyText,
  noMatchText: '找不到符合的合約。換個關鍵字，或清除篩選。',
  sort: { key: 'updatedOn', direction: 'desc' },
});

/** 版型示範的三個檢視分頁：全部、簽署中、待審核（沒有資料）。 */
export function contractTables(): ListTableData[] {
  const rows = CONTRACTS.map(contractRow);
  return [
    contractTable('all', '全部', rows, NO_CONTRACT),
    contractTable('signing', '簽署中', rows.filter((_, i) => isSigningStatus(CONTRACTS[i][3])), '沒有等待簽署的合約。到草稿選一份合約送簽。'),
    contractTable('review', '待審核', [], '沒有等待審核的合約。草稿填完並送審後，再回來審核。'),
  ];
}

// ---- 應收款項：10 份合約，各 20 期 ----

type PeriodState = 'unpaid' | 'partial' | 'paid' | 'overdue' | 'cancelled';
const PERIODS = 20;
/** 每一份：物件、承租人、每期金額、繳租日、第 1 期的年與月、和「已到期就是已入帳」不同的期別。 */
const LEASES: readonly (readonly [title: string, tenant: string, amount: number, payDay: string, year: number, month: number, exceptions: Readonly<Record<number, PeriodState>>])[] = [
  ['敦化南路二段 65 號 13 樓', '洪俊宏', 88000, '05', 2026, 1, { 12: 'overdue' }],
  ['新北市中和區景平路 420 號 5 樓', '羅婉瑜', 16500, '10', 2026, 2, { 10: 'partial', 11: 'overdue' }],
  ['建國北路二段 145 號 3 樓', '曾雅雯', 23500, '05', 2025, 12, {}],
  ['新北市新店區北新路三段 88 號 9 樓', '游智翔', 20500, '15', 2026, 3, { 10: 'partial' }],
  ['內湖路一段 285 號 5 樓', '莊凱文', 33000, '01', 2025, 11, { 19: 'cancelled', 20: 'cancelled' }],
  ['高雄市左營區博愛二路 366 號 21 樓', '潘子軒', 22000, '20', 2026, 1, { 11: 'overdue', 12: 'overdue' }],
  ['林森北路 380 號 12 樓', '江承恩', 31500, '05', 2026, 4, {}],
  ['羅斯福路三段 128 號 2 樓', '蔡宜庭', 19800, '10', 2025, 10, { 15: 'partial' }],
  ['台南市東區中華東路三段 332 號 6 樓', '徐心怡', 14800, '15', 2026, 2, {}],
  ['桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（含地下二層平面車位編號 137）', '溫思妤', 1185000, '25', 2025, 9, {}],
];
/** 示範的今天。固定，畫面才不會隨日期改變。 */
const TODAY = '2026-12-21';

// 要先處理的排前面
const PERIOD_ORDER = (['overdue', 'partial', 'unpaid', 'paid', 'cancelled'] as const).map((s) => statusPresentation('receivablePeriod', s).label);

const receivableRows = (): ListTableRow[] =>
  Array.from({ length: PERIODS }, (_, p) => p + 1).flatMap((period) =>
    LEASES.map(([title, tenant, amount, payDay, year, month, exceptions], i) => {
      const months = month - 1 + period - 1;
      const dueOn = [year + Math.floor(months / 12), String((months % 12) + 1).padStart(2, '0'), payDay].join('-');
      const state = exceptions[period] ?? (dueOn < TODAY ? 'paid' : 'unpaid');
      return { id: `period-${i + 1}-${period}`, href: DETAIL_HREF, values: { title, period: `第 ${period} 期`, tenant, status: statusPresentation('receivablePeriod', state), amount, dueOn } };
    }),
  );

const receivableTable = (rows: readonly ListTableRow[]): ListTableData => ({
  id: 'receivables',
  label: '應收款項',
  columns: [
    TITLE,
    { key: 'period', label: '期別', kind: 'text' },
    { key: 'tenant', label: '承租人', kind: 'text' },
    { key: 'status', label: '入帳狀態', kind: 'status', order: PERIOD_ORDER },
    { key: 'amount', label: '應收金額', kind: 'amount' },
    { key: 'dueOn', label: '到期日', kind: 'date' },
  ],
  rows,
  facets: [{ key: 'status', label: '入帳狀態', options: PERIOD_ORDER }],
  search: { label: '搜尋物件或承租人', placeholder: '物件或承租人', keys: ['title', 'tenant'] },
  emptyText: '還沒有應收款項。租賃合約簽完後，每一期的租金會列出來。',
  noMatchText: '找不到符合的應收款項。換個關鍵字，或清除篩選。',
  sort: { key: 'status', direction: 'asc' },
  // 同一個入帳狀態裡，到期日由早到晚（逾期的先看最久沒收到的）
  thenBy: { key: 'dueOn', direction: 'asc' },
});

/** 網址參數。重複的參數不認得。 */
export type DemoListParams = Readonly<Record<string, string | string[] | undefined>>;

/** 這一頁的網址，保留其他參數；值是 null 的拿掉。 */
function hrefWith(params: DemoListParams, change: Readonly<Record<string, string | null>>): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...params, ...change })) if (typeof value === 'string') next.set(key, value);
  const query = next.toString();
  return query ? `${LIST_COMPOSITION_HREF}?${query}` : LIST_COMPOSITION_HREF;
}

/** 表格上方的標題與一行說明（ReUI 版，照官方 Tasks 範例）。 */
export const LIST_HEADING = { title: '合約與應收款項', description: '查看每份合約簽到哪一步，以及哪些款項還沒入帳。' };

/** selectable：一律可勾選多筆，不看網址（ReUI 版照官方範例，每一列都有勾選框）。 */
export function demoListComposition({ params, selectable = false }: { params: DemoListParams; selectable?: boolean }): ListTemplateProps {
  const state = demoStateOf(params.state);
  const multi = selectable || params.select === 'multi';
  const empty = state === 'empty';
  const [updatedOn, ...rest] = [...CONTRACT_COLUMNS].reverse();
  // 應用組合的 ReUI 版（官方 dashboard-01 的資料表）預設只顯示放得下的欄位，其他從「顯示欄位」打開（#1222）。
  // 1280 寬時表格有 974px。每一列前後多了勾選框與「⋯」，欄位全開放不下，1280 與 1440 寬由渲染後量測把關。
  //   對象可以用搜尋找（搜尋框查物件與對象）。
  //   合約類型可以用篩選，等待天數只有簽署中的合約有值，這兩欄原本就不顯示。
  const columns = [...rest.reverse(), RENT, updatedOn].map((c) => (c.key === 'type' || c.key === 'wait' || c.key === 'party' ? { ...c, hidden: true } : c));
  // 應收款項拿掉期別：到期日已經寫出是哪一期
  const allReceivables = receivableTable(empty ? [] : receivableRows());
  const receivables = { ...allReceivables, columns: allReceivables.columns.map((c) => (c.key === 'period' ? { ...c, hidden: true } : c)) };
  return {
    title: '資料列表',
    crumb: COMPOSITION_CRUMB,
    action: { label: '建立合約', href: `${DETAIL_HREF}?mode=guided` },
    filterLabel: '搜尋與篩選',
    views: [],
    tables: [contractTable('contracts', '合約', empty ? [] : CONTRACTS.map(contractRow), NO_CONTRACT, columns), receivables],
    modes: {
      label: '勾選方式',
      options: [
        { label: '一般', href: hrefWith(params, { select: null }), current: !multi },
        { label: '可勾選多筆', href: hrefWith(params, { select: 'multi' }), current: multi },
      ],
    },
    selection: multi ? { actions: [{ id: 'download', label: '下載', doneText: '這是示範，沒有真的下載。' }, { id: 'assign', label: '指派執業人員', doneText: '這是示範，沒有真的指派。' }] } : undefined,
    status: state === 'loading' ? { kind: 'loading' } : state === 'error' ? { kind: 'error', text: '資料讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry: { label: '重新載入', href: hrefWith(params, { state: null }) } } : undefined,
  };
}
