import { BUSINESS_DEFINITIONS, caseModel, type CaseKind, type CaseState, type OwnerCaseFacts, type OwnerSubleaseFacts, type RentalMode } from '../case-model';
import type { BusinessType } from '../cases/transitions';
import { statusPresentation } from '../status-presentation';
import { ENDED_CASE_STATES, flowActionsOf, openUnitIdsOf, type FlowSourceUnitIds, type OrgCapability } from './actions';
import { isWholeCaseVisible } from './whole-cases';
import { deriveFlowStatus, flowSummaryOf, lesseeFactsOf, type FlowStatus, type OutsideFlow } from './flow';
import { liveHealthInputOf } from './health-facts';
import { liveHealthOf } from './live-health';
import {
  ASSET_HEALTH_LABEL,
  ASSET_HOLDING_LABEL,
  ASSET_USAGE_LABEL,
  NO_LOCATION,
  NO_OPEN_CASE,
  type AssetCaseLine,
  type AssetFact,
  type AssetHolding,
  type AssetListRow,
  type AssetUnit,
  type AssetWholeCase,
  type MovableAssetRow,
  type PropertyAssetRow,
} from './row';

// 新版資產列表的真實資料列（#912，接續 #873）。輸入是從資料庫讀出的事實（live-load.ts），輸出是資產列表的列（row.ts）。
// 只有純函式，不連資料庫、不讀時鐘：今天的日期由呼叫端傳入。
// 流動狀況、出租方式與「目前的流動」由案件與刊登推導，資產上沒有狀態欄（ADR-0016）。
// 看得到哪些資產與案件，由資料庫的權限決定；這裡只處理讀得到的資料。讀不到的資料不猜：
// 受託的物件讀不到持有人，就標明持有資料在屋主那裡。

/** 持有關係的方式，與 registry.holdings 的 mode 相同。 */
export type LiveHoldingMode = 'sole' | 'common' | 'joint' | 'trust';

export interface LiveHolder {
  name: string;
  mode: LiveHoldingMode | null;
  shareNum: number | null;
  shareDen: number | null;
  presumed: boolean;
}

/** 物件底下的一個租賃單位。label 是「整戶」或「分租 301」。 */
export interface LiveUnit {
  rentalUnitId: string;
  label: string;
}

export interface LiveProperty {
  /** 列的編號：物件列表的代表單位的營運資料編號。 */
  id: string;
  address: string;
  /** property 與 ownership_changed 是成立的物件，registration 是登錄申請。 */
  stage: 'property' | 'ownership_changed' | 'registration';
  /** 登錄申請被退回。 */
  failed: boolean;
  type: string;
  /** 坪數。 */
  size: number | null;
  units: LiveUnit[];
  /** 被分租單位取代、不單獨出租的整戶的租賃單位編號。不列成租賃單位，但申請原本涵蓋它，「發起流動」的來源要看它（#1255）。 */
  retiredUnitIds?: string[];
  /** 代表單位的租賃單位編號：建立案件送出的單位（#1255）。 */
  repUnitId?: string;
  /** 是呼叫者自己持有的物件；受託管理的物件是 false。 */
  owned: boolean;
  /** 代表單位（列的編號對應的那一列）已封存。分租單位可能還在出租，但建立案件送的是代表單位的編號，伺服端會拒絕，所以不列可新增的案件（#1216）。 */
  archived?: boolean;
  /** 持有人。讀不到時是 null（受託的物件），讀得到但沒有有效的持有關係是空陣列。 */
  holders: LiveHolder[] | null;
}

export interface LiveCase {
  id: string;
  hostOrgId: string;
  hostOrgName: string;
  kind: CaseKind;
  state: CaseState;
  businessType: BusinessType | null;
  termStart: string | null;
  termEnd: string | null;
  /** 案件的標的：租賃單位的營運資料編號。 */
  unitIds: string[];
}

export type LiveRetireReason = 'replaced' | 'scrapped' | 'removed_out' | 'entry_error';

export interface LiveMovable {
  id: string;
  categoryName: string;
  /** 實體類別是 true；服務類（網路、第四台）是 false。 */
  physical: boolean;
  kindName: string;
  name: string | null;
  quantity: number | null;
  usage: 'in_use' | 'retired';
  retiredOn: string | null;
  retiredReason: LiveRetireReason | null;
  rentalUnitId: string | null;
  locationNote: string | null;
  holders: LiveHolder[];
  /** 使用中而且沒有有效的持有關係。 */
  unconfirmed: boolean;
}

export interface LiveAssetInput {
  viewer: { orgId: string; capabilities: readonly OrgCapability[]; /** 能不能建立案件（contract.draft_send）。唯讀成員是 false，不列「發起流動」（#1249）。沒給時當作可以。 */ canCreate?: boolean };
  /** 臺北日期 YYYY-MM-DD。 */
  today: string;
  properties: readonly LiveProperty[];
  movables: readonly LiveMovable[];
  /** 呼叫者讀得到的案件。 */
  cases: readonly LiveCase[];
  /** 呼叫者自己有公開刊登的租賃單位。 */
  publishedUnitIds: ReadonlySet<string>;
  /** 別的組織造成的狀況碼（#1114，registry.unit_outside_flow）：只有碼，不帶案件。沒有碼的單位不在內。 */
  outsideFlow?: ReadonlyMap<string, OutsideFlow>;
  /** 租賃單位公開中刊登最早的發布日（臺北日期），空置起日的依據之一（#937）。只含呼叫者讀得到的刊登。 */
  listedSince?: ReadonlyMap<string, string>;
  /** 租賃單位上未完成的修繕紀錄的報修日（#937）。只含呼叫者讀得到的紀錄。 */
  openRepairs?: ReadonlyMap<string, readonly string[]>;
  /**
   * 呼叫者有已接受的對應申請涵蓋的租賃單位：住宅包租（#947）、委託管理與委託租賃（#1249，ADR-0112 決議 10）。
   * 這三種案件都從申請建立，所以只有這些單位的物件列對應的「新增」。
   */
  sourceRequestUnitIds?: FlowSourceUnitIds;
}

const flowCaseOf = (c: LiveCase) => ({ kind: c.kind, state: c.state, hostOrg: c.hostOrgId, termStart: c.termStart, termEnd: c.termEnd });

const RENTAL_MODE_LABEL: Record<RentalMode, string> = {
  self: '自己出租',
  letting_only: '純代租',
  management_only: '純代管',
  letting_and_management: '代租代管',
  master_lease: '包租包管',
};

const RETIRE_REASON: Record<LiveRetireReason, string> = { replaced: '汰換', removed_out: '移出', scrapped: '報廢', entry_error: '登錄錯誤' };
const CASE_KIND_ORDER: readonly CaseKind[] = ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease'];
const CASE_STATE_ORDER: readonly CaseState[] = ['draft', 'signing', 'active', 'move_out', 'settling'];

const caseNameOf = (kind: CaseKind) => BUSINESS_DEFINITIONS[kind].caseName;
const fraction = (h: LiveHolder) => (h.shareNum !== null && h.shareDen !== null ? `${h.shareNum}/${h.shareDen}` : null);
const isOpen = (c: LiveCase) => !ENDED_CASE_STATES.has(c.state);
const taipeiNoon = (date: string) => new Date(`${date}T04:00:00Z`);

// ---------- 持有 ----------

function holdingOf(holders: readonly LiveHolder[]): AssetHolding {
  const first = holders[0];
  if (!first || first.mode === null) return { form: 'none', text: ASSET_HOLDING_LABEL.none, lines: [] };
  const named = (h: LiveHolder) => (fraction(h) ? `${h.name} ${fraction(h)}` : h.name);
  switch (first.mode) {
    case 'sole':
      return { form: 'sole', text: ASSET_HOLDING_LABEL.sole, lines: [{ label: '所有權人', value: first.name }] };
    case 'common':
      return {
        form: 'tenants_in_common',
        text: ASSET_HOLDING_LABEL.tenants_in_common,
        lines: [...holders.map((h) => ({ label: '所有權人', value: named(h) })), ...(holders.some((h) => h.presumed) ? [{ label: '備註', value: '應有部分是推定的平均' }] : [])],
      };
    case 'joint':
      return {
        form: 'joint_ownership',
        text: ASSET_HOLDING_LABEL.joint_ownership,
        lines: holders.map((h) => ({ label: '共有人', value: fraction(h) ? `${h.name}（潛在應有部分 ${fraction(h)}）` : h.name })),
      };
    case 'trust':
      return { form: 'trust', text: ASSET_HOLDING_LABEL.trust, lines: holders.map((h) => ({ label: '受託人', value: h.name })) };
  }
}

/** 受託的物件：持有人是屋主的資料，業者讀不到，不猜。 */
const NOT_READABLE_HOLDING: AssetHolding = { form: 'none', text: '持有資料在屋主那裡', lines: [{ label: '持有', value: '受託管理的物件，持有資料由屋主保管' }] };

const RETIRED_HOLDING: AssetHolding = { form: 'none', text: '不再使用，不列持有', lines: [] };

// ---------- 案件 ----------

function ownerFacts(c: LiveCase): OwnerCaseFacts {
  // 列表只用案件的種類、狀態、期間與經營方式；文件項目與前提不在列上顯示，所以不讀
  return {
    caseKind: c.kind,
    state: c.state,
    conditions: { businessType: c.businessType, brokered: false, coOwned: false },
    targetCount: c.unitIds.length,
    filledSeats: [],
    authorityConfirmed: true,
    prerequisites: [],
    documents: [],
    caseId: c.id,
    rentalUnitIds: c.unitIds,
    hostOrgName: c.hostOrgName,
    termStart: c.termStart,
    termEnd: c.termEnd,
  };
}

function subleaseFacts(c: LiveCase, unit: string): OwnerSubleaseFacts {
  return { caseId: c.id, rentalUnitId: unit, operatorName: c.hostOrgName, state: c.state, termStart: c.termStart ?? '', termEnd: c.termEnd ?? '', notifiedOn: null, sublesseeName: null };
}

function ownerViewOf(unit: string, cases: readonly LiveCase[], now: Date) {
  const onUnit = cases.filter((c) => c.unitIds.includes(unit));
  return caseModel.deriveOwnerUnitView(
    { rentalUnitId: unit, cases: onUnit.filter((c) => c.kind !== 'sublease').map(ownerFacts), subleases: onUnit.filter((c) => c.kind === 'sublease').map((c) => subleaseFacts(c, unit)) },
    now,
  );
}

function lineOf(c: LiveCase): AssetCaseLine {
  return {
    kind: c.kind,
    caseName: caseNameOf(c.kind),
    state: c.state,
    stateLabel: statusPresentation('case', c.state).label,
    host: c.hostOrgName,
    term: c.termStart && c.termEnd ? `${c.termStart} 至 ${c.termEnd}` : null,
  };
}

/** 整戶上的案件（#1258）：一行，附案件編號。 */
const wholeLineOf = (c: LiveCase): AssetWholeCase => ({ id: c.id, ...lineOf(c) });

const byKind = (a: LiveCase, b: LiveCase) => CASE_KIND_ORDER.indexOf(a.kind) - CASE_KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id);

/** 「目前的流動」欄：每種案件一段，同種有好幾件時寫件數與各狀態。 */
function currentFlowText(cases: readonly LiveCase[]): string {
  const segments = CASE_KIND_ORDER.flatMap((kind) => {
    const of = cases.filter((c) => c.kind === kind);
    if (of.length === 0) return [];
    const states = CASE_STATE_ORDER.filter((s) => of.some((c) => c.state === s)).map((s) => statusPresentation('case', s).label);
    return [of.length === 1 ? `${caseNameOf(kind)}（${states[0]}）` : `${caseNameOf(kind)} ${of.length} 件（${states.join('、')}）`];
  });
  return segments.length > 0 ? segments.join('・') : NO_OPEN_CASE;
}

// ---------- 列 ----------

function propertyRow(p: LiveProperty, input: LiveAssetInput, now: Date, unitMovables: ReadonlyMap<string, LiveMovable[]>): PropertyAssetRow {
  const holding = p.holders === null ? NOT_READABLE_HOLDING : holdingOf(p.holders);
  const base = { id: p.id, title: p.address, holding, keywords: `${p.address} ${p.type}` };

  if (p.stage === 'registration') {
    return {
      ...base,
      view: 'property',
      established: false,
      health: 'not_established',
      healthReasons: [p.failed ? '登錄申請被退回，補件後再送審' : '登錄申請審核中，通過核對後物件才成立'],
      stateText: ASSET_HEALTH_LABEL.not_established,
      content: '',
      currentFlow: NO_OPEN_CASE,
      basics: [{ label: '地址', value: p.address }],
      units: [],
      flowCounts: flowSummaryOf([]),
      actions: [],
    };
  }

  const unitIds = new Set(p.units.map((u) => u.rentalUnitId));
  const onProperty = input.cases.filter((c) => c.unitIds.some((id) => unitIds.has(id)));
  // 自己的物件列出讀得到的全部案件；受託的物件只列自己主辦的
  const mine = onProperty.filter((c) => isOpen(c) && (p.owned || c.hostOrgId === input.viewer.orgId));
  // 待轉租只對承租這個單位的包租業者（#1323）：每個租賃單位各自判斷
  const flows: FlowStatus[] = p.units.map((u) =>
    deriveFlowStatus(
      ownerViewOf(u.rentalUnitId, onProperty, now),
      input.publishedUnitIds.has(u.rentalUnitId),
      input.outsideFlow?.get(u.rentalUnitId) ?? null,
      lesseeFactsOf(onProperty.filter((c) => c.unitIds.includes(u.rentalUnitId)), input.viewer.orgId, now),
    ),
  );
  const units: AssetUnit[] = p.units.map((u, i) => {
    const view = ownerViewOf(u.rentalUnitId, onProperty, now);
    return {
      label: u.label,
      flow: flows[i]!,
      rentalMode: view.rentalMode ? RENTAL_MODE_LABEL[view.rentalMode] : null,
      cases: mine.filter((c) => c.unitIds.includes(u.rentalUnitId)).sort(byKind).map(lineOf),
      movables: (unitMovables.get(u.rentalUnitId) ?? []).filter((m) => m.usage === 'in_use').map((m) => ({ name: movableTitle(m), quantity: m.quantity })),
    };
  });

  const health = liveHealthOf(
    liveHealthInputOf({
      today: input.today,
      ownershipChanged: p.stage === 'ownership_changed',
      unitIds: p.units.map((u) => u.rentalUnitId),
      casesOf: (id) => onProperty.filter((c) => c.unitIds.includes(id)),
      listedSince: input.listedSince,
      openRepairs: input.openRepairs,
      unconfirmedOf: (id) => (unitMovables.get(id) ?? []).filter((m) => m.unconfirmed).length,
    }),
  );
  const flowUnits = p.units.map((u) => ({
    rentalUnitId: u.rentalUnitId,
    cases: onProperty.filter((c) => c.unitIds.includes(u.rentalUnitId)).map(flowCaseOf),
  }));
  // 整戶被取代後的案件不在「這件物件的租賃單位」上，直接從讀得到的案件找
  const retiredIds = new Set(p.retiredUnitIds ?? []);
  // 整戶上還沒結束的案件（#1258）：可見範圍與租賃單位上的案件相同（自己的物件讀得到的全部，受託的只有自己主辦的）
  const whole = input.cases.filter((c) => isOpen(c) && isWholeCaseVisible(c, { orgId: input.viewer.orgId, owned: p.owned }) && c.unitIds.some((id) => retiredIds.has(id))).sort(byKind);
  const retiredUnits = (p.retiredUnitIds ?? []).map((rentalUnitId) => ({
    rentalUnitId,
    cases: input.cases.filter((c) => c.unitIds.includes(rentalUnitId)).map(flowCaseOf),
  }));
  const actions = flowActionsOf(
    { orgId: input.viewer.orgId, capabilities: input.viewer.capabilities, canCreate: input.viewer.canCreate, today: input.today },
    {
      owned: p.owned,
      archived: p.archived === true,
      units: flowUnits,
      retiredUnits,
      repUnitId: p.repUnitId,
    },
    input.sourceRequestUnitIds ?? {},
  ).map((kind) => ({ kind, label: `新增${caseNameOf(kind)}` }));

  const layoutText = p.size === null ? p.type : `${p.type} ${p.size} 坪`;
  return {
    ...base,
    view: 'property',
    established: true,
    health: health.level,
    healthReasons: health.reasons,
    stateText: ASSET_HEALTH_LABEL[health.level],
    content: `${p.units.length} 個租賃單位・${layoutText}`,
    currentFlow: currentFlowText([...mine, ...whole.filter((c) => !mine.includes(c))]),
    basics: [
      { label: '地址', value: p.address },
      { label: '型態與坪數', value: layoutText },
    ],
    units,
    flowCounts: flowSummaryOf(flows),
    ...(whole.length > 0 ? { wholeCases: whole.map(wholeLineOf) } : {}),
    occupiedUnitIds: { management: openUnitIdsOf([...flowUnits, ...retiredUnits], 'management'), letting_mandate: openUnitIdsOf([...flowUnits, ...retiredUnits], 'letting_mandate') },
    actions,
  };
}

function movableTitle(m: LiveMovable): string {
  return m.name ? `${m.kindName}（${m.name}）` : m.kindName;
}

/** 動產摘要的「持有」：單獨所有與分別共有帶所有權人，其餘的文字本身已經寫完整。 */
function holdingFactValue(h: AssetHolding): string {
  if (h.form !== 'sole' && h.form !== 'tenants_in_common') return h.text;
  return `${h.text}：${h.lines.filter((l) => l.label === '所有權人').map((l) => l.value).join('、')}`;
}

function movableRow(m: LiveMovable, placeOf: (unitId: string) => string | null): MovableAssetRow {
  const place = m.rentalUnitId ? placeOf(m.rentalUnitId) : null;
  // 資產清冊只回使用中的動產的持有關係；不再使用的動產不列持有
  const holding: AssetHolding =
    m.usage === 'retired'
      ? RETIRED_HOLDING
      : m.unconfirmed || m.holders.length === 0
        ? { form: 'unknown', text: ASSET_HOLDING_LABEL.unknown, lines: [{ label: '歸屬', value: '沒有有效的持有關係，待補選' }] }
        : holdingOf(m.holders);
  const usageText = m.usage === 'retired' ? `${ASSET_USAGE_LABEL.retired}：${m.retiredOn ?? ''}${m.retiredReason ? `，${RETIRE_REASON[m.retiredReason]}` : ''}` : ASSET_USAGE_LABEL.in_use;
  const kindText = `${m.categoryName}／${m.kindName}`;
  const title = movableTitle(m);
  const facts: AssetFact[] = [
    { label: '類別', value: kindText },
    ...(m.physical && m.quantity !== null ? [{ label: '數量', value: String(m.quantity) }] : []),
    { label: '位置', value: place ? `${place}${m.locationNote ? `，${m.locationNote}` : ''}` : (m.locationNote ?? NO_LOCATION) },
    { label: '持有', value: holdingFactValue(holding) },
    { label: '使用狀態', value: usageText },
  ];
  return {
    id: m.id,
    view: m.physical ? 'movable' : 'service',
    title,
    category: m.categoryName,
    kind: m.kindName,
    usage: m.usage,
    location: place ?? NO_LOCATION,
    holding,
    stateText: m.usage === 'retired' ? ASSET_USAGE_LABEL.retired : holding.form === 'unknown' ? ASSET_HOLDING_LABEL.unknown : ASSET_USAGE_LABEL.in_use,
    content: m.physical && m.quantity !== null ? `${kindText} ×${m.quantity}` : kindText,
    currentFlow: NO_OPEN_CASE,
    keywords: `${title} ${kindText} ${place ?? ''} ${m.locationNote ?? ''}`,
    facts,
  };
}

/**
 * 呼叫者讀得到的全部資產（含不再使用的動產；預設檢視由列表元件過濾）。
 * 不動產依地址排序，動產接在後面。
 */
export function buildLiveAssetRows(input: LiveAssetInput): AssetListRow[] {
  const now = taipeiNoon(input.today);
  const unitMovables = new Map<string, LiveMovable[]>();
  for (const m of input.movables) if (m.rentalUnitId) unitMovables.set(m.rentalUnitId, [...(unitMovables.get(m.rentalUnitId) ?? []), m]);
  const placeByUnit = new Map<string, string>();
  for (const p of input.properties) for (const u of p.units) placeByUnit.set(u.rentalUnitId, `${p.address}${u.label === '整戶' ? '' : ` › ${u.label}`}`);

  const props = [...input.properties].sort((a, b) => a.address.localeCompare(b.address, 'zh-Hant') || a.id.localeCompare(b.id)).map((p) => propertyRow(p, input, now, unitMovables));
  const movs = input.movables.map((m) => movableRow(m, (id) => placeByUnit.get(id) ?? null));
  return [...props, ...movs];
}
