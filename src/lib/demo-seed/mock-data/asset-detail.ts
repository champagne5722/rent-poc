import { BUSINESS_DEFINITIONS } from '../../case-model';
import { holdingFacts, rentalModeSummary } from '../../asset-detail/derive';
import { groupTimeline } from '../../asset-detail/timeline';
import type { AssetDetailEntry, AssetDetailMovable, AssetDetailView } from '../../asset-detail/view';
import { ENDED_CASE_STATES } from '../../asset-list/actions';
import type { AssetFact, MovableAssetRow, PropertyAssetRow } from '../../asset-list/row';
import { statusPresentation } from '../../status-presentation';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows } from './asset-list-rows';
import { orgOfAccount } from './case-list-rows';
import { CASES, type CaseRec } from './cases';
import type { AccountEmail, PropertyCode } from './codes';
import { offsetForRunDate, shiftDate, type SpecDate } from './dates';
import { MOVABLES, type MovableRec } from './movables';
import { orgName } from './my-todo-rows';
import { PROPERTIES, type PropertyRec } from './properties';
import { caseListFor, propertiesFor, propertyOfUnit } from './views';

// 新版資產詳情的資料（#888）：把示範資料的一件物件換成畫面要的形狀。只有純函式，不連資料庫。
// 看得到哪些物件由 views.ts 的 propertiesFor 決定（規格 4.4），和資產列表相同；看得到哪些案件由 caseListFor 決定（規格 4.5）：
// 屋主看得到這件資產上的全部案件，業者只看得到自己主辦的。
// 流動狀況、出租方式、健康度、可新增的案件都沿用資產列表的列（asset-list-rows.ts，由 case-model 推導），這裡不另外判斷。
// 文字不得出現示範資料的內部代號。

const CASE_LIST: readonly CaseRec[] = CASES;
const PROPERTY_LIST: readonly PropertyRec[] = PROPERTIES;
const MOVABLE_LIST: readonly MovableRec[] = MOVABLES;

/** 看得到這件物件詳情的示範帳號：和資產列表同一份帳號，換帳號時只列這些。 */
export function assetDetailAccountsFor(code: string): { email: AccountEmail; label: string }[] {
  return DEMO_ASSET_ACCOUNTS.filter((a) => {
    const org = orgOfAccount(a.email);
    return org !== null && propertiesFor(org).established.includes(code as PropertyCode);
  });
}

const isLive = (c: CaseRec) => !ENDED_CASE_STATES.has(c.state);
const ENTRUSTING = new Set<string>(['management', 'letting_mandate', 'master_lease']);

function entryOf(c: CaseRec, property: PropertyRec, day: (d: SpecDate) => SpecDate): AssetDetailEntry {
  const termStart = c.termStart ? day(c.termStart) : null;
  const termEnd = c.termEnd ? day(c.termEnd) : null;
  const state = statusPresentation('case', c.state);
  return {
    id: c.code,
    kind: c.kind,
    caseName: BUSINESS_DEFINITIONS[c.kind].caseName,
    state: c.state,
    stateLabel: state.label,
    stateTone: state.tone,
    host: orgName(c.host),
    term: termStart && termEnd ? `${termStart} 至 ${termEnd}` : null,
    termStart,
    termEnd,
    units: property.units.filter((u) => c.units.includes(u.code)).map((u) => u.label),
  };
}

/** 屬性欄的動產：服務類另寫，不計入件數。 */
function movableText(movables: readonly AssetDetailMovable[]): string {
  const goods = movables.filter((m) => !m.service).length;
  const services = movables.length - goods;
  if (movables.length === 0) return '沒有放在這件資產裡的動產';
  return `${goods} 項放在這件資產裡${services > 0 ? `（另有 ${services} 項服務）` : ''}`;
}

/** 一個示範帳號看一件物件的詳情；這個帳號看不到、或物件還沒成立時回 null。日期平移到 today。 */
export function demoAssetDetail(email: AccountEmail, code: string, today: SpecDate): AssetDetailView | null {
  if (!assetDetailAccountsFor(code).some((a) => a.email === email)) return null;
  const org = orgOfAccount(email)!;
  const rows = demoAssetRows(email, today);
  const row = rows.find((r): r is PropertyAssetRow => r.id === code && r.view === 'property');
  const property = PROPERTY_LIST.find((p) => p.code === code);
  if (!row || !row.established || !property) return null;
  const day = (d: SpecDate) => shiftDate(d, offsetForRunDate(today));

  const visible = new Set<string>(caseListFor(org, { includeEnded: true }));
  const cases = CASE_LIST.filter((c) => visible.has(c.code) && c.units.some((u) => propertyOfUnit(u) === code));
  const entries = cases.map((c) => entryOf(c, property, day));
  const timeline = groupTimeline(entries, today);

  const managers = [...new Set(cases.filter((c) => isLive(c) && ENTRUSTING.has(c.kind)).map((c) => `${orgName(c.host)}（${BUSINESS_DEFINITIONS[c.kind].caseName}）`))];

  const movableRows = rows.filter((r): r is MovableAssetRow => r.view !== 'property');
  const movables: AssetDetailMovable[] = MOVABLE_LIST.filter((m) => m.org === org && m.status === 'in_use' && m.unit !== null && propertyOfUnit(m.unit) === code).map((m) => {
    const r = movableRows.find((x) => x.id === m.code)!;
    return {
      name: m.name,
      quantity: m.quantity,
      service: r.view === 'service',
      place: property.units.find((u) => u.code === m.unit)!.label,
      holding: r.facts.find((f) => f.label === '持有')?.value ?? r.holding.text,
    };
  });

  const facts: AssetFact[] = [
    { label: '健康度', value: row.stateText },
    { label: '地址', value: row.title },
    ...row.basics.filter((b) => b.label === '型態與坪數'),
    ...holdingFacts(row.holding),
    { label: '管理方', value: managers.length > 0 ? managers.join('、') : '沒有委託的管理方' },
    // legacy-term-ok: 「出租方式」是 ADR-0104 決議 1 的詞，不是舊用詞「出租方」
    { label: '出租方式', value: rentalModeSummary(row.units) },
    { label: '動產', value: movableText(movables) },
  ];

  return {
    id: code,
    title: row.title,
    healthLabel: row.stateText,
    healthReasons: row.healthReasons,
    facts,
    units: row.units,
    timeline,
    caseCount: entries.length,
    movables,
    actions: row.actions,
  };
}
