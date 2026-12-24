import type { ListColumn, ListTableData, ListTableRow } from '@/components/reui/templates/list-table';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { CASE_STATUS_CLASS, CASE_STATUS_CLASS_LABEL, type CaseListRow } from '@/lib/case-list/row';
import { SPINE_STEP_LABELS } from '@/lib/case-model/labels';
import { SPINE_STEPS, type CaseKind, type CaseState, type SpineStep } from '@/lib/case-model';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { NAV_LABEL } from '@/lib/nav/labels';
import { statusPresentation, statusValues } from '@/lib/status-presentation';
import { demoShellView } from './demo-shell';
import { DEMO_STATES } from './demo-state';

// 案件列表的原型（#1222）：給使用者點著確認畫面與操作，資料全是假的，不讀資料庫。
// 依據：使用者 2026-12-23「你要做畫面先做 prototype 給我，我看好沒問題你再串接」。
// caseTables 吃的是案件列表現有的列（CaseListRow）；確認後串接時，把假資料換成資料庫的列，畫面不重做。
// 種類、狀態、步驟的名稱取自系統現有的定義，不另寫。

/** 原型的根目錄。正式頁的網址接在後面就是它在原型裡的位置（例如 /properties/new）。 */
export const PROTOTYPES_HREF = `${DESIGN_SYSTEM_HREF}/prototypes`;
/** 正式頁的網址在原型裡的位置。還沒做原型的頁，由 prototypes/[...path] 顯示寫明尚未製作的暫用頁。 */
export const prototypeHref = (officialHref: string) => `${PROTOTYPES_HREF}${officialHref.startsWith('/') ? '' : '/'}${officialHref}`;
export const CASES_PROTOTYPE_HREF = `${PROTOTYPES_HREF}/cases`;
export const NEW_CASE_ID = 'new';
const pageHref = (id: string) => `${CASES_PROTOTYPE_HREF}/${id}`;

/** step 與 blockedBy 是詳情推導步驟的輸入事實（還沒建立、還在填當事人、被前提擋住）；signed 是已簽完的到簽約文件份數，簽署中的案件至少還有一份在簽，所以小於要簽的份數。列表顯示的狀態、步驟、被擋住的前提與進度都由詳情推導（prototype-case-detail.ts 的 prototypeListRow），不直接用這裡的值。 */
type Fixture = readonly [title: string, kind: CaseKind, state: CaseState, step: SpineStep | { blockedBy: string }, signed: number, host: string, term: readonly [string, string] | null, parties: string];

const MANAGEMENT_CASE = statusPresentation('caseKind', 'management').label;
const MASTER_LEASE_CASE = statusPresentation('caseKind', 'master_lease').label;
const OURS = '安心租賃管理';
const OTHER = '大安包租代管';

const FIXTURES: readonly Fixture[] = [
  ['信義路三段 120 號 5 樓', 'lease', 'signing', 'signing', 0, OURS, ['2027-01-01', '2027-12-31'], '王小明 林志豪'],
  ['信義路三段 120 號 5 樓', 'management', 'active', 'ongoing', 2, OURS, ['2026-11-01', '2028-10-31'], '王小明'],
  ['民生東路二段 88 號 3 樓之 2', 'master_lease', 'signing', 'signing', 1, OURS, ['2027-01-15', '2030-01-14'], '陳美玲'],
  ['民生東路二段 88 號 3 樓之 2，A 房', 'sublease', 'draft', { blockedBy: MASTER_LEASE_CASE }, 0, OURS, null, '許雅婷'],
  ['中山北路一段 33 號 7 樓', 'management', 'signing', 'signing', 0, OURS, ['2027-01-01', '2028-12-31'], '張家豪'],
  ['中山北路一段 33 號 7 樓', 'lease', 'draft', { blockedBy: MANAGEMENT_CASE }, 1, OURS, null, '張家豪 吳佩珊'],
  ['新北市板橋區文化路一段 188 巷 25 弄 7 號 12 樓之 3', 'lease', 'active', 'ongoing', 2, OURS, ['2026-03-01', '2027-02-28'], '歐陽志明 周怡君'],
  ['南京東路五段 250 號 9 樓', 'letting_mandate', 'active', 'ongoing', 2, OURS, ['2026-10-01', '2027-03-31'], '林淑芬'],
  ['南京東路五段 250 號 9 樓', 'lease', 'draft', 'parties', 0, OURS, null, '林淑芬'],
  ['忠孝東路四段 216 號 6 樓', 'lease', 'move_out', 'ongoing', 2, OURS, ['2026-01-01', '2026-12-31'], '黃國華 許志偉'],
  ['桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（含地下二層平面車位編號 137）', 'lease', 'signing', 'signing', 0, OURS, ['2027-02-01', '2028-01-31'], '黃國華 蔡宜庭'],
  ['和平東路二段 96 號 4 樓', 'lease', 'settling', 'ongoing', 2, OURS, ['2025-12-16', '2026-12-15'], '吳佩珊 游智翔'],
  ['新竹市東區光復路二段 101 號 11 樓', 'management', 'draft', 'documents', 1, OURS, ['2027-01-01', '2028-12-31'], '劉建良'],
  ['羅斯福路三段 128 號 2 樓，雅房 1', 'sublease', 'active', 'ongoing', 3, OURS, ['2026-07-01', '2027-06-30'], '莊凱文'],
  ['羅斯福路三段 128 號 2 樓，雅房 2', 'sublease', 'active', 'ongoing', 3, OURS, ['2026-08-01', '2027-07-31'], '江承恩'],
  ['羅斯福路三段 128 號 2 樓', 'master_lease', 'active', 'ongoing', 3, OURS, ['2026-05-01', '2029-04-30'], '鄭淑惠'],
  ['敦化南路二段 65 號 13 樓', 'lease', 'active', 'ongoing', 2, OTHER, ['2026-01-05', '2028-01-04'], '洪俊宏'],
  ['新北市中和區景平路 420 號 5 樓', 'lease', 'active', 'ongoing', 2, OTHER, ['2026-04-10', '2027-04-09'], '羅婉瑜'],
  ['內湖路一段 285 號 5 樓', 'management', 'active', 'ongoing', 2, OTHER, ['2025-09-01', '2027-08-31'], '莊凱文'],
  ['林森北路 380 號 12 樓', 'lease', 'draft', 'create', 0, OURS, null, ''],
  ['高雄市左營區博愛二路 366 號 21 樓', 'lease', 'signing', 'signing', 1, OTHER, ['2027-01-20', '2028-01-19'], '潘子軒'],
  ['新北市新店區北新路三段 88 號 9 樓', 'lease', 'active', 'ongoing', 2, OURS, ['2026-06-15', '2027-06-14'], '游智翔'],
  ['臺中市西屯區市政路 500 號 18 樓', 'letting_mandate', 'draft', 'documents', 0, OURS, null, '溫思妤'],
  ['仁愛路四段 300 號 8 樓', 'lease', 'active', 'ongoing', 2, OURS, ['2026-09-01', '2027-08-31'], '方文彬 何雅雯'],
  ['仁愛路四段 300 號 8 樓', 'lease', 'closed', 'ended', 2, OURS, ['2025-08-01', '2026-07-31'], '方文彬 簡志明'],
  ['松江路 77 號 6 樓', 'management', 'terminated', 'ended', 2, OURS, ['2025-01-01', '2026-12-31'], '鍾美雲'],
  ['復興南路一段 219 號 10 樓', 'lease', 'aborted', 'ended', 0, OURS, null, '賴冠宇'],
  ['基隆路二段 13 號 4 樓', 'letting_mandate', 'expired', 'ended', 2, OURS, ['2026-01-01', '2026-06-30'], '沈佳穎'],
  ['新生南路三段 56 號 3 樓', 'lease', 'closed', 'ended', 2, OTHER, ['2025-05-01', '2026-04-30'], '戴志遠'],
];

/** 假資料，形狀和案件列表的正式資料相同。 */
export const PROTOTYPE_CASES: readonly CaseListRow[] = FIXTURES.map(([title, kind, state, step, , host, term, parties], i) => ({
  id: `case-${i + 1}`,
  title,
  property: title.split('，')[0],
  kind,
  state,
  statusClass: CASE_STATUS_CLASS[state],
  step: typeof step === 'string' ? step : 'documents',
  blockedBy: typeof step === 'string' ? [] : [step.blockedBy],
  // 步驟、被擋住的前提與進度由詳情推導後填入（prototypeListRow）；這裡的值只是詳情的輸入事實
  progress: { done: 0, total: 0 },
  host,
  termStart: term?.[0] ?? null,
  termEnd: term?.[1] ?? null,
  documentStates: [],
  keywords: `${statusPresentation('caseKind', kind).label} ${parties}`,
  facts: [],
  documents: [],
}));

/** 每一件已簽完的到簽約文件份數（詳情推導文件項目用）。 */
export const SIGNED_DOCUMENTS: ReadonlyMap<string, number> = new Map(FIXTURES.map((fixture, i) => [`case-${i + 1}`, fixture[4]]));

/** 資料很多、地址很長：200 件，每一件的名稱都超過一欄的寬度。 */
export const longCases = (): CaseListRow[] =>
  Array.from({ length: 200 }, (_, i) => {
    const row = PROTOTYPE_CASES[i % PROTOTYPE_CASES.length];
    return { ...row, id: `long-${i + 1}`, title: `桃園市中壢區中央西路二段 30 巷 12 弄 ${i + 1} 號 15 樓之 10（含地下二層平面車位編號 ${i + 101} 與屋頂儲藏室）`, host: `${row.host}股份有限公司桃園中壢服務中心` };
  });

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

const stepText = (row: CaseListRow) => (row.blockedBy.length > 0 ? `等${row.blockedBy.join('、')}生效` : SPINE_STEP_LABELS[row.step]);

/**
 * 步驟欄照底層的步驟排序，和正式的案件列表相同（components/case-list/CaseListNext.tsx 的 SPINE_STEPS.indexOf）：
 * 被擋住的列寫「等…生效」，和它底層的步驟排在同一個位置。
 */
function columnsOf(rows: readonly CaseListRow[]): ListColumn[] {
  const order = SPINE_STEPS.map((step) => [SPINE_STEP_LABELS[step], ...new Set(rows.filter((r) => r.step === step && r.blockedBy.length > 0).map(stepText))]);
  return [...COLUMNS.slice(0, 3), { key: 'step', label: '步驟', kind: 'text', order }, ...COLUMNS.slice(3)];
}

const tableRow = (row: CaseListRow): ListTableRow => ({
  id: row.id,
  href: pageHref(row.id),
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

/** 三個檢視：進行中（未開始加進行中，預設）、全部、已結束。 */
export function caseTables(cases: readonly CaseListRow[]): ListTableData[] {
  const table = (id: string, label: string, emptyText: string, keep: (row: CaseListRow) => boolean): ListTableData => {
    const rows = cases.filter(keep);
    const kept = STATES.filter((state) => keep({ statusClass: CASE_STATUS_CLASS[state] } as CaseListRow));
    return {
      id,
      label,
      columns: columnsOf(rows),
      rows: rows.map(tableRow),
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

/** 原型可以切換的狀況。 */
const SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'empty', label: '沒有資料' },
  { id: 'long', label: '資料很多' },
  { id: 'loading', label: '載入中' },
  { id: 'error', label: '載入失敗' },
] as const;
type Situation = (typeof SITUATIONS)[number]['id'];
export const PROTOTYPE_SITUATIONS: readonly Situation[] = SITUATIONS.map((s) => s.id);

const situationHref = (id: Situation) => (id === 'normal' ? CASES_PROTOTYPE_HREF : `${CASES_PROTOTYPE_HREF}?state=${id}`);

/** 側欄選到的項目（預設是「案件」）連到原型自己，不跳到正式頁。 */
export function prototypeShell(selected = 'cases') {
  const preview = { ...demoShellView().previews[0], selected };
  const href = (item: { href?: string }) => (selected === 'cases' ? CASES_PROTOTYPE_HREF : prototypeHref(item.href ?? ''));
  const groups = preview.menu.groups.map((group) => ({ ...group, items: group.items.map((item) => (item.key === selected ? { ...item, href: href(item) } : item)) }));
  return { ...preview, menu: { ...preview.menu, groups } };
}

export const PROTOTYPE_MARK = { title: '原型，假資料', note: '這一頁給你確認畫面與操作。內容都是假的，操作不會存檔。' };

/** 「新增案件」對話框的狀況（prototype-case-create.ts 的 CREATE_CASE_SITUATIONS）。這個檔不匯入那個模組，免得兩個模組互相匯入。 */
const CREATE_SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'invalid', label: '欄位錯誤' },
  { id: 'submitting', label: '送出中' },
  { id: 'failed', label: '送出失敗' },
  { id: 'forbidden', label: '沒有權限' },
] as const;
const NEW_CASE_HREF = pageHref(NEW_CASE_ID);

/**
 * 案件列表的原型。listRow 把一列換成要顯示的列：進度與狀態取自那一件的詳情（prototype-case-detail.ts 的 prototypeListRow），
 * 列表與詳情才是同一個來源。這個檔不匯入詳情的模組，免得兩個模組互相匯入。
 * creating 是「新增案件」對話框打開時的狀況（/cases/new?state=…）；對話框沒打開時是 undefined。
 */
export function casesPrototype(param: string | string[] | undefined, listRow: (row: CaseListRow) => CaseListRow, creating?: string | string[]): PrototypeTemplateProps {
  const current: Situation = SITUATIONS.find((s) => s.id === param)?.id ?? 'normal';
  const state = DEMO_STATES.find((s) => s === current);
  const cases = (current === 'long' ? longCases() : state ? [] : PROTOTYPE_CASES).map(listRow);
  const createCurrent = creating === undefined ? '' : (CREATE_SITUATIONS.find((s) => s.id === creating)?.id ?? 'normal');
  return {
    title: NAV_LABEL.cases,
    description: '每件案件進行到哪一步，被什麼擋住，在這裡一次看完。',
    mark: PROTOTYPE_MARK,
    shell: prototypeShell(),
    situations: [
      { label: '切換要看的狀況', current, options: SITUATIONS.map((s) => ({ ...s, href: situationHref(s.id) })) },
      { label: '切換新增案件的狀況', current: createCurrent, options: CREATE_SITUATIONS.map((s) => ({ ...s, href: s.id === 'normal' ? NEW_CASE_HREF : `${NEW_CASE_HREF}?state=${s.id}` })) },
    ],
    list: {
      tables: caseTables(cases),
      action: { label: '新增案件', href: NEW_CASE_HREF },
      status: state === 'loading' ? { kind: 'loading' } : state === 'error' ? { kind: 'error', text: '案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry: { label: '重新載入', href: CASES_PROTOTYPE_HREF } } : undefined,
    },
  };
}
