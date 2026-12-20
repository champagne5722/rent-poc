import { REPAIR_OVERDUE_DAYS, VACANCY_ATTENTION_DAYS, VACANCY_RISK_DAYS, EXPIRY_WARNING_DAYS, type HealthCase } from '../asset-list/live-health';
import type { CaseKind } from '../case-model';
import { daysBetween } from '../owner-overview';
import type { RegistrationStep } from '../types';

// 資產總覽第二版的資料（#828、#889）：每件不動產帶四種事實，畫面的每一段都由它們組出來。
//   租賃單位  有沒有出租；空置的單位空了幾天
//   修繕      未完成的修繕紀錄，報修到今天幾天
//   租約      生效中的租約哪一天到期、剩幾天、有沒有接續的案件
//   簽署      簽署中的契約是哪一種、輪到誰簽、送簽到今天幾天
// 資料庫（load.ts）與示範資料（demo-seed/mock-data/asset-overview.ts）各自產生同樣的形狀。
// 門檻沿用資產列表的同一組常數（asset-list/live-health.ts），兩頁對同一件不動產才不會說不同的話。
// 只有事實與數字：沒有承租人姓名、估值、報酬率與投資建議（P0-20 規則 5）。

/** 總覽列出幾天內到期的租約。 */
export const LEASE_ENDING_WINDOW_DAYS = 90;

/** 契約輪到哪一方簽：甲方、乙方，或執業人員。稱謂依契約種類決定（labels 的 signerRoleTitle）。 */
export type SigningTurn = 'party_a' | 'party_b' | 'practitioner';

export interface OverviewUnit {
  /** 分租單位的名稱；整戶是 null。 */
  label: string | null;
  rented: boolean;
  /** 空置天數。出租中，或算不出從哪一天起空著時是 null。 */
  vacantDays: number | null;
}

export interface OverviewRepair {
  unitLabel: string | null;
  /** 報修到今天的天數。 */
  openDays: number;
}

export interface OverviewLease {
  unitLabel: string | null;
  /** 到期日，臺北日期 YYYY-MM-DD。 */
  endsOn: string;
  daysLeft: number;
  /** 同一個租賃單位已有草稿、簽署中或生效中的另一件租約。 */
  renewing: boolean;
}

export interface OverviewSigning {
  unitLabel: string | null;
  contract: CaseKind;
  turn: SigningTurn;
  /** 送簽到今天的天數；讀不到送簽日時是 null。 */
  sentDaysAgo: number | null;
}

export interface OverviewProperty {
  id: string;
  address: string;
  /** 點一列開到哪裡；開不了是 null。 */
  href: string | null;
  /** 還沒成立的登錄申請寫目前的步驟；成立的物件是 null。 */
  registration: RegistrationStep | null;
  units: OverviewUnit[];
  repairs: OverviewRepair[];
  leases: OverviewLease[];
  signings: OverviewSigning[];
}

export interface AssetOverviewFacts {
  properties: OverviewProperty[];
  /** 使用中的實體動產件數。不再使用的動產與服務（網路、第四台）不算。 */
  movables: number;
}

export const EMPTY_ASSET_OVERVIEW: AssetOverviewFacts = { properties: [], movables: 0 };

const isLeaseLike = (c: HealthCase) => c.kind === 'lease' || c.kind === 'master_lease' || c.kind === 'sublease';

/** 一個租賃單位上生效中、今天以後到期的租約。接續的案件與資產列表的健康度用同一條判斷。 */
export function activeLeasesOf(cases: readonly HealthCase[], today: string): Omit<OverviewLease, 'unitLabel'>[] {
  return cases
    .filter(isLeaseLike)
    .filter((c) => c.state === 'active' && c.termEnd !== null && daysBetween(today, c.termEnd) >= 0)
    .map((c) => ({
      endsOn: c.termEnd as string,
      daysLeft: daysBetween(today, c.termEnd as string),
      renewing: cases.some((o) => o !== c && isLeaseLike(o) && (o.state === 'draft' || o.state === 'signing' || o.state === 'active')),
    }));
}

/** 要處理的一件事：一件不動產加一個帶數字的事實。 */
export type TodoFact =
  | { kind: 'vacant'; days: number; urgent: boolean }
  | { kind: 'repair-open'; days: number; urgent: false }
  | { kind: 'lease-ending'; daysLeft: number; urgent: false };

export interface OverviewTodo {
  property: OverviewProperty;
  unitLabel: string | null;
  fact: TodoFact;
}

const KIND_ORDER: Record<TodoFact['kind'], number> = { 'lease-ending': 0, 'repair-open': 1, vacant: 2 };
/** 同一種事裡哪一件先：快到期的、拖得久的排前面。 */
const weight = (f: TodoFact) => (f.kind === 'lease-ending' ? f.daysLeft : -f.days);

/**
 * 要處理的事，依嚴重程度排序：空置超過 60 天的最前面；其餘依序是快到期又沒有接續案件的租約、報修超過 14 天還沒完成的修繕、空置 30 到 60 天。
 * 同一種事裡，快到期的與拖得久的在前。
 */
export function todosOf(facts: AssetOverviewFacts): OverviewTodo[] {
  const out: OverviewTodo[] = [];
  for (const property of facts.properties) {
    for (const u of property.units) {
      if (!u.rented && u.vacantDays !== null && u.vacantDays >= VACANCY_ATTENTION_DAYS) {
        out.push({ property, unitLabel: u.label, fact: { kind: 'vacant', days: u.vacantDays, urgent: u.vacantDays > VACANCY_RISK_DAYS } });
      }
    }
    for (const r of property.repairs) {
      if (r.openDays > REPAIR_OVERDUE_DAYS) out.push({ property, unitLabel: r.unitLabel, fact: { kind: 'repair-open', days: r.openDays, urgent: false } });
    }
    for (const l of property.leases) {
      if (l.daysLeft <= EXPIRY_WARNING_DAYS && !l.renewing) out.push({ property, unitLabel: l.unitLabel, fact: { kind: 'lease-ending', daysLeft: l.daysLeft, urgent: false } });
    }
  }
  return out.sort(
    (a, b) =>
      Number(b.fact.urgent) - Number(a.fact.urgent) ||
      KIND_ORDER[a.fact.kind] - KIND_ORDER[b.fact.kind] ||
      weight(a.fact) - weight(b.fact) ||
      a.property.address.localeCompare(b.property.address, 'zh-Hant'),
  );
}

/** 90 天內到期的租約，由近到遠。 */
export function endingLeasesOf(facts: AssetOverviewFacts): { property: OverviewProperty; lease: OverviewLease }[] {
  return facts.properties
    .flatMap((property) => property.leases.filter((l) => l.daysLeft <= LEASE_ENDING_WINDOW_DAYS).map((lease) => ({ property, lease })))
    .sort((a, b) => a.lease.daysLeft - b.lease.daysLeft || a.property.address.localeCompare(b.property.address, 'zh-Hant'));
}

/** 簽署中的契約，送簽最久的在前；讀不到送簽日的排最後。 */
export function signingsOf(facts: AssetOverviewFacts): { property: OverviewProperty; signing: OverviewSigning }[] {
  return facts.properties
    .flatMap((property) => property.signings.map((signing) => ({ property, signing })))
    .sort((a, b) => (b.signing.sentDaysAgo ?? -1) - (a.signing.sentDaysAgo ?? -1) || a.property.address.localeCompare(b.property.address, 'zh-Hant'));
}

/** 四個數字：出租中與空置的租賃單位數、90 天內到期的租約數、未完成的修繕件數。只算成立的物件。 */
export function countsOf(facts: AssetOverviewFacts): { rented: number; vacant: number; endingLeases: number; openRepairs: number } {
  const units = facts.properties.flatMap((p) => p.units);
  return {
    rented: units.filter((u) => u.rented).length,
    vacant: units.filter((u) => !u.rented).length,
    endingLeases: endingLeasesOf(facts).length,
    openRepairs: facts.properties.reduce((n, p) => n + p.repairs.length, 0),
  };
}
