// 屋主資產總覽的推導（MIL-94「總覽的租賃單位集合」「欄位與來源」「需要注意清單」「篩選與手機」）。
// 這裡只放純資料與純函式：事實由 OwnerOverviewSource 讀進來，畫面只呈現推導結果。
// 全部欄位是 v1 假設，待訪談驗證（MIL-47）。

import { caseRuleVariantOf, type CaseRuleVariant, type StatutoryCaseKind } from './cases';
import type { PRACTITIONER_TITLE, TERMS } from './labels';
import { ownerCaseHref } from './owner-overview-messages';

// ─── 事實：OwnerOverviewSource 交給推導的輸入 ────────────────────────

/**
 * 業務類型：自管或代管。只有租賃案件有。
 * 包租案件是屋主與包租業者之間的租約，沒有業務類型（null），由案件種類區分（MIL-198、MIL-203）。
 */
export type BusinessType = 'self_managed' | 'managed';

/** 屋主為出租人的案件種類：租賃案件或包租案件（ADR-0030）。 */
export type OverviewCaseKind = Extract<StatutoryCaseKind, 'lease' | 'master_lease'>;

/** 總覽的列分類與篩選值：租賃案件分自管與代管，加上包租案件。 */
export type OverviewKind = Extract<CaseRuleVariant, 'lease_self_managed' | 'lease_managed' | 'master_lease'>;

/** 租賃案件狀態（ADR-0016）。 */
export type LeaseCaseState = 'draft' | 'signing' | 'active' | 'move_out' | 'settling' | 'closed' | 'aborted';

/** 委託管理案件狀態（ADR-0016 決議 9）。 */
export type MandateCaseState = 'draft' | 'signing' | 'active' | 'terminated' | 'expired' | 'aborted';

/** 主要出租權源的狀態。 */
export type AuthorityStatus = 'verified' | 'pending' | 'failed' | 'expired';

/** 執業主體的驗證狀態。 */
export type PracticeEntityStatus = 'verified' | 'pending' | 'revoked';

/** 押金的收款帳戶持有人。 */
export type DepositHolder = 'owner' | 'manager' | 'other';

/**
 * 簽署角色（GLOSSARY「簽名欄位」）。畫面顯示的法定稱謂（MIL-232），值來自 `src/lib/labels`。
 * 屋主是出租人，對方是承租人（租賃案件）或包租業（包租案件）。
 */
export type SignerRole = typeof TERMS.lessor | typeof TERMS.lessee | typeof TERMS.masterLessor | typeof PRACTITIONER_TITLE;

export type UnitFact = {
  unitId: string;
  address: string;
  unitLabel: string;
  /** 已合併時指向存續單位的 ID。 */
  mergedInto: string | null;
  authority: AuthorityStatus;
  /** 修繕紀錄的已報修加處理中。資料來源還不存在時是 null（MIL-133），畫面不顯示 0。 */
  openRepairs: number | null;
  /**
   * 物件是共有：呼叫者自己讀得到的所有權部遮罩名單多於一列（ADR-0031）。
   * 只表示「有多位所有權人」，不含其他共有人的任何資料。資料來源沒有提供時是 undefined，視為非共有。
   */
  coOwned?: boolean;
};

export type PracticeEntityFact = {
  id: string;
  legalTitle: '租賃住宅代管業者' | '租賃住宅包租業者' | '不動產經紀業者';
  name: string;
  status: PracticeEntityStatus;
};

/** 屋主為出租人的租賃案件。金額單位是新台幣元。 */
export type LeaseCaseFact = {
  caseId: string;
  orgId: string;
  unitId: string;
  caseKind: OverviewCaseKind;
  businessType: BusinessType | null;
  state: LeaseCaseState;
  /** 代管業者或包租業者的執業主體；自管是 null。 */
  managerId: string | null;
  /** 屋主組織的案件對應的既有合約，用來連到合約詳情頁。 */
  contractId: string | null;
  /** 案件的租期迄日（ADR-0016 決議 15），YYYY-MM-DD。 */
  leaseEnd: string | null;
  /** 簽約中時目前輪到的簽署角色。 */
  awaitingSigner: SignerRole | null;
  receivableThisMonth: number;
  /** 配置到本月期別的金額。 */
  receivedThisMonth: number;
  /** 全部已逾期期別的累計未足額。 */
  overdue: number;
  depositExpected: number;
  depositBalance: number;
  depositHolder: DepositHolder | null;
  /** 最後一筆分錄的登錄日，YYYY-MM-DD。 */
  lastPostedAt: string | null;
  /** 代收的租金或押金超過約定日數未交付的天數；沒有逾期是 0。 */
  collectedFundsOverdueDays: number;
  /** 退租點交日，押金結算中用來算天數，YYYY-MM-DD。 */
  moveOutInspectedOn: string | null;
};

/** 屋主為委託人的委託管理案件。 */
export type MandateCaseFact = {
  caseId: string;
  orgId: string;
  managerId: string;
  state: MandateCaseState;
  /** 委託標的清單上的租賃單位 ID。 */
  unitIds: string[];
};

/**
 * 屋主是委託人（mandator）的委託管理案件（MIL-252）。只有屋主自己是成員的案件，由成員讀取政策給出。
 * 不含租賃單位、合約內容與業者的內部資料。已放棄的案件不讀。
 */
export type MandatorCaseFact = {
  caseId: string;
  state: MandateCaseState;
  /** 受託業者的名稱：案件的來源申請是屋主自己送出的申請時才有，其他情況是 null。 */
  practiceName: string | null;
  /** 委託期間的迄日，YYYY-MM-DD。合約送簽時才寫進案件，之前是 null。 */
  validUntil: string | null;
  /**
   * 委託人是否已填三個欄位（戶籍地址、通訊地址、聯絡電話）。
   * 只在案件是草稿而且讀得到目前的合約時有值；其他情況是 null，畫面不標示。
   */
  contactFilled: boolean | null;
};

/** 屋主送出的申請在總覽顯示的狀態（P3）。待屋主確認與已收回的申請不上列。 */
export type OverviewRequestStatus = 'pending_practice' | 'accepted' | 'completed' | 'declined' | 'ended' | 'expired';

/** 屋主自己送出的申請（委託管理、住宅包租或委託租賃申請）。只有屋主自己組織的申請。 */
export type RequestFact = {
  requestId: string;
  kind: 'management' | 'master_lease' | 'letting_mandate';
  status: OverviewRequestStatus;
  /** 對應 PracticeEntityFact.id。 */
  practiceId: string;
  practiceName: string;
  /** 申請送出的租賃單位 ID。 */
  unitIds: string[];
  createdAt: string;
};

/**
 * 帳務欄位的資料來源是否存在。unavailable 時，租金、押金、逾期、帳務更新日的值是占位的 0 與 null，
 * 畫面與需要注意清單不得把它們當成事實（MIL-101 接上之後改 available）。
 */
export type FinanceAvailability = 'available' | 'unavailable';

export type OverviewFacts = {
  ownerOrgId: string;
  finance: FinanceAvailability;
  units: UnitFact[];
  /** 屋主組織的物件涵蓋的租賃單位 ID。 */
  ownerOrgUnitIds: string[];
  leaseCases: LeaseCaseFact[];
  mandateCases: MandateCaseFact[];
  /** 屋主是委託人的委託管理案件（MIL-252）。與 mandateCases 不同：這裡是屋主自己的案件，不是委託標的。 */
  mandatorCases: MandatorCaseFact[];
  practiceEntities: PracticeEntityFact[];
  /** 屋主自己送出的申請。 */
  requests: RequestFact[];
  /** 讀取完成的時間，頁首的「資料截至」。 */
  asOf: string;
};

// ─── 推導結果 ──────────────────────────────────────────────────────

/** 列上的租約狀態：進行中的案件狀態，沒有時是空置。 */
export type LeaseState = 'vacant' | 'draft' | 'signing' | 'active' | 'move_out' | 'settling';

export type OverviewRow = {
  unitId: string;
  address: string;
  unitLabel: string;
  caseKind: OverviewCaseKind;
  businessType: BusinessType | null;
  manager: PracticeEntityFact | null;
  leaseState: LeaseState;
  leaseEnd: string | null;
  awaitingSigner: SignerRole | null;
  receivable: number;
  received: number;
  overdue: number;
  depositExpected: number;
  depositBalance: number;
  depositHolder: DepositHolder | null;
  openRepairs: number | null;
  authority: AuthorityStatus;
  /** 物件是共有（UnitFact.coOwned）。 */
  coOwned: boolean;
  finance: FinanceAvailability;
  /** 這個單位上屋主送出的申請，代表的一份；沒有申請時是 null。進行中的申請優先，再取最新的。 */
  request: RequestFact | null;
  /** 帳務更新日；沒有分錄時是 null，畫面顯示「無」。 */
  ledgerUpdatedOn: string | null;
  /** 有出租中的案件在 60 天內到期（含已過期仍未退租）。 */
  expiringSoon: boolean;
  /** 點選後前往屋主的案件頁 `/owner/cases/[id]`，用代表案件的 ID。屋主是別組織案件的成員時也是這個頁面。沒有案件時是 null。 */
  href: string | null;
  /** 這個單位進行中的案件，代表案件在第一個。需要注意清單要看全部案件。 */
  cases: LeaseCaseFact[];
};

export type RevokedManager = { manager: PracticeEntityFact; unitCount: number };

export type OverviewSummary = {
  unitCount: number;
  /** active 加 move_out。 */
  leased: number;
  vacant: number;
  receivable: number;
  received: number;
  overdue: number;
  depositBalance: number;
  /** 全部單位的修繕資料來源都不存在時是 null。 */
  openRepairs: number | null;
  finance: FinanceAvailability;
  asOf: string;
  /** 執業主體已失效的經理人與受影響的單位數；頁首顯示橫幅，不進需要注意清單。 */
  revokedManagers: RevokedManager[];
};

export type Overview = { summary: OverviewSummary; rows: OverviewRow[] };

// ─── 規則 ──────────────────────────────────────────────────────────

/** 「60 天內到期」的天數。60 是假設，待訪談驗證。 */
export const EXPIRING_WITHIN_DAYS = 60;

/** 代表案件的優先序，越前面越優先。closed、aborted 不在總覽內。 */
const REPRESENTATIVE_ORDER: readonly LeaseCaseState[] = ['active', 'move_out', 'settling', 'signing', 'draft'];

const LEASED_STATES: ReadonlySet<LeaseState> = new Set(['active', 'move_out']);

const KIND_ORDER: readonly OverviewKind[] = ['lease_self_managed', 'lease_managed', 'master_lease'];

/** 列的分類：租賃案件依業務類型分自管與代管，包租案件另算一類。 */
export function overviewKindOf(row: Pick<OverviewRow, 'caseKind' | 'businessType'>): OverviewKind {
  return caseRuleVariantOf(row) as OverviewKind;
}

/** 兩個 YYYY-MM-DD 之間相差的天數（to - from）。 */
export function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export function isLeaseExpiringSoon(c: LeaseCaseFact, today: string): boolean {
  return c.state === 'active' && c.leaseEnd !== null && daysBetween(today, c.leaseEnd) <= EXPIRING_WITHIN_DAYS;
}

function resolveUnitId(unitId: string, units: ReadonlyMap<string, UnitFact>): string {
  const seen = new Set<string>();
  let current = unitId;
  while (!seen.has(current)) {
    seen.add(current);
    const next = units.get(current)?.mergedInto;
    if (!next) return current;
    current = next;
  }
  return current;
}

function sum<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((total, item) => total + pick(item), 0);
}

/** 加總可能為 null 的值：null 略過；全部是 null 時回 null，不回 0。 */
function sumKnown<T>(items: readonly T[], pick: (item: T) => number | null): number | null {
  const known = items.map(pick).filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

/** 申請狀態中仍在進行或已成立的。總覽的代表申請先取這些。 */
const OPEN_REQUEST_STATUSES: ReadonlySet<OverviewRequestStatus> = new Set(['pending_practice', 'accepted', 'completed']);

/** 單位上代表的申請：進行中或已成立的優先，同組取最新的。 */
function representativeRequest(requests: readonly RequestFact[]): RequestFact | null {
  const newest = (list: readonly RequestFact[]) =>
    list.reduce<RequestFact | null>((best, r) => (best === null || r.createdAt > best.createdAt ? r : best), null);
  return newest(requests.filter((r) => OPEN_REQUEST_STATUSES.has(r.status))) ?? newest(requests);
}

function latest(dates: readonly (string | null)[]): string | null {
  return dates.reduce<string | null>((max, d) => (d !== null && (max === null || d > max) ? d : max), null);
}

/**
 * 由事實推導頁首彙總與每列（MIL-94）。
 * 單位集合是三個來源的聯集：屋主組織的物件、屋主為出租人的租賃案件、有效委託管理案件的委託標的清單。
 * 真實資料來源（owner-overview-pg-source.ts）只給第一個來源：委託標的清單不回屋主端，委託業者改讀屋主送出的申請（MIL-99）。
 */
export function deriveOverview(facts: OverviewFacts, today: string): Overview {
  const units = new Map(facts.units.map((u) => [u.unitId, u]));
  const managers = new Map(facts.practiceEntities.map((p) => [p.id, p]));
  const resolve = (id: string) => resolveUnitId(id, units);

  const openCases = facts.leaseCases.filter((c) => REPRESENTATIVE_ORDER.includes(c.state));
  const activeMandates = facts.mandateCases.filter((m) => m.state === 'active');

  const unitIds = new Set<string>();
  facts.ownerOrgUnitIds.forEach((id) => unitIds.add(resolve(id)));
  openCases.forEach((c) => unitIds.add(resolve(c.unitId)));
  activeMandates.forEach((m) => m.unitIds.forEach((id) => unitIds.add(resolve(id))));

  const rows: OverviewRow[] = [];
  for (const unitId of unitIds) {
    const unit = units.get(unitId);
    if (!unit) continue; // 事實不完整時不猜，接線票由 adapter 保證每個 ID 都有單位
    const cases = openCases
      .filter((c) => resolve(c.unitId) === unitId)
      .sort((a, b) => REPRESENTATIVE_ORDER.indexOf(a.state) - REPRESENTATIVE_ORDER.indexOf(b.state));
    const rep = cases[0] ?? null;
    const mandate = activeMandates.find((m) => m.unitIds.some((id) => resolve(id) === unitId)) ?? null;
    const managerId = rep ? rep.managerId : (mandate?.managerId ?? null);

    rows.push({
      unitId,
      address: unit.address,
      unitLabel: unit.unitLabel,
      caseKind: rep?.caseKind ?? 'lease',
      // 有代表案件時照案件：包租案件的業務類型是 null，不能用 ?? 退回預設值
      businessType: rep ? rep.businessType : mandate ? 'managed' : 'self_managed',
      manager: managerId ? (managers.get(managerId) ?? null) : null,
      leaseState: rep ? (rep.state as LeaseState) : 'vacant',
      leaseEnd: rep?.leaseEnd ?? null,
      awaitingSigner: rep?.state === 'signing' ? rep.awaitingSigner : null,
      receivable: sum(cases, (c) => c.receivableThisMonth),
      received: sum(cases, (c) => c.receivedThisMonth),
      overdue: sum(cases, (c) => c.overdue),
      // 約定與餘額同樣加總各案件，舊案件結算中、新案件出租中時兩者才對得起來
      depositExpected: sum(cases, (c) => c.depositExpected),
      depositBalance: sum(cases, (c) => c.depositBalance),
      depositHolder: rep?.depositHolder ?? null,
      openRepairs: unit.openRepairs,
      authority: unit.authority,
      coOwned: unit.coOwned === true,
      finance: facts.finance,
      request: representativeRequest(facts.requests.filter((r) => r.unitIds.some((id) => resolve(id) === unitId))),
      ledgerUpdatedOn: latest(cases.map((c) => c.lastPostedAt)),
      expiringSoon: cases.some((c) => isLeaseExpiringSoon(c, today)),
      href: rep ? ownerCaseHref(rep.caseId) : null,
      cases,
    });
  }

  rows.sort(
    (a, b) =>
      KIND_ORDER.indexOf(overviewKindOf(a)) - KIND_ORDER.indexOf(overviewKindOf(b)) ||
      a.unitId.localeCompare(b.unitId),
  );

  return { summary: summarize(rows, facts.asOf, facts.finance), rows };
}

function summarize(rows: readonly OverviewRow[], asOf: string, finance: FinanceAvailability): OverviewSummary {
  const leased = rows.filter((r) => LEASED_STATES.has(r.leaseState)).length;

  const revoked = new Map<string, RevokedManager>();
  for (const row of rows) {
    if (row.manager?.status !== 'revoked') continue;
    const hit = revoked.get(row.manager.id) ?? { manager: row.manager, unitCount: 0 };
    hit.unitCount += 1;
    revoked.set(row.manager.id, hit);
  }

  return {
    unitCount: rows.length,
    leased,
    vacant: rows.length - leased,
    receivable: sum(rows, (r) => r.receivable),
    received: sum(rows, (r) => r.received),
    overdue: sum(rows, (r) => r.overdue),
    depositBalance: sum(rows, (r) => r.depositBalance),
    openRepairs: sumKnown(rows, (r) => r.openRepairs),
    finance,
    asOf,
    revokedManagers: [...revoked.values()],
  };
}

// ─── 委託管理案件 ───────────────────────────────────────────────────

/** 總覽「委託管理」區塊的一列。 */
export type MandatorCaseItem = MandatorCaseFact & {
  /** 點選後前往屋主的案件頁 `/owner/cases/[id]`。 */
  href: string;
  /** 草稿而且委託人還沒填三個欄位：標示「待填寫資料」。讀不到合約時不標示。 */
  pendingFill: boolean;
};

export type MandatorCaseList = {
  /** 草稿、簽署中與生效中的案件。 */
  current: MandatorCaseItem[];
  /** 已終止與已到期的案件。預設收合，不隱藏。 */
  closed: MandatorCaseItem[];
};

/** 進行中的委託管理案件的排序，越前面越優先。 */
const MANDATOR_CURRENT_ORDER: readonly MandateCaseState[] = ['active', 'signing', 'draft'];

const MANDATOR_CLOSED_STATES: ReadonlySet<MandateCaseState> = new Set(['terminated', 'expired']);

/**
 * 由事實推導總覽的「委託管理」區塊（MIL-252）。已放棄的案件不列。
 * 沒有任何案件時兩組都是空的，畫面不出現這個區塊。
 */
export function deriveMandatorCases(facts: Pick<OverviewFacts, 'mandatorCases'>): MandatorCaseList {
  const items = facts.mandatorCases
    .filter((c) => c.state !== 'aborted')
    .map((c): MandatorCaseItem => ({ ...c, href: ownerCaseHref(c.caseId), pendingFill: c.state === 'draft' && c.contactFilled === false }));
  const byId = (a: MandatorCaseItem, b: MandatorCaseItem) => a.caseId.localeCompare(b.caseId);
  return {
    current: items
      .filter((c) => !MANDATOR_CLOSED_STATES.has(c.state))
      .sort((a, b) => MANDATOR_CURRENT_ORDER.indexOf(a.state) - MANDATOR_CURRENT_ORDER.indexOf(b.state) || byId(a, b)),
    closed: items.filter((c) => MANDATOR_CLOSED_STATES.has(c.state)).sort(byId),
  };
}

// ─── 需要注意清單 ───────────────────────────────────────────────────

export type AttentionKind =
  | 'overdue'
  | 'authority_problem'
  | 'collected_funds_overdue'
  | 'deposit_settlement'
  | 'authority_pending'
  | 'lease_expiring';

/** 類別的排序（MIL-94「需要注意清單」）。排序是假設，待訪談驗證。 */
export const ATTENTION_ORDER: readonly AttentionKind[] = [
  'overdue',
  'authority_problem',
  'collected_funds_overdue',
  'deposit_settlement',
  'authority_pending',
  'lease_expiring',
];

export type AttentionItem = {
  key: string;
  kind: AttentionKind;
  unitId: string;
  address: string;
  unitLabel: string;
  href: string | null;
  /** 逾期金額；其他類別是 null。 */
  amount: number | null;
  /** 代收交付逾期天數、押金結算天數、租約剩餘天數；其他類別是 null。 */
  days: number | null;
  /** 出租權源的狀態，權源類別才有。 */
  authority: AuthorityStatus | null;
};

/** 同類別內的排序值，越小越前面。 */
function rankWithinKind(item: AttentionItem): number {
  switch (item.kind) {
    case 'overdue':
      return -(item.amount ?? 0);
    case 'collected_funds_overdue':
    case 'deposit_settlement':
      return -(item.days ?? 0);
    case 'lease_expiring':
      return item.days ?? 0;
    default:
      return 0;
  }
}

/**
 * 由每列推導需要注意清單（MIL-94）。清單不存表。
 * 同一單位命中多項時各自成列；非代表案件也要看。執業主體已失效改在頁首顯示，不進清單。
 */
export function deriveAttention(rows: readonly OverviewRow[], today: string): AttentionItem[] {
  const items: AttentionItem[] = [];

  for (const row of rows) {
    const push = (
      kind: AttentionKind,
      keySuffix: string,
      extra: Partial<Pick<AttentionItem, 'amount' | 'days' | 'authority'>> = {},
    ) =>
      items.push({
        key: `${row.unitId}:${kind}:${keySuffix}`,
        kind,
        unitId: row.unitId,
        address: row.address,
        unitLabel: row.unitLabel,
        href: row.href,
        amount: null,
        days: null,
        authority: null,
        ...extra,
      });

    if (row.authority === 'failed' || row.authority === 'expired') {
      push('authority_problem', 'unit', { authority: row.authority });
    } else if (row.authority === 'pending') {
      push('authority_pending', 'unit', { authority: row.authority });
    }

    // 帳務資料來源不存在時，逾期、代收交付與押金結算的項目沒有事實可依，一律略過
    const financeKnown = row.finance === 'available';
    for (const c of row.cases) {
      if (financeKnown && c.overdue > 0) push('overdue', c.caseId, { amount: c.overdue });
      if (financeKnown && c.collectedFundsOverdueDays > 0) {
        push('collected_funds_overdue', c.caseId, { days: c.collectedFundsOverdueDays });
      }
      if (financeKnown && c.state === 'settling') {
        const days = c.moveOutInspectedOn ? daysBetween(c.moveOutInspectedOn, today) : null;
        push('deposit_settlement', c.caseId, { days });
      }
      if (c.leaseEnd !== null && isLeaseExpiringSoon(c, today)) {
        push('lease_expiring', c.caseId, { days: daysBetween(today, c.leaseEnd) });
      }
    }
  }

  // Array.prototype.sort 是穩定排序：同類別同排序值時維持列的順序
  return items.sort(
    (a, b) =>
      ATTENTION_ORDER.indexOf(a.kind) - ATTENTION_ORDER.indexOf(b.kind) || rankWithinKind(a) - rankWithinKind(b),
  );
}

// ─── 篩選 ──────────────────────────────────────────────────────────

/** 全部租賃單位上方的篩選（P0-20 規則 3）。條件同時成立才列出；不影響需要注意清單。 */
export type OverviewFilter = {
  kind: OverviewKind | 'all';
  overdue: boolean;
  expiringSoon: boolean;
  authorityUnverified: boolean;
};

export const EMPTY_FILTER: OverviewFilter = {
  kind: 'all',
  overdue: false,
  expiringSoon: false,
  authorityUnverified: false,
};

export function filterRows(rows: readonly OverviewRow[], filter: OverviewFilter): OverviewRow[] {
  return rows.filter(
    (r) =>
      (filter.kind === 'all' || overviewKindOf(r) === filter.kind) &&
      (!filter.overdue || r.overdue > 0) &&
      (!filter.expiringSoon || r.expiringSoon) &&
      (!filter.authorityUnverified || r.authority !== 'verified'),
  );
}
