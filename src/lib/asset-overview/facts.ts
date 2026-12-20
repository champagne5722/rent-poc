import { REPAIR_OVERDUE_DAYS, VACANCY_ATTENTION_DAYS, VACANCY_RISK_DAYS, EXPIRY_WARNING_DAYS, type HealthCase } from '../asset-list/live-health';
import type { CaseKind } from '../case-model';
import { daysBetween } from '../owner-overview';
import type { RegistrationStep } from '../types';

// 資產總覽第三版的資料（#828、#889）：從整個資產管理的角度看，三類資產各帶自己的事實，畫面的每一段都由它們組出來。
//   不動產    租賃單位有沒有出租、空了幾天；有沒有生效中的委託管理或包租案件；登錄申請的步驟與申請到今天幾天
//   動產與服務 使用中的每一筆：類別、性質、有沒有放在租賃單位裡
//   修繕      物件與動產未完成的修繕紀錄，報修到今天幾天
//   合約      生效中的合約份數；簽署中的是哪一種、輪到誰簽、送簽到今天幾天；生效中的租約哪一天到期、剩幾天、有沒有接續的案件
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
  /** 修的是哪一件動產；修的是房子本身，或紀錄沒有連到動產時是 null。 */
  movableId: string | null;
}

export interface OverviewLease {
  unitLabel: string | null;
  /** 哪一種契約：租賃、包租或轉租。 */
  contract: CaseKind;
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
  /** 登錄申請提出到今天的天數；成立的物件，或讀不到申請日時是 null。 */
  registrationDays: number | null;
  /** 有生效中的委託管理或包租案件。 */
  entrusted: boolean;
  units: OverviewUnit[];
  repairs: OverviewRepair[];
  leases: OverviewLease[];
  signings: OverviewSigning[];
}

/** 使用中的一筆動產或服務。算的是筆數，不是數量的加總，與資產列表的「動產」「服務」檢視相同。 */
export interface OverviewMovable {
  id: string;
  /** 名稱：種類，加上使用者取的名字。 */
  title: string;
  /** 類別的名稱，例如家電、家具。類別是組織能自己新增的資料。 */
  category: string;
  /** 種類的名稱，例如冷氣、網路。 */
  kind: string;
  /** 類別的性質：實體是動產，服務（網路、第四台）是服務。 */
  nature: 'physical' | 'service';
  /** 有沒有放在租賃單位裡。 */
  inUnit: boolean;
  /** 放在哪裡：「物件地址 › 分租單位」。沒有放在租賃單位裡，或那個租賃單位讀不到時是 null。 */
  place: string | null;
  /** 未完成的修繕。 */
  repairs: { openDays: number }[];
}

export interface AssetOverviewFacts {
  properties: OverviewProperty[];
  /** 使用中的動產與服務。不再使用的不在內。 */
  movables: OverviewMovable[];
  /** 生效中的合約份數：已完成簽署，而且所屬的案件生效中。 */
  activeContracts: number;
}

export const EMPTY_ASSET_OVERVIEW: AssetOverviewFacts = { properties: [], movables: [], activeContracts: 0 };

/** 有生效中的委託管理或包租案件。 */
export const isEntrusted = (cases: readonly HealthCase[]) => cases.some((c) => (c.kind === 'management' || c.kind === 'master_lease') && c.state === 'active');

const isLeaseLike = (c: HealthCase) => c.kind === 'lease' || c.kind === 'master_lease' || c.kind === 'sublease';

/** 一個租賃單位上生效中、今天以後到期的租約。接續的案件與資產列表的健康度用同一條判斷。 */
export function activeLeasesOf(cases: readonly HealthCase[], today: string): Omit<OverviewLease, 'unitLabel'>[] {
  return cases
    .filter(isLeaseLike)
    .filter((c) => c.state === 'active' && c.termEnd !== null && daysBetween(today, c.termEnd) >= 0)
    .map((c) => ({
      contract: c.kind,
      endsOn: c.termEnd as string,
      daysLeft: daysBetween(today, c.termEnd as string),
      renewing: cases.some((o) => o !== c && isLeaseLike(o) && (o.state === 'draft' || o.state === 'signing' || o.state === 'active')),
    }));
}

/** 資產的分類。 */
export type AssetCategory = 'property' | 'movable' | 'service';

export const categoryOf = (movable: OverviewMovable): AssetCategory => (movable.nature === 'service' ? 'service' : 'movable');

/** 畫面上的一件資產：一件不動產（可以指到其中一個租賃單位），或一筆動產。 */
export interface OverviewSubject {
  id: string;
  category: AssetCategory;
  /** 物件地址（加分租單位的名稱），或動產的名稱加位置。 */
  title: string;
  href: string | null;
}

export const propertySubject = (property: OverviewProperty, unitLabel: string | null): OverviewSubject => ({
  id: property.id,
  category: 'property',
  title: unitLabel ? `${property.address} › ${unitLabel}` : property.address,
  href: property.href,
});

/** 動產沒有自己的詳情頁，所以沒有連結。 */
export const movableSubject = (movable: OverviewMovable): OverviewSubject => ({
  id: movable.id,
  category: categoryOf(movable),
  title: movable.place ? `${movable.title}，${movable.place}` : movable.title,
  href: null,
});

/** 要處理的一件事：一件資產加一個帶數字的事實。 */
export type TodoFact =
  | { kind: 'vacant'; days: number; urgent: boolean }
  | { kind: 'repair-open'; days: number; urgent: false }
  | { kind: 'lease-ending'; daysLeft: number; urgent: false }
  | { kind: 'registration-awaiting-transcript'; days: number; urgent: false }
  | { kind: 'registration-failed'; days: number; urgent: true };

export interface OverviewTodo {
  subject: OverviewSubject;
  fact: TodoFact;
}

const KIND_ORDER: Record<TodoFact['kind'], number> = { 'registration-failed': 0, 'lease-ending': 1, 'repair-open': 2, vacant: 3, 'registration-awaiting-transcript': 4 };
/** 同一種事裡哪一件先：快到期的、拖得久的排前面。 */
const weight = (f: TodoFact) => (f.kind === 'lease-ending' ? f.daysLeft : -f.days);

/** 每一筆未完成的修繕歸到哪一件資產：連到自己動產的歸那件動產，其餘歸所在的物件。報修最久的在前。 */
export function openRepairsOf(facts: AssetOverviewFacts): { subject: OverviewSubject; openDays: number }[] {
  const mine = new Set(facts.movables.map((m) => m.id));
  return [
    ...facts.properties.flatMap((property) =>
      property.repairs.filter((r) => r.movableId === null || !mine.has(r.movableId)).map((r) => ({ subject: propertySubject(property, r.unitLabel), openDays: r.openDays })),
    ),
    ...facts.movables.flatMap((movable) => movable.repairs.map((r) => ({ subject: movableSubject(movable), openDays: r.openDays }))),
  ].sort((a, b) => b.openDays - a.openDays || a.subject.title.localeCompare(b.subject.title, 'zh-Hant'));
}

/**
 * 要處理的事，三類資產混在一起，依嚴重程度排序：空置超過 60 天的與沒通過的登錄申請最前面；
 * 其餘依序是快到期又沒有接續案件的租約、報修超過 14 天還沒完成的修繕（物件與動產）、空置 30 到 60 天、待交謄本的登錄申請。
 * 同一種事裡，快到期的與拖得久的在前。登錄申請讀不到申請日時沒有天數，不列。
 */
export function todosOf(facts: AssetOverviewFacts): OverviewTodo[] {
  const out: OverviewTodo[] = [];
  for (const property of facts.properties) {
    for (const u of property.units) {
      if (!u.rented && u.vacantDays !== null && u.vacantDays >= VACANCY_ATTENTION_DAYS) {
        out.push({ subject: propertySubject(property, u.label), fact: { kind: 'vacant', days: u.vacantDays, urgent: u.vacantDays > VACANCY_RISK_DAYS } });
      }
    }
    for (const l of property.leases) {
      if (l.daysLeft <= EXPIRY_WARNING_DAYS && !l.renewing) out.push({ subject: propertySubject(property, l.unitLabel), fact: { kind: 'lease-ending', daysLeft: l.daysLeft, urgent: false } });
    }
    if (property.registrationDays !== null) {
      const subject = propertySubject(property, null);
      if (property.registration === 'awaiting_transcript') out.push({ subject, fact: { kind: 'registration-awaiting-transcript', days: property.registrationDays, urgent: false } });
      if (property.registration === 'failed') out.push({ subject, fact: { kind: 'registration-failed', days: property.registrationDays, urgent: true } });
    }
  }
  for (const r of openRepairsOf(facts)) {
    if (r.openDays > REPAIR_OVERDUE_DAYS) out.push({ subject: r.subject, fact: { kind: 'repair-open', days: r.openDays, urgent: false } });
  }
  return out.sort(
    (a, b) =>
      Number(b.fact.urgent) - Number(a.fact.urgent) ||
      KIND_ORDER[a.fact.kind] - KIND_ORDER[b.fact.kind] ||
      weight(a.fact) - weight(b.fact) ||
      a.subject.title.localeCompare(b.subject.title, 'zh-Hant'),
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

/** 一組名稱各有幾筆，筆數多的在前，同數依名稱。 */
function tally(names: readonly string[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hant'));
}

export interface AssetOverviewCounts {
  /** 不動產的件數：成立的物件加登錄申請，與資產列表「不動產」檢視的筆數相同。 */
  properties: number;
  /** 使用中的動產筆數（實體）。 */
  movables: number;
  /** 使用中的服務筆數。 */
  services: number;
  /** 未完成的修繕件數，物件與動產合計。 */
  openRepairs: number;
  /** 出租中與空置的租賃單位數。只算成立的物件。 */
  rented: number;
  vacant: number;
  /** 有生效中的委託管理或包租案件的物件數。 */
  entrusted: number;
  /** 登錄申請的份數。 */
  registrations: number;
  movablesInUnit: number;
  movablesNotInUnit: number;
  movableCategories: { name: string; count: number }[];
  /** 服務依種類分（網路、第四台）：平台預設的服務只有一個類別，依類別分只會有一列。 */
  serviceKinds: { name: string; count: number }[];
}

/** 畫面上所有的件數。 */
export function countsOf(facts: AssetOverviewFacts): AssetOverviewCounts {
  const units = facts.properties.flatMap((p) => p.units);
  const physical = facts.movables.filter((m) => m.nature === 'physical');
  const services = facts.movables.filter((m) => m.nature === 'service');
  return {
    properties: facts.properties.length,
    movables: physical.length,
    services: services.length,
    openRepairs: openRepairsOf(facts).length,
    rented: units.filter((u) => u.rented).length,
    vacant: units.filter((u) => !u.rented).length,
    entrusted: facts.properties.filter((p) => p.entrusted).length,
    registrations: facts.properties.filter((p) => p.registration !== null).length,
    movablesInUnit: physical.filter((m) => m.inUnit).length,
    movablesNotInUnit: physical.filter((m) => !m.inUnit).length,
    movableCategories: tally(physical.map((m) => m.category)),
    serviceKinds: tally(services.map((m) => m.kind)),
  };
}
