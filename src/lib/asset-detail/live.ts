import { BUSINESS_DEFINITIONS, caseModel, RENTAL_MODE_LABEL, type CaseConditions, type CaseKind, type CaseState, type OwnerCaseFacts, type OwnerSubleaseFacts } from '../case-model';
import { ENDED_CASE_STATES } from '../asset-list/actions';
import { deriveFlowStatus, lesseeFactsOf, type OutsideFlow } from '../asset-list/flow';
import { isWholeCaseVisible } from '../asset-list/whole-cases';
import { ASSET_HEALTH_LABEL, type AssetCaseLine, type AssetFact, type AssetHolding, type AssetUnit, type AssetWholeCase } from '../asset-list/row';
import { statusPresentation } from '../status-presentation';
import { holdingFacts, managersText, movableHoldingText, movablesText, rentalModeSummary, type LiveMovableHolder } from './derive';
import { groupTimeline } from './timeline';
import type { AssetDetailEntry, AssetDetailMovable, AssetDetailView } from './view';

// 新版資產詳情的資料庫版（#915）：把資料庫讀出的列換成畫面要的形狀。純函式，不連資料庫，不讀時鐘（今天由呼叫端傳入）。
// 看得到哪些案件由資料庫的讀取政策決定（屋主是案件的當事人，業者是主辦或當事人），這裡只處理已經讀出來的。
// 出租方式、流動狀況、管理方與時間軸分組都沿用 case-model 與 asset-list 的推導函式，這裡不另外判斷。

export interface LiveUnit {
  rentalUnitId: string;
  /** 單位後綴，整戶是 0000。 */
  suffix: string;
  label: string | null;
}

export interface LiveCase {
  id: string;
  caseKind: CaseKind;
  state: CaseState;
  businessType: CaseConditions['businessType'];
  hostOrgName: string;
  termStart: string | null;
  termEnd: string | null;
  rentalUnitIds: readonly string[];
  /** 主辦組織的編號。「整戶上的案件」的可見範圍用（asset-list/whole-cases.ts）；沒給時不過濾。 */
  hostOrgId?: string;
}

export interface LiveMovable {
  name: string;
  quantity: number | null;
  service: boolean;
  rentalUnitId: string;
  holders: readonly LiveMovableHolder[];
}

export interface LiveAssetInput {
  /** 網址上的代號：物件的營運資料編號。 */
  id: string;
  address: string;
  type: string;
  size: number | null;
  units: readonly LiveUnit[];
  cases: readonly LiveCase[];
  /** 有公開中刊登的租賃單位。 */
  publicListingUnitIds: ReadonlySet<string>;
  /** 別的組織造成的狀況碼（#1114）：只有碼，不帶案件。沒有碼的單位不在內。 */
  outsideFlow?: ReadonlyMap<string, OutsideFlow>;
  /** 持有方式。呼叫者讀不到所有權資料（受託的業者）時是 null。 */
  holding: AssetHolding | null;
  movables: readonly LiveMovable[];
  /**
   * 被分租單位取代、不單獨出租的整戶的租賃單位編號（#1258）。它仍在 units 裡（案件時間軸與動產的位置要用它的名稱），
   * 但不列成租賃單位、不算進租賃單位數與出租方式；它上面還沒結束的案件列在「整戶上的案件」。
   */
  retiredUnitIds?: readonly string[];
  /** 看的人與這件物件的關係：「整戶上的案件」的可見範圍和資產列表同一個條件。沒給時不過濾。 */
  viewer?: { orgId: string; owned: boolean };
  /** 這件資產能新增的案件種類。 */
  availableKinds: readonly CaseKind[];
}

const CASE_KIND_ORDER: readonly string[] = ['lease', 'management', 'letting_mandate', 'master_lease', 'sublease'];

export const unitLabelOf = (u: Pick<LiveUnit, 'suffix' | 'label'>): string => (u.suffix === '0000' ? '整戶' : (u.label ?? u.suffix));

const caseNameOf = (kind: string) => (kind in BUSINESS_DEFINITIONS ? BUSINESS_DEFINITIONS[kind as CaseKind].caseName : kind);

function ownerFacts(c: LiveCase): OwnerCaseFacts {
  return {
    caseId: c.id,
    caseKind: c.caseKind,
    state: c.state,
    rentalUnitIds: c.rentalUnitIds,
    hostOrgName: c.hostOrgName,
    termStart: c.termStart,
    termEnd: c.termEnd,
    // 出租方式與流動狀況只看案件種類、狀態與經營方式；文件與當事人的進度不在這一頁
    conditions: { businessType: c.businessType, brokered: false, coOwned: false },
    targetCount: c.rentalUnitIds.length,
    filledSeats: [],
    authorityConfirmed: false,
    prerequisites: [],
    documents: [],
  };
}

function subleaseFacts(c: LiveCase, rentalUnitId: string): OwnerSubleaseFacts {
  return { caseId: c.id, rentalUnitId, operatorName: c.hostOrgName, state: c.state, termStart: c.termStart ?? '', termEnd: c.termEnd ?? '', notifiedOn: null, sublesseeName: null };
}

const termText = (c: Pick<LiveCase, 'termStart' | 'termEnd'>) => (c.termStart && c.termEnd ? `${c.termStart} 至 ${c.termEnd}` : null);

function lineOf(c: LiveCase): AssetCaseLine {
  return { kind: c.caseKind, caseName: caseNameOf(c.caseKind), state: c.state, stateLabel: statusPresentation('case', c.state).label, host: c.hostOrgName, term: termText(c) };
}

/**
 * 健康度：帳務與修繕還沒寫進資料庫，所以只分「沒有業務」和「正常」，正常的字註明只依案件判斷。
 * 有風險與需要注意要等帳務與修繕的資料才推導得出來。
 */
function healthOf(openCaseCount: number): { label: string; factValue: string } {
  if (openCaseCount === 0) return { label: ASSET_HEALTH_LABEL.no_business, factValue: ASSET_HEALTH_LABEL.no_business };
  return { label: ASSET_HEALTH_LABEL.on_track, factValue: `${ASSET_HEALTH_LABEL.on_track}（尚未納入帳務與修繕）` };
}

export function buildLiveAssetDetail(input: LiveAssetInput, today: string): AssetDetailView {
  const units = [...input.units].sort((a, b) => a.suffix.localeCompare(b.suffix));
  const labelOf = new Map(units.map((u) => [u.rentalUnitId, unitLabelOf(u)]));
  const onUnits = input.cases.filter((c) => c.rentalUnitIds.some((id) => labelOf.has(id)));
  const open = (c: LiveCase) => !ENDED_CASE_STATES.has(c.state);

  const retired = new Set(input.retiredUnitIds ?? []);
  const assetUnits: AssetUnit[] = units.filter((u) => !retired.has(u.rentalUnitId)).map((u) => {
    const here = onUnits.filter((c) => c.rentalUnitIds.includes(u.rentalUnitId));
    const view = caseModel.deriveOwnerUnitView(
      { rentalUnitId: u.rentalUnitId, cases: here.filter((c) => c.caseKind !== 'sublease').map(ownerFacts), subleases: here.filter((c) => c.caseKind === 'sublease').map((c) => subleaseFacts(c, u.rentalUnitId)) },
      new Date(`${today}T04:00:00Z`),
    );
    return {
      label: unitLabelOf(u),
      flow: deriveFlowStatus(
        view,
        input.publicListingUnitIds.has(u.rentalUnitId),
        input.outsideFlow?.get(u.rentalUnitId) ?? null,
        lesseeFactsOf(here.map((c) => ({ kind: c.caseKind, state: c.state, termEnd: c.termEnd, hostOrgId: c.hostOrgId })), input.viewer?.orgId, new Date(`${today}T04:00:00Z`)),
      ),
      rentalMode: view.rentalMode ? RENTAL_MODE_LABEL[view.rentalMode] : null,
      cases: here
        .filter(open)
        .sort((a, b) => CASE_KIND_ORDER.indexOf(a.caseKind) - CASE_KIND_ORDER.indexOf(b.caseKind) || a.id.localeCompare(b.id))
        .map(lineOf),
      movables: input.movables.filter((m) => m.rentalUnitId === u.rentalUnitId && !m.service).map((m) => ({ name: m.name, quantity: m.quantity })),
    };
  });

  // 被取代的整戶不單獨出租，不列成租賃單位（GLOSSARY：租賃單位是可單獨出租的單位；與資產列表、資產總覽一致）。
  // 它上面還沒結束的案件列在「整戶上的案件」，也仍在案件時間軸與案件數裡
  const wholeCases: AssetWholeCase[] = onUnits
    .filter((c) => open(c) && isWholeCaseVisible(c, input.viewer) && c.rentalUnitIds.some((id) => retired.has(id)))
    .sort((a, b) => CASE_KIND_ORDER.indexOf(a.caseKind) - CASE_KIND_ORDER.indexOf(b.caseKind) || a.id.localeCompare(b.id))
    .map((c) => ({ id: c.id, ...lineOf(c) }));

  // 被取代的整戶自己的出租方式（和「整戶上的案件」同一個可見範圍）：先寫整戶的安排，再寫各租賃單位的；沒有安排時不寫整戶
  const wholeModes = [
    ...new Set(
      units.flatMap((u) => {
        if (!retired.has(u.rentalUnitId)) return [];
        const here = onUnits.filter((c) => c.rentalUnitIds.includes(u.rentalUnitId) && isWholeCaseVisible(c, input.viewer));
        const view = caseModel.deriveOwnerUnitView(
          { rentalUnitId: u.rentalUnitId, cases: here.filter((c) => c.caseKind !== 'sublease').map(ownerFacts), subleases: here.filter((c) => c.caseKind === 'sublease').map((c) => subleaseFacts(c, u.rentalUnitId)) },
          new Date(`${today}T04:00:00Z`),
        );
        return view.rentalMode ? [RENTAL_MODE_LABEL[view.rentalMode]] : [];
      }),
    ),
  ];

  const entries: AssetDetailEntry[] = onUnits.map((c) => {
    const state = statusPresentation('case', c.state);
    return {
      id: c.id,
      kind: c.caseKind,
      caseName: caseNameOf(c.caseKind),
      state: c.state,
      stateLabel: state.label,
      stateTone: state.tone,
      host: c.hostOrgName,
      term: termText(c),
      termStart: c.termStart,
      termEnd: c.termEnd,
      units: c.rentalUnitIds.flatMap((id) => labelOf.get(id) ?? []),
    };
  });

  const movables: AssetDetailMovable[] = input.movables
    .filter((m) => labelOf.has(m.rentalUnitId))
    .map((m) => ({ name: m.name, quantity: m.quantity, service: m.service, place: labelOf.get(m.rentalUnitId)!, holding: movableHoldingText(m.holders) }));

  const health = healthOf(onUnits.filter(open).length);
  const managers = caseModel.deriveManagers(onUnits.map((c) => ({ caseKind: c.caseKind, state: c.state, hostOrgName: c.hostOrgName })));
  const sizeText = input.size === null ? input.type : `${input.type} ${input.size} 坪`;
  const holdingLines: AssetFact[] = input.holding ? holdingFacts(input.holding) : [{ label: '所有權人', value: '不顯示（受託管理的物件，或所有權還沒核對）' }];
  const facts: AssetFact[] = [
    { label: '健康度', value: health.factValue },
    { label: '地址', value: input.address },
    { label: '型態與坪數', value: sizeText },
    ...holdingLines,
    { label: '管理方', value: managersText(managers) },
    // legacy-term-ok: 「出租方式」是 ADR-0104 決議 1 的詞，不是舊用詞「出租方」
    { label: '出租方式', value: wholeModes.length > 0 ? `整戶：${wholeModes.join('、')}；各租賃單位：${rentalModeSummary(assetUnits)}` : rentalModeSummary(assetUnits) },
    { label: '動產', value: movablesText(movables) },
  ];

  return {
    id: input.id,
    title: input.address,
    healthLabel: health.label,
    healthReasons: [],
    facts,
    units: assetUnits,
    ...(wholeCases.length > 0 ? { wholeCases } : {}),
    timeline: groupTimeline(entries, today),
    caseCount: entries.length,
    movables,
    actions: input.availableKinds.map((kind) => ({ kind, label: `新增${caseNameOf(kind)}` })),
  };
}

