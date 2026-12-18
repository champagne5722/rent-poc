import type { CaseKind, CaseState } from '../case-model';
import { ENDED_CASE_STATES } from '../asset-list/actions';
import type { AssetHealth } from '../asset-list/row';

// 真實資料的資產健康度（#916）。規則同示範資料規格 4.3（docs/research/rebuild-845/mock-data-spec-2026-12-17.md）：
// 有風險：租金逾期、空置超過 60 天、退租後押金結算超過 30 天。需要注意：租約 60 天內到期而沒有續約、空置 30 到 60 天、修繕超過 14 天、確認當事人卡住超過 7 天、代收租金超過約定日。
// 輸入是從資料庫讀出的案件與修繕（load.ts）。租金逾期、押金結算、確認當事人卡住、代收交付逾期的來源（應收期別、點交、案件步驟）還沒有寫入資料庫，
// 所以這裡不判斷這四種，列在 #916 的缺口清單。純函式，不讀資料庫、不讀時鐘。

export interface UnitHealthCase {
  kind: CaseKind;
  state: CaseState;
  termStart: string | null;
  termEnd: string | null;
}

export interface UnitHealthFacts {
  unitId: string;
  /** 這個租賃單位上讀得到的全部案件，含已結束的。 */
  cases: readonly UnitHealthCase[];
  /** 未完成的修繕（已報修、處理中）的報修日，YYYY-MM-DD。 */
  openRepairDates: readonly string[];
}

export const VACANCY_ATTENTION_DAYS = 30;
export const VACANCY_RISK_DAYS = 60;
export const EXPIRY_WARNING_DAYS = 60;
export const REPAIR_OVERDUE_DAYS = 14;

type Signal = 'vacancy_over_60' | 'lease_expiring' | 'vacancy_30_to_60' | 'repair_over_14';
const SIGNAL_ORDER: readonly Signal[] = ['vacancy_over_60', 'lease_expiring', 'vacancy_30_to_60', 'repair_over_14'];

const isLeaseLike = (c: UnitHealthCase) => c.kind === 'lease' || c.kind === 'sublease';

export function daysBetween(from: string, to: string): number {
  const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

/** 租賃單位的空置天數。有生效中的租約涵蓋今天時是 null；沒有結束過的租約，推算不出起日，也是 null。 */
function vacancyDays(cases: readonly UnitHealthCase[], today: string): number | null {
  const leases = cases.filter(isLeaseLike);
  const covering = leases.some((c) => (c.state === 'active' || c.state === 'move_out') && c.termStart !== null && c.termEnd !== null && c.termStart <= today && today <= c.termEnd);
  if (covering) return null;
  const ends = leases.filter((c) => (c.state === 'closed' || c.state === 'settling' || c.state === 'move_out') && c.termEnd !== null && c.termEnd <= today).map((c) => c.termEnd as string);
  if (ends.length === 0) return null;
  return daysBetween(ends.reduce((a, b) => (a > b ? a : b)), today);
}

const ON_TRACK_REASON = '沒有逾期、空置、修繕或到期的問題';
const NO_BUSINESS_REASON = '目前沒有進行中的案件';

/** 一個物件的健康度與原因。pendingMovables 是放在這個物件裡、歸屬待確認的動產數；它寫進原因，不影響健康度。 */
export function derivePropertyHealth(units: readonly UnitHealthFacts[], pendingMovables: number, today: string): { health: AssetHealth; reasons: string[] } {
  const signals = new Set<Signal>();
  // 每個空置訊號各記自己那一級最長的天數，原因的天數才不會和它的級距矛盾
  const vacancy: { risk: number; attention: number } = { risk: 0, attention: 0 };

  for (const u of units) {
    const v = vacancyDays(u.cases, today);
    if (v !== null && v > VACANCY_RISK_DAYS) {
      signals.add('vacancy_over_60');
      vacancy.risk = Math.max(vacancy.risk, v);
    } else if (v !== null && v >= VACANCY_ATTENTION_DAYS) {
      signals.add('vacancy_30_to_60');
      vacancy.attention = Math.max(vacancy.attention, v);
    }

    for (const c of u.cases) {
      if (!isLeaseLike(c) || c.state !== 'active' || c.termEnd === null) continue;
      const left = daysBetween(today, c.termEnd);
      // 同一個租賃單位上另有草稿、簽署中或進行中的租賃或轉租案件，就算有續約或新案件
      const successor = u.cases.some((o) => o !== c && isLeaseLike(o) && (o.state === 'draft' || o.state === 'signing' || o.state === 'active'));
      if (left >= 0 && left <= EXPIRY_WARNING_DAYS && !successor) signals.add('lease_expiring');
    }
    if (u.openRepairDates.some((d) => daysBetween(d, today) > REPAIR_OVERDUE_DAYS)) signals.add('repair_over_14');
  }

  const text: Record<Signal, string> = {
    vacancy_over_60: `租賃單位空置超過 60 天（空置 ${vacancy.risk} 天）`,
    lease_expiring: '租約 60 天內到期，還沒有續約或新的案件',
    vacancy_30_to_60: `租賃單位空置 30 到 60 天（空置 ${vacancy.attention} 天）`,
    repair_over_14: '修繕開了超過 14 天還沒完成',
  };
  const hasBusiness = units.some((u) => u.cases.some((c) => !ENDED_CASE_STATES.has(c.state)));
  const health: AssetHealth = signals.has('vacancy_over_60') ? 'at_risk' : signals.size > 0 ? 'attention' : hasBusiness ? 'on_track' : 'no_business';
  const reasons = SIGNAL_ORDER.filter((s) => signals.has(s)).map((s) => text[s]);
  if (pendingMovables > 0) reasons.push(`有 ${pendingMovables} 件動產歸屬待確認（不影響健康度）`);
  // 沒有任何原因時，derive 會補上預設原因；這裡也先補，讓單獨使用的呼叫端拿到完整的結果
  if (reasons.length === 0) reasons.push(health === 'no_business' ? NO_BUSINESS_REASON : ON_TRACK_REASON);
  return { health, reasons };
}
