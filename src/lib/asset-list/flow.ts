import type { OwnerUnitView } from '../case-model';

// 租賃單位的流動狀況（#873 決定 6）：出租中、招租中、閒置。
// 它是由案件與刊登推導出來的畫面詞，不是資產上的狀態欄；資料庫與示範資料都不存它。
// 輸入是 case-model 的屋主租賃單位檢視（owner-view）與「這個租賃單位有沒有公開中的刊登」。

export type FlowStatus = 'renting' | 'letting' | 'idle';

/**
 * 別的組織造成的狀況碼（#1114，資料庫 registry.unit_outside_flow）：
 * rented 是單位上有別人的租賃案件或包租案件生效中或退租中，listed 是屋主自己有公開中的刊登。
 * 只有碼，沒有案件、組織與期間；不說是租賃還是包租。
 */
export type OutsideFlow = 'rented' | 'listed';

export const FLOW_STATUS_ORDER: readonly FlowStatus[] = ['renting', 'letting', 'idle'];

export const FLOW_STATUS_LABEL: Record<FlowStatus, string> = {
  renting: '出租中',
  letting: '招租中',
  idle: '閒置',
};

/**
 * 出租中：租約或包租約生效中、退租中，或已轉租；或別的組織造成的 rented（讀不到那件案件時，只知道有一件）。
 * 招租中：不是出租中，而且有公開刊登（含屋主的刊登 listed）、草擬或簽署中的租約，或簽署中與生效中的委託租賃。
 * 其餘是閒置。
 * 流動狀況的推導只有這一個函式：自己讀得到的案件與刊登、別的組織造成的狀況碼，三種來源都進這裡（#1114）。
 */
export function deriveFlowStatus(view: OwnerUnitView, hasPublicListing: boolean, outside: OutsideFlow | null = null): FlowStatus {
  const inForce = (state: string) => state === 'active' || state === 'move_out';
  const renting =
    view.rent.cases.some((c) => inForce(c.state)) ||
    view.entrust.cases.some((c) => c.caseKind === 'master_lease' && inForce(c.state)) ||
    view.subleases.length > 0 ||
    outside === 'rented';
  if (renting) return 'renting';
  const letting =
    hasPublicListing ||
    outside === 'listed' ||
    view.rent.cases.some((c) => c.state === 'draft' || c.state === 'signing') ||
    view.entrust.cases.some((c) => c.caseKind === 'letting_mandate' && (c.state === 'signing' || c.state === 'active'));
  return letting ? 'letting' : 'idle';
}

/** 一個物件底下各流動狀況的租賃單位數。 */
export function flowSummaryOf(statuses: readonly FlowStatus[]): Record<FlowStatus, number> {
  const out: Record<FlowStatus, number> = { renting: 0, letting: 0, idle: 0 };
  for (const s of statuses) out[s] += 1;
  return out;
}

/** 「出租中 2・招租中 1・閒置 1」。數量是 0 的狀況不寫。 */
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
