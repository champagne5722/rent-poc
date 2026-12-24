import type { ListTableData } from '@/components/reui/templates/list-table';
import type { PrototypeTemplateProps } from '@/components/reui/templates/PrototypeTemplate';
import { CASE_STATUS_CLASS, type CaseListRow } from '@/lib/case-list/row';
import { CASE_LIST_ERROR_TEXT, CASE_LIST_HEADING, caseTables as sharedCaseTables } from '@/lib/case-list/tables';
import type { CaseKind, CaseState, SpineStep } from '@/lib/case-model';
import { adminMenuFor } from '@/lib/nav';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { statusPresentation } from '@/lib/status-presentation';
import { demoShellView } from './demo-shell';
import { DEMO_STATES } from './demo-state';
import { FORM_SITUATIONS, formSituationOf } from './prototype-form-situations';

// 案件列表的原型（#1222）：給使用者點著確認畫面與操作，資料全是假的，不讀資料庫。
// 依據：使用者 2026-12-23「你要做畫面先做 prototype 給我，我看好沒問題你再串接」。
// 表格資料和正式的案件列表同一份（lib/case-list/tables.ts 的 caseTables，#1392），這裡只有假資料、狀況與原型標示。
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
/**
 * 屋主自租的案件（#1468）：屋主自己主辦，沒有業者與執業人員。個人屋主的組織用稱呼命名（示範種子的做法）。
 * 這一件由屋主本人看：外框的組織、選單與左下角的帳號都是屋主（prototypeShell 的 viewer）。
 */
export const SELF_RENTAL_OWNER = '黃國華';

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
  ['桃園市中壢區中央西路二段 30 巷 12 弄 8 號 15 樓之 10（含地下二層平面車位編號 137）', 'lease', 'draft', 'documents', 0, SELF_RENTAL_OWNER, ['2027-02-01', '2028-01-31'], '黃國華 蔡宜庭'],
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
    return { ...row, id: `long-${i + 1}`, title: `桃園市中壢區中央西路二段 30 巷 12 弄 ${i + 1} 號 15 樓之 10（含地下二層平面車位編號 ${i + 101} 與屋頂儲藏室）`, host: `${row.host === SELF_RENTAL_OWNER ? OURS : row.host}股份有限公司桃園中壢服務中心` };
  });

/** 三個檢視：進行中（未開始加進行中，預設）、全部、已結束。和正式的案件列表同一份（lib/case-list/tables.ts），每一列留在原型裡。 */
export const caseTables = (cases: readonly CaseListRow[]): ListTableData[] => sharedCaseTables(cases, pageHref);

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

/** 誰在看原型：業者（預設，安心租賃管理的人）或自租的屋主本人。 */
export type PrototypeViewer = 'practice' | 'owner';
export const PROTOTYPE_VIEWERS: readonly PrototypeViewer[] = ['practice', 'owner'];
const VIEWER_LABELS: Record<PrototypeViewer, string> = { practice: `業者（${OURS}）`, owner: `自租的屋主（${SELF_RENTAL_OWNER}）` };
export const prototypeViewerOf = (param: string | string[] | undefined): PrototypeViewer => (param === 'owner' ? 'owner' : 'practice');
/** 一件案件由誰看：屋主自己主辦的案件是屋主，其餘是業者。 */
export const viewerOfCase = (caseId: string): PrototypeViewer => (PROTOTYPE_CASES.find((r) => r.id === caseId)?.host === SELF_RENTAL_OWNER ? 'owner' : 'practice');
/** 看的人自己的組織：主辦是它的案件，看的人是主辦；其餘是案件成員。 */
export const viewerOrg = (viewer: PrototypeViewer) => (viewer === 'owner' ? SELF_RENTAL_OWNER : OURS);

/** 案件列表原型的網址。屋主看的列表帶 viewer=owner。 */
export function casesPrototypeHref(viewer: PrototypeViewer = 'practice', query: Record<string, string> = {}, path = CASES_PROTOTYPE_HREF): string {
  const search = new URLSearchParams({ ...(viewer === 'owner' ? { viewer } : {}), ...query }).toString();
  return search ? `${path}?${search}` : path;
}

/**
 * 側欄選到的項目（預設是「案件」）連到原型自己，不跳到正式頁。
 * viewer 是 owner 時，組織、選單與左下角的帳號換成屋主本人，選單用屋主身分的選單（和「屋主看包租案件」原型同一個做法）。
 */
export function prototypeShell(selected = 'cases', viewer: PrototypeViewer = 'practice') {
  const base = demoShellView().previews[0];
  const seen = viewer === 'owner' ? { ...base, org: SELF_RENTAL_OWNER, menu: adminMenuFor('owner'), user: { name: SELF_RENTAL_OWNER, org: SELF_RENTAL_OWNER } } : base;
  const preview = { ...seen, selected };
  const href = (item: { href?: string }) => (selected === 'cases' ? casesPrototypeHref(viewer) : prototypeHref(item.href ?? ''));
  const groups = preview.menu.groups.map((group) => ({ ...group, items: group.items.map((item) => (item.key === selected ? { ...item, href: href(item) } : item)) }));
  return { ...preview, menu: { ...preview.menu, groups } };
}

export const PROTOTYPE_MARK = { title: '原型，假資料', note: '這一頁給你確認畫面與操作。內容都是假的，操作不會存檔。' };

const NEW_CASE_HREF = pageHref(NEW_CASE_ID);

/**
 * 案件列表的原型。listRow 把一列換成要顯示的列：進度與狀態取自那一件的詳情（prototype-case-detail.ts 的 prototypeListRow），
 * 列表與詳情才是同一個來源。這個檔不匯入詳情的模組，免得兩個模組互相匯入。
 * creating 是「新增案件」對話框打開時的狀況（/cases/new?state=…）；對話框沒打開時是 undefined。
 */
export function casesPrototype(param: string | string[] | undefined, listRow: (row: CaseListRow) => CaseListRow, creating?: string | string[], viewer: PrototypeViewer = 'practice'): PrototypeTemplateProps {
  // 屋主只有自己主辦的案件，「資料很多」的 200 件是業者的狀況，屋主的列表不列
  const offered = SITUATIONS.filter((s) => viewer === 'practice' || s.id !== 'long');
  const current: Situation = offered.find((s) => s.id === param)?.id ?? 'normal';
  const state = DEMO_STATES.find((s) => s === current);
  // 業者的列表沒有屋主自己主辦的案件；屋主的列表只有他主辦的案件
  const own = PROTOTYPE_CASES.filter((row) => (row.host === SELF_RENTAL_OWNER) === (viewer === 'owner'));
  const cases = (current === 'long' ? longCases() : state ? [] : own).map(listRow);
  const createCurrent = creating === undefined ? '' : (formSituationOf(creating));
  const stateQuery = (id: string) => (id === 'normal' ? {} : { state: id });
  return {
    title: CASE_LIST_HEADING.title,
    description: CASE_LIST_HEADING.description,
    mark: PROTOTYPE_MARK,
    shell: prototypeShell('cases', viewer),
    situations: [
      { label: '誰在看', current: viewer, showLabel: true, options: PROTOTYPE_VIEWERS.map((id) => ({ id, label: VIEWER_LABELS[id], href: casesPrototypeHref(id) })) },
      { label: '切換要看的狀況', current, options: offered.map((s) => ({ ...s, href: casesPrototypeHref(viewer, stateQuery(s.id)) })) },
      { label: '切換新增案件的狀況', current: createCurrent, options: FORM_SITUATIONS.map((s) => ({ ...s, href: casesPrototypeHref(viewer, stateQuery(s.id), NEW_CASE_HREF) })) },
    ],
    list: {
      tables: caseTables(cases),
      action: { label: '新增案件', href: casesPrototypeHref(viewer, {}, NEW_CASE_HREF) },
      status: state === 'loading' ? { kind: 'loading' } : state === 'error' ? { kind: 'error', text: CASE_LIST_ERROR_TEXT, retry: { label: '重新載入', href: casesPrototypeHref(viewer) } } : undefined,
    },
  };
}
