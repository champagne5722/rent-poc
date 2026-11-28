// 屋主資產總覽的 PostgreSQL 資料來源（MIL-99 資料段）。實作 OwnerOverviewSource，推導規則仍在 owner-overview.ts。
//
// 一個屋主組織的交易讀完全部（MIL-99 決定 1）。組織脈絡同時帶 party，所以讀得到「別的組織主辦、屋主是成員」的案件，
// 靠的是既有的 org.cases member_read 政策。這個檔沒有新增任何定義者函式、政策或表，也不讀其他組織的資料：
//
//   查詢                         在哪個脈絡跑                 靠哪一條政策                                    回什麼
//   1 org.properties            屋主組織                     org_isolation                                   自己組織的物件列（含登錄申請階段）
//   2 registry.get_unit_groups  屋主組織                     函式只回呼叫者組織有物件指向的單位               存續單位分組鍵（只用來比對相同或不同）
//   3 registry 節點與錨點        屋主組織                     由 listProperties 讀：只讀自己組織的節點          階段與核對狀態
//   4 org.cases                 屋主組織加成員身分           org_isolation 加 member_read；別組織的列再要求    租賃與包租案件的基本欄位，不含承租人、租金、成員
//                                                            自己是 lessor、mandator、mandatary
//   5 registry.mandate_requests_for_owner  屋主組織          函式只回 owner_org_id 是呼叫者組織的申請          業者名稱、統編、狀態、租賃單位 ID
//
// 共有人（ADR-0031）：每位共有人各自是一個屋主組織。他們共用同一個租賃單位，但只讀自己的物件列、自己是成員的案件、
// 自己送出的申請，所以彼此的案件、承租人、租金、業者都不會出現在對方的總覽。沒有任何查詢以租賃單位 ID 反查別組織的案件。
//
// 帳務欄位與修繕沒有資料來源（MIL-101、MIL-133）：事實裡標 finance = unavailable，openRepairs = null，不讀鏡像帳與押金台帳。

import { authorize, bindAccessContext } from './authorize';
import { requestContext } from './current-request-context';
import type {
  AuthorityStatus,
  BusinessType,
  LeaseCaseFact,
  LeaseCaseState,
  OverviewCaseKind,
  OverviewFacts,
  OverviewRequestStatus,
  PracticeEntityFact,
  RequestFact,
  UnitFact,
} from './owner-overview';
import type { OwnerOverviewSource } from './owner-overview-source';
import type { OwnerSession } from './owner-session';
import { effectiveStatus, type StoredStatus } from './mandate-requests/status';
import { withTx } from './pg/database';
import type { OrgTx } from './pg/with-tx';
import { listProperties } from './properties';
import { unitShortText } from './properties/unit-display';
import { toDbContext } from './request-context';
import type { MandateRequestKind, MandateRequestStatus, Property } from './types';

// ─── 純函式：資料庫的值轉成總覽的事實 ───────────────────────────────

/**
 * 物件的階段與核對狀態轉成總覽的出租權源狀態（P4）。只看呼叫者自己的所有權節點：
 * 物件已成立且節點已核對是 verified；節點已失效（所有權人已變更）是 expired；登錄申請階段依核對結果分 failed 與 pending。
 */
export function authorityOfProperty(property: Pick<Property, 'stage' | 'verification_status'>): AuthorityStatus {
  if (property.stage === 'property') return 'verified';
  if (property.stage === 'ownership_changed') return 'expired';
  return property.verification_status === 'failed' ? 'failed' : 'pending';
}

/** 總覽顯示的申請狀態（P3）。待屋主確認與已收回的申請不上列，回 null。 */
export function overviewRequestStatus(status: MandateRequestStatus): OverviewRequestStatus | null {
  switch (status) {
    case 'pending_practice':
    case 'accepted':
    case 'completed':
    case 'declined':
    case 'ended':
    case 'expired':
      return status;
    case 'pending_owner':
    case 'withdrawn':
      return null;
  }
}

const LEGAL_TITLE: Record<MandateRequestKind, PracticeEntityFact['legalTitle']> = {
  management: '租賃住宅代管業者',
  master_lease: '租賃住宅包租業者',
};

/**
 * 業者在總覽的 ID：統編加申請種類。申請函式不回執業主體 ID（T3 選項 a），同一家業者的代管與包租兩種業別各算一個。
 * 這是間接判定：申請的 verified_kinds 不含這一種業別時，視為該業別的執業資格已失效。
 */
export function practiceEntityOf(row: { tax_id: string; practice_name: string; kind: MandateRequestKind; verified_kinds: readonly string[] }): PracticeEntityFact {
  return {
    id: `${row.tax_id}:${row.kind}`,
    legalTitle: LEGAL_TITLE[row.kind],
    name: row.practice_name,
    status: row.verified_kinds.includes(row.kind) ? 'verified' : 'revoked',
  };
}

// ─── 查詢 ──────────────────────────────────────────────────────────

interface RequestRow {
  request_id: string;
  kind: MandateRequestKind;
  status: StoredStatus;
  created_at: Date;
  link_expires_at: Date;
  submitted_at: Date | null;
  accepted_at: Date | null;
  contract_sent_at: Date | null;
  practice_name: string;
  tax_id: string;
  verified_kinds: string[];
  unit_ids: string[];
}

/** 屋主自己送出的申請，最新的 200 筆（函式本身的上限）。只選總覽要的欄位，不讀代填資料與謄本。 */
async function readRequests(tx: OrgTx, now: Date): Promise<{ requests: RequestFact[]; entities: PracticeEntityFact[] }> {
  const { rows } = await tx.query<RequestRow>(
    `SELECT request_id, kind, status, created_at, link_expires_at, submitted_at, accepted_at, contract_sent_at,
            practice_name, tax_id, verified_kinds, unit_ids
       FROM registry.mandate_requests_for_owner(NULL, $1)`,
    [now],
  );
  const entities = new Map<string, PracticeEntityFact>();
  const requests: RequestFact[] = [];
  for (const row of rows) {
    const status = overviewRequestStatus(
      effectiveStatus(
        {
          status: row.status,
          linkExpiresAt: row.link_expires_at,
          submittedAt: row.submitted_at,
          acceptedAt: row.accepted_at,
          contractSentAt: row.contract_sent_at,
        },
        now,
      ),
    );
    if (status === null) continue;
    const entity = practiceEntityOf(row);
    entities.set(entity.id, entity);
    requests.push({
      requestId: row.request_id,
      kind: row.kind,
      status,
      practiceId: entity.id,
      practiceName: entity.name,
      unitIds: row.unit_ids,
      createdAt: row.created_at.toISOString(),
    });
  }
  return { requests, entities: [...entities.values()] };
}

interface CaseRow {
  id: string;
  org_id: string;
  rental_unit_id: string;
  case_kind: OverviewCaseKind;
  business_type: BusinessType | null;
  state: LeaseCaseState;
  lease_end: string | null;
  current_contract_id: string | null;
}

/**
 * 屋主看得到的租賃案件與包租案件，一次查詢。
 * - 屋主組織主辦的案件：org_isolation。
 * - 別的組織主辦的案件：member_read 讓成員讀到，這裡再要求屋主是 lessor、mandator 或 mandatary（屋主在案件上的關係）。
 *   承租人、共同承租人與經紀人等其他關係不算，所以屋主自己當別人的承租人時，那個案件不進屋主總覽。
 * - 不讀轉租案件（屋主是 owner 關係）與委託管理案件。已結案與已放棄的案件不讀。
 * 只回基本欄位：不回成員、承租人名稱與租金。
 */
async function readCases(tx: OrgTx): Promise<CaseRow[]> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT k.id, k.org_id, k.rental_unit_id, k.case_kind, k.business_type, k.state,
            to_char(k.lease_end, 'YYYY-MM-DD') AS lease_end, k.current_contract_id
       FROM org.cases k
      WHERE k.case_kind IN ('lease', 'master_lease')
        AND k.rental_unit_id IS NOT NULL
        AND k.state NOT IN ('closed', 'aborted')
        AND (k.org_id = current_setting('app.org_id', true)
             OR org.case_relations_of_current_party(k.id) && ARRAY['lessor', 'mandator', 'mandatary'])
      ORDER BY k.id`,
  );
  return rows;
}

interface UnitGroupRow {
  unit_id: string;
  survivor_key: string;
}

/** 單位對存續單位的分組鍵。函式只回呼叫者組織有物件指向的單位。分組鍵只能比對相同或不同，不得進回應。 */
async function readSurvivorKeys(tx: OrgTx, unitIds: readonly string[]): Promise<Map<string, string>> {
  if (unitIds.length === 0) return new Map();
  const { rows } = await tx.query<UnitGroupRow>('SELECT unit_id, survivor_key FROM registry.get_unit_groups($1::text[])', [[...unitIds]]);
  return new Map(rows.map((r) => [r.unit_id, r.survivor_key]));
}

/** 屋主的單位集合：自己組織的、沒封存的物件列。被合併的單位指向同一個存續單位裡最早建立的那一列。 */
async function readUnits(tx: OrgTx): Promise<UnitFact[]> {
  const owned = (await listProperties(tx, { scope: 'all' })).filter((p) => p.archived_at === null);
  // 最早建立的在前；ULID 隨時間遞增
  owned.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const survivorKeys = await readSurvivorKeys(tx, owned.map((p) => p.rental_unit_id));
  const representative = new Map<string, string>();
  return owned.map((p): UnitFact => {
    const key = survivorKeys.get(p.rental_unit_id) ?? `self:${p.rental_unit_id}`;
    const first = representative.get(key);
    if (first === undefined) representative.set(key, p.rental_unit_id);
    return {
      unitId: p.rental_unit_id,
      address: p.address,
      unitLabel: p.unit ? unitShortText(p.unit) : '整戶',
      mergedInto: first ?? null,
      authority: authorityOfProperty(p),
      openRepairs: null,
    };
  });
}

/** 案件的業者：屋主組織以外主辦的案件，取同一個單位上進行中或已成立的申請，種類要對得上。找不到是 null。 */
function managerOf(row: CaseRow, ownerOrgId: string, requests: readonly RequestFact[], resolve: (id: string) => string): string | null {
  if (row.org_id === ownerOrgId) return null;
  const kind: MandateRequestKind = row.case_kind === 'master_lease' ? 'master_lease' : 'management';
  const unitId = resolve(row.rental_unit_id);
  const hits = requests
    .filter((r) => r.kind === kind && (r.status === 'accepted' || r.status === 'completed') && r.unitIds.some((id) => resolve(id) === unitId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return hits[0]?.practiceId ?? null;
}

/**
 * 在屋主組織的交易內讀出總覽的全部事實。呼叫端負責開交易與 authorize()。
 * ownerOrgId 只放進事實，供推導判斷「屋主組織自己的案件」；查詢一律以交易的組織脈絡為準。
 * 查詢數固定是 7 次，不隨單位數增加（物件列表 4 次、存續單位分組 1 次、申請 1 次、案件 1 次）。
 */
export async function readOwnerOverviewFacts(tx: OrgTx, ownerOrgId: string, now: Date): Promise<OverviewFacts> {
  const units = await readUnits(tx);
  const { requests, entities } = await readRequests(tx, now);
  const cases = await readCases(tx);

  const merged = new Map(units.map((u) => [u.unitId, u.mergedInto]));
  const resolve = (id: string): string => merged.get(id) ?? id;

  const leaseCases = cases.map(
    (row): LeaseCaseFact => ({
      caseId: row.id,
      orgId: row.org_id,
      unitId: row.rental_unit_id,
      caseKind: row.case_kind,
      businessType: row.case_kind === 'master_lease' ? null : row.business_type,
      state: row.state,
      managerId: managerOf(row, ownerOrgId, requests, resolve),
      contractId: row.current_contract_id,
      leaseEnd: row.lease_end,
      awaitingSigner: null,
      // 帳務沒有資料來源（MIL-101）。下面是占位值，事實的 finance 標 unavailable，畫面與需要注意清單不採用
      receivableThisMonth: 0,
      receivedThisMonth: 0,
      overdue: 0,
      depositExpected: 0,
      depositBalance: 0,
      depositHolder: null,
      lastPostedAt: null,
      collectedFundsOverdueDays: 0,
      moveOutInspectedOn: null,
    }),
  );

  return {
    ownerOrgId,
    finance: 'unavailable',
    units,
    ownerOrgUnitIds: units.map((u) => u.unitId),
    leaseCases,
    // 委託標的清單不回屋主端。委託業者改讀屋主送出的申請（requests）
    mandateCases: [],
    practiceEntities: entities,
    requests,
    asOf: now.toISOString(),
  };
}

/**
 * 頁面用的資料來源。身分取自請求脈絡，必須是同一位屋主：session 與請求脈絡不一致時丟錯，不讀任何資料。
 * 三個 authorize() 都是 ALL_ROLES 的讀取動作，檢查的是這個組織身分有沒有資格讀物件、案件與申請。
 */
export function createPgOverviewSource(now: () => Date = () => new Date()): OwnerOverviewSource {
  return {
    async load(session: OwnerSession): Promise<OverviewFacts> {
      const rc = await requestContext();
      if (rc.kind !== 'org' || rc.orgKind !== 'owner' || rc.orgId !== session.ownerOrgId || rc.partyId !== session.partyId) {
        throw new Error('屋主總覽的身分與請求脈絡不一致');
      }
      return withTx(toDbContext(rc), async (tx) => {
        bindAccessContext(tx, rc);
        await authorize(tx, 'property.read', { type: 'org' });
        await authorize(tx, 'case.list', { type: 'org' });
        await authorize(tx, 'request.read', { type: 'org' });
        return readOwnerOverviewFacts(tx, session.ownerOrgId, now());
      });
    },
  };
}
