import { caseModel, type CaseKind, type CaseState, type OwnerUnitView } from '../case-model';

// 租賃單位的流動狀況（#873 決定 6）：出租中、招租中、待轉租（#1323）、閒置。
// 它是由案件與刊登推導出來的畫面詞，不是資產上的狀態欄；資料庫與示範資料都不存它。
// 輸入是 case-model 的屋主租賃單位檢視（owner-view）、「這個租賃單位有沒有公開中的刊登」、別的組織造成的狀況碼，
// 以及「看的人是不是承租這個單位的包租業者」（待轉租只有這種人看得到）。

export type FlowStatus = 'renting' | 'letting' | 'awaiting_sublease' | 'idle';

/**
 * 別的組織造成的狀況碼（#1114，資料庫 registry.unit_outside_flow）：
 * rented 是單位上有別人的租賃案件或包租案件生效中或退租中，listed 是屋主自己有公開中的刊登。
 * 只有碼，沒有案件、組織與期間；不說是租賃還是包租。
 */
export type OutsideFlow = 'rented' | 'listed';

export const FLOW_STATUS_ORDER: readonly FlowStatus[] = ['renting', 'letting', 'awaiting_sublease', 'idle'];

export const FLOW_STATUS_LABEL: Record<FlowStatus, string> = {
  renting: '出租中',
  letting: '招租中',
  awaiting_sublease: '待轉租',
  idle: '閒置',
};

/**
 * 看的人是承租這個單位的包租業者時，才帶的事實（#1323）。屋主與其他業者是 null。
 * subleaseBeforeActive：這個單位上有看的人主辦、草擬中或簽署中的轉租契約。
 */
export interface LesseeFacts {
  subleaseBeforeActive: boolean;
}

/**
 * 看的人是不是承租這個單位的包租業者：自己主辦的包租案件生效中，而且租期還沒屆滿（isCaseInForce：狀態是生效中，迄日含當天還沒過）。
 * 退租中、簽署中、已結束都不算。租期屆滿不轉移狀態（ADR-0016），所以屆滿的包租看迄日，不再是待轉租。
 * cases 是這個租賃單位上讀得到的案件；hostOrgId 沒給的案件不算是自己主辦的。now 是今天（呼叫端傳入，臺北日期由 isCaseInForce 算）。
 */
export function lesseeFactsOf(
  cases: readonly { kind: CaseKind; state: CaseState; termEnd: string | null; hostOrgId?: string }[],
  viewerOrgId: string | null | undefined,
  now: Date,
): LesseeFacts | null {
  if (!viewerOrgId) return null;
  if (!cases.some((c) => c.kind === 'master_lease' && c.hostOrgId === viewerOrgId && caseModel.isCaseInForce({ caseKind: c.kind, state: c.state, termEnd: c.termEnd }, now))) return null;
  return { subleaseBeforeActive: cases.some((c) => c.kind === 'sublease' && c.hostOrgId === viewerOrgId && (c.state === 'draft' || c.state === 'signing')) };
}

/**
 * 出租中：租約或包租約生效中、退租中，或已轉租；或別的組織造成的 rented（讀不到那件案件時，只知道有一件）。
 * 招租中：不是出租中，而且有公開刊登（含屋主的刊登 listed）、草擬或簽署中的租約，或簽署中與生效中的委託租賃。
 * 其餘是閒置。
 * 待轉租（#1323）：只對承租這個單位的包租業者（lessee 不是 null）。包租生效，沒有轉租（生效中與退租中都沒有），
 * 也沒有招租（公開刊登、草擬或簽署中的轉租與租約、委託租賃）時，業者看到待轉租，不是出租中。
 * 有招租的業者看到招租中；轉租生效中或退租中的業者看到出租中。屋主與其他業者的結果不變。
 * 流動狀況的推導只有這一個函式：自己讀得到的案件與刊登、別的組織造成的狀況碼，三種來源都進這裡（#1114）。
 */
export function deriveFlowStatus(view: OwnerUnitView, hasPublicListing: boolean, outside: OutsideFlow | null = null, lessee: LesseeFacts | null = null): FlowStatus {
  const inForce = (state: string) => state === 'active' || state === 'move_out';
  const rentedWithoutMasterLease = view.rent.cases.some((c) => inForce(c.state)) || view.subleases.length > 0 || outside === 'rented';
  const letting =
    hasPublicListing ||
    outside === 'listed' ||
    view.rent.cases.some((c) => c.state === 'draft' || c.state === 'signing') ||
    view.entrust.cases.some((c) => c.caseKind === 'letting_mandate' && (c.state === 'signing' || c.state === 'active'));
  if (lessee) {
    if (rentedWithoutMasterLease) return 'renting';
    return letting || lessee.subleaseBeforeActive ? 'letting' : 'awaiting_sublease';
  }
  const renting = rentedWithoutMasterLease || view.entrust.cases.some((c) => c.caseKind === 'master_lease' && inForce(c.state));
  if (renting) return 'renting';
  return letting ? 'letting' : 'idle';
}

/** 一個物件底下各流動狀況的租賃單位數。 */
export function flowSummaryOf(statuses: readonly FlowStatus[]): Record<FlowStatus, number> {
  const out: Record<FlowStatus, number> = { renting: 0, letting: 0, awaiting_sublease: 0, idle: 0 };
  for (const s of statuses) out[s] += 1;
  return out;
}

/** 「出租中 2・招租中 1・待轉租 1・閒置 1」。數量是 0 的狀況不寫。 */
export function flowSummaryText(summary: Record<FlowStatus, number>): string {
  return FLOW_STATUS_ORDER.filter((s) => summary[s] > 0)
    .map((s) => `${FLOW_STATUS_LABEL[s]} ${summary[s]}`)
    .join('・');
}

/** 摘要裡「租賃單位」段的篩選：只留該流動狀況的單位；沒選（null）時全留。 */
export function onlyWithFlow<T extends { flow: FlowStatus }>(units: readonly T[], only: FlowStatus | null): T[] {
  return only === null ? [...units] : units.filter((u) => u.flow === only);
}

/** 點狀況數字：再點同一個是取消，點別的是換成別的。 */
export function nextFlowFilter(current: FlowStatus | null, clicked: FlowStatus): FlowStatus | null {
  return current === clicked ? null : clicked;
}
