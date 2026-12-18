import { BUSINESS_DEFINITIONS, caseModel, type CaseKind, type CaseState, type OwnerCaseFacts, type OwnerSubleaseFacts, type RentalMode } from '../../case-model';
import { availableFlowActions, ENDED_CASE_STATES, type FlowActionViewer } from '../../asset-list/actions';
import { deriveFlowStatus, flowSummaryOf, type FlowStatus } from '../../asset-list/flow';
import {
  ASSET_HEALTH_LABEL,
  ASSET_HOLDING_LABEL,
  ASSET_USAGE_LABEL,
  NO_LOCATION,
  NO_OPEN_CASE,
  type AssetCaseLine,
  type AssetFact,
  type AssetHealth,
  type AssetHolding,
  type AssetListRow,
  type AssetUnit,
  type MovableAssetRow,
  type PropertyAssetRow,
} from '../../asset-list/row';
import { statusPresentation } from '../../status-presentation';
import { factsOf, SPEC_NOW } from './case-facts';
import { CASES, type CaseRec } from './cases';
import type { AccountEmail, MovableCode, OrgCode, PartyCode, PropertyCode, UnitCode } from './codes';
import { offsetForRunDate, shiftDate, SPEC_BASE_DATE, type SpecDate } from './dates';
import { LISTINGS } from './listings';
import { MOVABLE_CATEGORIES, MOVABLES, type MovableHolding, type MovableRec, type RetireReason } from './movables';
import { orgName } from './my-todo-rows';
import { ACCOUNTS, ORGANIZATIONS } from './organizations';
import { PARTIES } from './parties';
import { PROPERTIES, type Holding, type PropertyRec } from './properties';
import { caseListFor, movablesFor, propertiesFor, propertyHealth, propertyOfUnit, vacancyDays, type HealthSignal } from './views';

// 新版資產列表的列（#873）：把示範資料的物件與動產換成畫面的列。只有純函式，不連資料庫。
// 看得到哪些資產由 views.ts 的 propertiesFor 與 movablesFor 決定（規格 4.4）；健康度是 propertyHealth（規格 4.3）；
// 流動狀況由 asset-list/flow.ts 依 case-model 的屋主租賃單位檢視推導。列的文字不得出現示範資料的內部代號（例如 RE-03）。

/** 示範資料規格 4.4 的八個帳號。 */
export const DEMO_ASSET_ACCOUNTS = [
  { email: 'lin@example.com', label: '林小姐（屋主）：lin' },
  { email: 'chen.ming@example.com', label: '陳家（屋主）：chen.ming' },
  { email: 'haoju.admin@example.com', label: '好居投資（屋主）：haoju.admin' },
  { email: 'chang@example.com', label: '張先生（屋主）：chang' },
  { email: 'huang@example.com', label: '黃小姐（屋主）：huang' },
  { email: 'e.partner1@example.com', label: '小日子租賃工作室：e.partner1' },
  { email: 'd.admin@example.com', label: '全方位租賃：d.admin' },
  { email: 'c.admin@example.com', label: '大城不動產經紀：c.admin' },
] as const satisfies readonly { email: AccountEmail; label: string }[];

export function resolveDemoAssetAccount(value: string | undefined): AccountEmail {
  return DEMO_ASSET_ACCOUNTS.find((a) => a.email === value)?.email ?? DEMO_ASSET_ACCOUNTS[0].email;
}

const CASE_LIST: readonly CaseRec[] = CASES;
const PROPERTY_LIST: readonly PropertyRec[] = PROPERTIES;
const MOVABLE_LIST: readonly MovableRec[] = MOVABLES;
const ACCOUNT_LIST: readonly { email: AccountEmail; memberships: readonly { org: OrgCode }[] }[] = ACCOUNTS;

const CASE_KIND_ORDER: readonly CaseKind[] = ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease'];
const CASE_STATE_ORDER: readonly CaseState[] = ['draft', 'signing', 'active', 'move_out', 'settling'];

const orgOfAccount = (email: AccountEmail): OrgCode | null => ACCOUNT_LIST.find((a) => a.email === email)?.memberships[0]?.org ?? null;
const orgRec = (code: OrgCode) => ORGANIZATIONS.find((o) => o.code === code)!;
const propertyRec = (code: PropertyCode) => PROPERTY_LIST.find((p) => p.code === code)!;
const caseNameOf = (kind: CaseKind) => BUSINESS_DEFINITIONS[kind].caseName;
const addressOf = (p: PropertyRec) => `${p.city}${p.district}${p.address}`;
const nameOf = (code: PartyCode | OrgCode): string => PARTIES.find((p) => p.code === code)?.name ?? orgName(code as OrgCode);
const fraction = ([n, d]: readonly [number, number]) => `${n}/${d}`;

// ---------- 流動狀況 ----------

function ownerFacts(c: CaseRec): OwnerCaseFacts {
  return { ...factsOf(c), caseId: c.code, rentalUnitIds: c.units, hostOrgName: orgName(c.host), termStart: c.termStart ?? null, termEnd: c.termEnd ?? null };
}

function subleaseFacts(c: CaseRec, unit: UnitCode): OwnerSubleaseFacts {
  return {
    caseId: c.code,
    rentalUnitId: unit,
    operatorName: orgName(c.host),
    state: c.state,
    termStart: c.termStart ?? '',
    termEnd: c.termEnd ?? '',
    notifiedOn: c.kind === 'sublease' ? (c.lessorNotice?.notifiedOn ?? null) : null,
    sublesseeName: null,
  };
}

/** 一個租賃單位的屋主檢視：用給定的案件（全部，或某組織看得到的）推導。 */
function ownerViewOf(unit: UnitCode, cases: readonly CaseRec[]) {
  const onUnit = cases.filter((c) => c.units.includes(unit));
  return caseModel.deriveOwnerUnitView(
    {
      rentalUnitId: unit,
      cases: onUnit.filter((c) => c.kind !== 'sublease').map(ownerFacts),
      subleases: onUnit.filter((c) => c.kind === 'sublease').map((c) => subleaseFacts(c, unit)),
    },
    SPEC_NOW,
  );
}

/**
 * 一個租賃單位的流動狀況：用這個單位上的全部案件與公開中的刊登推導。
 * 流動狀況是資產本身的事實，所以業者看到的也是全部案件推導的結果；列上的案件、出租方式與「目前的流動」只列業者自己主辦的。
 */
export function demoUnitFlow(unit: UnitCode): FlowStatus {
  const hasListing = LISTINGS.some((l) => l.unit === unit && l.status === 'public');
  return deriveFlowStatus(ownerViewOf(unit, CASE_LIST), hasListing);
}

const RENTAL_MODE_LABEL: Record<RentalMode, string> = {
  self: '自己出租',
  letting_only: '純代租',
  management_only: '純代管',
  letting_and_management: '代租代管',
  master_lease: '包租包管',
};

// ---------- 健康度 ----------

const HEALTH_LEVEL: Record<'at_risk' | 'attention' | 'on_track' | 'no_business', AssetHealth> = {
  at_risk: 'at_risk',
  attention: 'attention',
  on_track: 'on_track',
  no_business: 'no_business',
};

const SIGNAL_ORDER: readonly HealthSignal[] = [
  'receivable_overdue', 'vacancy_over_60', 'settlement_over_30', 'lease_expiring', 'vacancy_30_to_60', 'repair_over_14', 'parties_stuck', 'collection_delivery_overdue',
];

function healthReasonsOf(p: PropertyRec, signals: readonly HealthSignal[], pending: number): string[] {
  const longestVacancy = Math.max(0, ...p.units.map((u) => vacancyDays(u.code, SPEC_BASE_DATE) ?? 0));
  const text: Record<HealthSignal, string> = {
    receivable_overdue: '有租金逾期沒有入帳',
    vacancy_over_60: `租賃單位空置超過 60 天（空置 ${longestVacancy} 天）`,
    settlement_over_30: '退租後押金結算超過 30 天還沒完成',
    lease_expiring: '租約 60 天內到期，還沒有續約或新的案件',
    vacancy_30_to_60: `租賃單位空置 30 到 60 天（空置 ${longestVacancy} 天）`,
    repair_over_14: '修繕開了超過 14 天還沒完成',
    parties_stuck: '確認當事人卡住超過 7 天',
    collection_delivery_overdue: '代收的租金超過約定日還沒交付',
  };
  const reasons = SIGNAL_ORDER.filter((s) => signals.includes(s)).map((s) => text[s]);
  if (pending > 0) reasons.push(`有 ${pending} 件動產歸屬待確認（不影響健康度）`);
  return reasons;
}

// ---------- 持有 ----------

const BASIS_LABEL = { inheritance: '繼承', partnership: '合夥' } as const;

function propertyHolding(h: Holding | null): AssetHolding {
  if (!h) return { form: 'none', text: ASSET_HOLDING_LABEL.none, lines: [] };
  const holders = h.holders.map((x) => ({ label: '所有權人', value: `${nameOf(x.party)} ${fraction(x.share)}` }));
  switch (h.form) {
    case 'sole':
      return { form: 'sole', text: ASSET_HOLDING_LABEL.sole, lines: [{ label: '所有權人', value: nameOf(h.holders[0].party) }] };
    case 'tenants_in_common':
      return { form: 'tenants_in_common', text: ASSET_HOLDING_LABEL.tenants_in_common, lines: holders };
    case 'joint_ownership': {
      const basis = h.basis ? BASIS_LABEL[h.basis] : null;
      const lines: AssetFact[] = [
        ...(basis ? [{ label: '依據', value: basis }] : []),
        ...h.holders.map((x) => ({ label: '共有人', value: `${nameOf(x.party)}（${h.potentialShares ? '潛在應有部分 ' : ''}${fraction(x.share)}）` })),
      ];
      if (h.guardianship) {
        const proof = h.guardianship.proof === 'pending_review' ? '證明待核對' : '證明已核對';
        lines.push({ label: '法定代理', value: `${nameOf(h.guardianship.minor)}（未成年）由${nameOf(h.guardianship.guardian)}代理，${proof}` });
      }
      return { form: 'joint_ownership', text: basis ? `${ASSET_HOLDING_LABEL.joint_ownership}（${basis}）` : ASSET_HOLDING_LABEL.joint_ownership, lines };
    }
    case 'trust': {
      const trustee = nameOf(h.holders[0].party);
      const related = h.trust ? nameOf(h.trust.related) : null;
      return {
        form: 'trust',
        text: `${ASSET_HOLDING_LABEL.trust}（受託人 ${trustee}${related ? `；關係人 ${related}` : ''}）`,
        lines: [{ label: '受託人', value: trustee }, ...(h.trust && related ? [{ label: '關係人', value: `${related}（${h.trust.relatedRole}）` }] : [])],
      };
    }
  }
}

function movableHolding(h: MovableHolding): AssetHolding {
  switch (h.form) {
    case 'sole':
      return { form: 'sole', text: ASSET_HOLDING_LABEL.sole, lines: [{ label: '所有權人', value: nameOf(h.holder) }] };
    case 'tenants_in_common':
      return {
        form: 'tenants_in_common',
        text: ASSET_HOLDING_LABEL.tenants_in_common,
        lines: [...h.holders.map((x) => ({ label: '所有權人', value: `${nameOf(x.party)} ${fraction(x.share)}` })), ...(h.presumed ? [{ label: '備註', value: '應有部分是推定的平均' }] : [])],
      };
    case 'external':
      return { form: 'external', text: `${ASSET_HOLDING_LABEL.external}：${h.ownerName}`, lines: [{ label: '外部所有權人', value: h.ownerName }, { label: '備註', value: '第三人資料的聲明已記' }] };
    case 'unknown':
      return { form: 'unknown', text: ASSET_HOLDING_LABEL.unknown, lines: [{ label: '歸屬', value: '沒有有效的持有關係，待補選' }] };
  }
}

// ---------- 案件 ----------

function lineOf(c: CaseRec, day: (d: SpecDate) => SpecDate): AssetCaseLine {
  return {
    kind: c.kind,
    caseName: caseNameOf(c.kind),
    state: c.state,
    stateLabel: statusPresentation('case', c.state).label,
    host: orgName(c.host),
    term: c.termStart && c.termEnd ? `${day(c.termStart)} 至 ${day(c.termEnd)}` : null,
  };
}

const byKind = (a: CaseRec, b: CaseRec) => CASE_KIND_ORDER.indexOf(a.kind) - CASE_KIND_ORDER.indexOf(b.kind) || a.code.localeCompare(b.code);

/** 「目前的流動」欄：每種案件一段，同種有好幾件時寫件數與各狀態。 */
function currentFlowText(cases: readonly CaseRec[]): string {
  const segments = CASE_KIND_ORDER.flatMap((kind) => {
    const of = cases.filter((c) => c.kind === kind);
    if (of.length === 0) return [];
    const states = CASE_STATE_ORDER.filter((s) => of.some((c) => c.state === s)).map((s) => statusPresentation('case', s).label);
    return [of.length === 1 ? `${caseNameOf(kind)}（${states[0]}）` : `${caseNameOf(kind)} ${of.length} 件（${states.join('、')}）`];
  });
  return segments.length > 0 ? segments.join('・') : NO_OPEN_CASE;
}

// ---------- 列 ----------

const unitLabel = (u: PropertyRec['units'][number]) => u.label;

function propertyRow(p: PropertyRec, org: OrgCode, viewer: FlowActionViewer, visible: ReadonlySet<string>, day: (d: SpecDate) => SpecDate): PropertyAssetRow {
  const address = addressOf(p);
  const holding = propertyHolding(p.holding);
  const base = { id: p.code, title: address, holding, keywords: `${address} ${p.layout}` };
  if (p.status !== 'established') {
    return {
      ...base,
      view: 'property',
      established: false,
      health: 'not_established',
      healthReasons: [p.status === 'under_review' ? '登錄申請審核中，通過核對後物件才成立' : '登錄申請被退回，補件後再送審'],
      stateText: ASSET_HEALTH_LABEL.not_established,
      content: '',
      currentFlow: NO_OPEN_CASE,
      basics: [{ label: '地址', value: address }, { label: '屋主', value: orgName(p.org) }],
      units: [],
      flowCounts: flowSummaryOf([]),
      actions: [],
    };
  }

  const ownerSide = orgRec(org).side === 'owner';
  const open = (c: CaseRec) => !ENDED_CASE_STATES.has(c.state);
  const mine = CASE_LIST.filter((c) => visible.has(c.code) && open(c));
  const onProperty = mine.filter((c) => c.units.some((u) => propertyOfUnit(u) === p.code));
  // 業者只看到自己主辦案件所在的租賃單位；屋主看到全部
  const units = p.units.filter((u) => ownerSide || onProperty.some((c) => c.units.includes(u.code)));
  const visibleCases = CASE_LIST.filter((c) => visible.has(c.code));
  const health = propertyHealth(p.code);
  const flows = units.map((u) => demoUnitFlow(u.code));

  const assetUnits: AssetUnit[] = units.map((u, i) => {
    const view = ownerViewOf(u.code, visibleCases);
    return {
      label: unitLabel(u),
      flow: flows[i]!,
      rentalMode: view.rentalMode ? RENTAL_MODE_LABEL[view.rentalMode] : null,
      cases: onProperty.filter((c) => c.units.includes(u.code)).sort(byKind).map((c) => lineOf(c, day)),
      movables: MOVABLE_LIST.filter((m) => m.unit === u.code && m.org === org && m.status === 'in_use').map((m) => ({ name: m.name, quantity: m.quantity })),
    };
  });

  const level = health.level;
  const actions = availableFlowActions(
    viewer,
    p.units.map((u) => CASE_LIST.filter((c) => c.units.includes(u.code)).map((c) => ({ kind: c.kind, state: c.state, hostOrg: c.host }))),
  ).map((kind) => ({ kind, label: `新增${caseNameOf(kind)}` }));

  const layoutText = p.areaPing === null ? p.layout : `${p.layout} ${p.areaPing} 坪`;
  return {
    ...base,
    view: 'property',
    established: true,
    health: HEALTH_LEVEL[level],
    healthReasons: healthReasonsOf(p, health.signals, health.pendingOwnership.length),
    stateText: ASSET_HEALTH_LABEL[HEALTH_LEVEL[level]],
    content: `${p.units.length} 個租賃單位・${layoutText}`,
    currentFlow: currentFlowText(onProperty),
    basics: [
      { label: '地址', value: address },
      { label: '型態與坪數', value: layoutText },
      { label: '屋主', value: orgName(p.org) },
    ],
    units: assetUnits,
    flowCounts: flowSummaryOf(flows),
    actions,
  };
}

/** 動產摘要的「持有」：單獨所有與分別共有帶所有權人，其餘的文字本身已經寫完整。 */
function holdingFactValue(h: AssetHolding): string {
  if (h.form !== 'sole' && h.form !== 'tenants_in_common') return h.text;
  return `${h.text}：${h.lines.filter((l) => l.label === '所有權人').map((l) => l.value).join('、')}`;
}

const RETIRE_REASON: Record<RetireReason, string> = { replaced: '汰換', given_away: '移出（送人）', scrapped: '報廢', entry_error: '登錄錯誤' };

/** 位置說明裡寫的物件代號換成地址（列的文字不出現內部代號）。種子寫進資料庫時也用它。 */
export const withAddresses = (note: string) => note.replace(/RE-\d{2}/g, (code) => addressOf(propertyRec(code as PropertyCode)));

function movableRow(m: MovableRec, day: (d: SpecDate) => SpecDate): MovableAssetRow {
  const category = MOVABLE_CATEGORIES.find((c) => c.name === m.category)!;
  const physical = category.physical;
  const prop = m.unit ? propertyRec(propertyOfUnit(m.unit)) : null;
  const unit = prop && m.unit ? prop.units.find((u) => u.code === m.unit)! : null;
  const place = prop && unit ? `${addressOf(prop)}${unit.kind === 'whole' ? '' : ` › ${unit.label}`}` : null;
  const note = m.locationNote ? withAddresses(m.locationNote) : null;
  const holding = movableHolding(m.holding);
  const usageText = m.retired ? `${ASSET_USAGE_LABEL.retired}：${day(m.retired.on)}，${RETIRE_REASON[m.retired.reason]}` : ASSET_USAGE_LABEL.in_use;
  const quantityText = m.quantity === null ? null : m.originalQuantity ? `${m.quantity}（原本 ${m.originalQuantity}）` : String(m.quantity);
  const kindText = `${m.category}／${m.kind}`;
  const facts: AssetFact[] = [
    { label: '類別', value: kindText },
    ...(physical && quantityText ? [{ label: '數量', value: quantityText }] : []),
    { label: '位置', value: place ? `${place}${note ? `，${note}` : ''}` : (note ?? NO_LOCATION) },
    { label: '持有', value: holdingFactValue(holding) },
    { label: '使用狀態', value: usageText },
  ];
  return {
    id: m.code,
    view: physical ? 'movable' : 'service',
    title: m.name,
    category: m.category,
    kind: m.kind,
    usage: m.status,
    location: place ?? NO_LOCATION,
    holding,
    stateText: m.status === 'retired' ? ASSET_USAGE_LABEL.retired : m.holding.form === 'unknown' ? ASSET_HOLDING_LABEL.unknown : ASSET_USAGE_LABEL.in_use,
    content: physical && m.quantity !== null ? `${kindText} ×${m.quantity}` : kindText,
    currentFlow: NO_OPEN_CASE,
    keywords: `${m.name} ${kindText} ${place ?? ''} ${note ?? ''}`,
    facts,
  };
}

/**
 * 一個示範帳號看得到的全部資產（含不再使用的動產；預設檢視由列表元件過濾）。
 * 健康度與流動狀況以規格基準日推導，日期再平移到 today，所以哪一天打開，看到的狀況都相同。
 */
export function demoAssetRows(email: AccountEmail, today: SpecDate): AssetListRow[] {
  const org = orgOfAccount(email);
  if (!org) return [];
  const offset = offsetForRunDate(today);
  const day = (d: SpecDate) => shiftDate(d, offset);
  const rec = orgRec(org);
  const viewer: FlowActionViewer = { side: rec.side === 'owner' ? 'owner' : 'operator', orgId: org, capabilities: rec.capabilities };
  const visible = new Set<string>(caseListFor(org, { includeEnded: true }));
  const { established, underReview } = propertiesFor(org);
  const props: AssetListRow[] = [...established, ...underReview]
    .map((code) => propertyRec(code))
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((p) => propertyRow(p, org, viewer, visible, day));
  const movableCodes = new Set<MovableCode>(movablesFor(org, { includeRetired: true }));
  const movs = MOVABLE_LIST.filter((m) => movableCodes.has(m.code)).map((m) => movableRow(m, day));
  return [...props, ...movs];
}
