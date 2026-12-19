import type { CaseKind, CaseState } from '../case-model';
import { daysBetween } from '../owner-overview';
import { getRule } from '../my-todo/deadline-rules';
import type { AssetHealth } from './row';

// 真實資料的資產健康度（#912，規格 4.3）。只依資料庫已有的資料推導：案件與租期、公開中刊登的發布日、未完成的修繕（#937）。
// 帳務逾期、確認當事人卡住、押金結算逾期、代收交付逾期的資料還沒寫進資料庫（#856 第二批），所以這幾項不評，
// 不會因為沒有資料就當成沒問題以外的任何結論；畫面在頁首說明這件事。純函式，今天的日期由呼叫端傳入。

export const EXPIRY_WARNING_DAYS = getRule('lease-expiring').soonWindowDays ?? 60;
export const VACANCY_ATTENTION_DAYS = 30;
export const VACANCY_RISK_DAYS = 60;
export const REPAIR_OVERDUE_DAYS = 14;

export interface HealthCase {
  kind: CaseKind;
  state: CaseState;
  termStart: string | null;
  termEnd: string | null;
}

export interface LiveHealthInput {
  /** 臺北日期 YYYY-MM-DD。 */
  today: string;
  ownershipChanged: boolean;
  unconfirmedMovables: number;
  /**
   * 每個租賃單位上讀得到的案件。listedSince 是單位公開中刊登的發布日（臺北日期），沒有刊登時省略；
   * openRepairs 是未完成的修繕紀錄的報修日。
   */
  units: readonly { cases: readonly HealthCase[]; listedSince?: string | null; openRepairs?: readonly string[] }[];
}

/** 沒有任何問題訊號時的原因。資產列表與資產總覽都顯示它（#963）。 */
export const ON_TRACK_REASON = '沒有逾期、空置、修繕或到期的問題';
export const NO_BUSINESS_REASON = '目前沒有進行中的案件';

export interface LiveHealth {
  level: Exclude<AssetHealth, 'not_established'>;
  reasons: string[];
}

const isLeaseLike = (c: HealthCase) => c.kind === 'lease' || c.kind === 'master_lease' || c.kind === 'sublease';
const ENDED: ReadonlySet<CaseState> = new Set(['closed', 'terminated', 'expired', 'aborted']);

/**
 * 租賃單位的空置天數：沒有生效中的租約時，從最後一件已結束或退租的租約的結束日起算。
 * 沒有這樣的租約時（從沒出租過），從單位公開中刊登的發布日起算（#937）：刊登招租表示單位至少從那天起空著。
 * 兩者都沒有是 null。
 */
export function vacancyDaysOf(cases: readonly HealthCase[], today: string, listedSince: string | null = null): number | null {
  const lease = cases.filter(isLeaseLike);
  const covering = lease.some(
    (c) => (c.state === 'active' || c.state === 'move_out') && (c.termStart === null || c.termStart <= today) && (c.termEnd === null || today <= c.termEnd),
  );
  if (covering) return null;
  const ends = lease.filter((c) => (c.state === 'closed' || c.state === 'settling' || c.state === 'move_out') && c.termEnd !== null && c.termEnd <= today).map((c) => c.termEnd as string);
  if (ends.length > 0) return daysBetween(ends.reduce((a, b) => (a > b ? a : b)), today);
  if (listedSince !== null && listedSince <= today) return daysBetween(listedSince, today);
  return null;
}

export function liveHealthOf(input: LiveHealthInput): LiveHealth {
  const risk: string[] = [];
  const attention: string[] = [];
  const vacancies = input.units.map((u) => vacancyDaysOf(u.cases, input.today, u.listedSince ?? null)).filter((v): v is number => v !== null);
  // 每一級各寫自己那一級最長的天數，原因的天數才不會和它的級距矛盾
  const riskDays = vacancies.filter((v) => v > VACANCY_RISK_DAYS);
  const attentionDays = vacancies.filter((v) => v >= VACANCY_ATTENTION_DAYS && v <= VACANCY_RISK_DAYS);
  if (riskDays.length > 0) risk.push(`租賃單位空置超過 ${VACANCY_RISK_DAYS} 天（空置 ${Math.max(...riskDays)} 天）`);
  if (attentionDays.length > 0) attention.push(`租賃單位空置 ${VACANCY_ATTENTION_DAYS} 到 ${VACANCY_RISK_DAYS} 天（空置 ${Math.max(...attentionDays)} 天）`);

  const expiring = input.units.some((u) =>
    u.cases.filter(isLeaseLike).some((c) => {
      if (c.state !== 'active' || c.termEnd === null) return false;
      const left = daysBetween(input.today, c.termEnd);
      const successor = u.cases.some((o) => o !== c && isLeaseLike(o) && (o.state === 'draft' || o.state === 'signing' || o.state === 'active'));
      return left >= 0 && left <= EXPIRY_WARNING_DAYS && !successor;
    }),
  );
  if (expiring) attention.push(`租約 ${EXPIRY_WARNING_DAYS} 天內到期，還沒有續約或新的案件`);
  if (input.units.some((u) => (u.openRepairs ?? []).some((on) => daysBetween(on, input.today) > REPAIR_OVERDUE_DAYS))) {
    attention.push(`修繕開了超過 ${REPAIR_OVERDUE_DAYS} 天還沒完成`);
  }
  if (input.ownershipChanged) attention.push('所有權已變更，需要重新核對文件');

  const hasBusiness = input.units.some((u) => u.cases.some((c) => !ENDED.has(c.state)));
  const level = risk.length > 0 ? 'at_risk' : attention.length > 0 ? 'attention' : hasBusiness ? 'on_track' : 'no_business';
  const reasons = [...risk, ...attention];
  if (input.unconfirmedMovables > 0) reasons.push(`有 ${input.unconfirmedMovables} 件動產歸屬待確認（不影響健康度）`);
  if (reasons.length === 0) reasons.push(level === 'no_business' ? NO_BUSINESS_REASON : ON_TRACK_REASON);
  return { level, reasons };
}
