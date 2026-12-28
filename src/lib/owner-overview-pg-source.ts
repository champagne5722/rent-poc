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
//   6 org.cases（委託管理）     屋主組織加成員身分           member_read；再要求自己是 mandator；合約只在草稿時  委託管理案件的狀態、委託期間迄日、三個欄位填了沒有（布林）
//                                                            讀 org.contracts 的 member_read（mandator 可讀）
//
// 共有人（ADR-0031）：每位共有人各自是一個屋主組織。他們共用同一個租賃單位，但只讀自己的物件列、自己是成員的案件、
// 自己送出的申請，所以彼此的案件、承租人、租金、業者都不會出現在對方的總覽。沒有任何查詢以租賃單位 ID 反查別組織的案件。
//
// 帳務欄位沒有資料來源（MIL-101）：事實裡標 finance = unavailable，不讀鏡像帳與押金台帳。
//
// MIL-102 資料段新增的非帳務欄位，都沒有新表、新政策、新函式，也沒有 migration：
//   openRepairs      案件查詢（4）的子查詢，讀 org.repair_records。屋主自己組織的案件靠 org_isolation，別組織主辦的案件靠 member_read
//                    （出租人才讀得到）。屋主讀不到修繕的案件不算，單位上沒有任何讀得到修繕的案件是 null，有案件而沒有未完成修繕是 0
//   coOwned          一次 lateral 呼叫 registry.get_ownership_roster（呼叫者視角的遮罩名單），列數大於 1 才是共有
//   awaitingSigner   別的組織主辦的案件：交易內一次查詢，只取目前輪到的簽署角色，不取姓名與 email。
//                    屋主自己組織的案件：交易之後呼叫 signing.getProgressBatch（簽署模組只讀目前組織的簽署任務，讀不到別組織的）
//   managerId        案件的 source_request_id 對屋主的申請；沒有來源申請時退回「同單位、同種類、已接受或已完成、最新」的舊規則

import { authorize, bindAccessContext } from './authorize';
import { requestContext } from './current-request-context';
import { signerRoleTitle } from './labels';
import type {
  AuthorityStatus,
  MandatorCaseFact,
  MandateCaseState,
  BusinessType,
  LeaseCaseFact,
  LeaseCaseState,
  OverviewCaseKind,
  OverviewFacts,
  OverviewRequestStatus,
  PracticeEntityFact,
  RequestFact,
  SignerRole,
  UnitFact,
} from './owner-overview';
import type { OwnerOverviewSource } from './owner-overview-source';
import type { OwnerSession } from './owner-session';
import { MANDATOR_CONTACT_KEYS } from './mandator-contact-rules';
import { effectiveStatus, type StoredStatus } from './mandate-requests/status';
import { withTx } from './pg/database';
import type { OrgTx } from './pg/with-tx';
import { listProperties } from './properties';
import { unitShortText } from './properties/unit-display';
import { toDbContext } from './request-context';
import { LICENSE_KIND_OF } from './mandate-requests/status';
import type { MandateRequestKind, MandateRequestStatus, Property, SignerRole as ContractSignerRole } from './types';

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
  letting_mandate: '不動產經紀業者',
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
    status: row.verified_kinds.includes(LICENSE_KIND_OF[row.kind]) ? 'verified' : 'revoked',
  };
}

/**
 * 簽署席位轉成畫面顯示的法定稱謂（不印「甲方」「乙方」）。租賃案件的乙方是承租人，包租案件的乙方是包租業，執業人員不分案件種類。
 * 案件種類只有租賃與包租兩種：轉租案件與委託管理案件不進屋主總覽。
 */
export function awaitingSignerTitle(role: ContractSignerRole, caseKind: OverviewCaseKind): SignerRole {
  return signerRoleTitle(role, caseKind === 'master_lease' ? 'master_lease' : 'lease') as SignerRole;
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
  /** 今天的經手方。委託結束後由屋主接手的案件，資料仍放在業者的組織（ADR-0122）。 */
  handler_org_id: string;
  rental_unit_id: string;
  case_kind: OverviewCaseKind;
  business_type: BusinessType | null;
  state: LeaseCaseState;
  lease_end: string | null;
  current_contract_id: string | null;
  /** 案件的來源申請。只在記憶體內對屋主自己的申請，不進回應。 */
  source_request_id: string | null;
  /** 未完成修繕數（已報修加處理中的修繕紀錄）。屋主讀不到這個案件的修繕時是 null。 */
  open_repairs: number | null;
}

/**
 * 屋主看得到的租賃案件與包租案件，一次查詢。
 * - 屋主組織主辦的案件：org_isolation。委託結束後由屋主接手的案件：handler_read。
 * - 別的組織主辦的案件：member_read 讓成員讀到，這裡再要求屋主是 lessor、mandator 或 mandatary（屋主在案件上的關係）。
 *   承租人、共同承租人與經紀人等其他關係不算，所以屋主自己當別人的承租人時，那個案件不進屋主總覽。
 * - 不讀轉租案件（屋主是 owner 關係）與委託管理案件。已結案與已放棄的案件不讀。
 * 未完成修繕數放在同一個查詢的子查詢，只數 record_kind = 'repair' 且 state 是 reported 或 in_progress 的列
 * （「轉知屋主」的紀錄不算）。修繕紀錄的 member_read 只給出租人，所以別的組織主辦、屋主不是 lessor 的案件，
 * 子查詢會是 0 而不是真實的數字，這裡明確標 null，不讓 0 冒充真實的數字。
 * 只回基本欄位：不回成員、承租人名稱、租金與報修內容。
 */
async function readCases(tx: OrgTx): Promise<CaseRow[]> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT k.id, k.org_id, h.org_id AS handler_org_id, k.rental_unit_id, k.case_kind, coalesce(k.handled_as, k.business_type) AS business_type, k.state,
            to_char(k.term_end, 'YYYY-MM-DD') AS lease_end, org.case_contract_id(k.org_id, k.id) AS current_contract_id, k.source_request_id,
            CASE WHEN h.org_id = current_setting('app.org_id', true)
                      OR org.case_relations_of_current_party(k.id) && ARRAY['lessor']
                 THEN (SELECT count(*)::int FROM org.repair_records r
                        WHERE r.case_id = k.id AND r.record_kind = 'repair' AND r.state IN ('reported', 'in_progress'))
            END AS open_repairs
       FROM org.cases k
       CROSS JOIN LATERAL (SELECT org.case_handler(k.org_id, k.id) AS org_id OFFSET 0) h
      WHERE k.case_kind IN ('lease', 'master_lease')
        AND k.rental_unit_id IS NOT NULL
        AND k.state NOT IN ('closed', 'aborted')
        AND (h.org_id = current_setting('app.org_id', true)
             OR org.case_relations_of_current_party(k.id) && ARRAY['lessor', 'mandator', 'mandatary'])
      ORDER BY k.id`,
  );
  return rows;
}

interface MandatorCaseRow {
  id: string;
  state: MandateCaseState;
  valid_until: string | null;
  source_request_id: string | null;
  /** 只在草稿案件、而且讀得到目前合約時有值。 */
  contact_filled: boolean | null;
}

/**
 * 屋主是委託人的委託管理案件，一次查詢，不隨案件數增加（MIL-252）。
 * 案件靠 org.cases 的 member_read，再要求屋主的關係是 mandator：別人的案件、屋主只是其他關係的案件都讀不到。
 * 已放棄的案件不讀。三個欄位填了沒有（範本 v3 起加上電子通知選了沒有，#1321），在同一個查詢的子查詢判斷：只在案件是草稿時看目前的委託管理合約
 * （org.contracts 的 member_read 對 mandator 開放），回布林，地址與電話不離開資料庫。
 * 欄位名稱取自 MANDATOR_CONTACT_KEYS，與委託人填寫畫面的規則同源。讀不到合約時是 null。
 * 業者名稱不在這裡讀：案件的來源申請（source_request_id）對屋主自己的申請，在記憶體內對照，來源 ID 不進回應。
 */
async function readMandatorCases(tx: OrgTx, requests: readonly RequestFact[]): Promise<MandatorCaseFact[]> {
  const { rows } = await tx.query<MandatorCaseRow>(
    `SELECT k.id, k.state, to_char(k.term_end, 'YYYY-MM-DD') AS valid_until, k.source_request_id,
            CASE WHEN k.state = 'draft' THEN
              (SELECT NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS f(key)
                                   WHERE btrim(coalesce(c.fields -> 'mandatorContact' ->> f.key, '')) = '')
                      -- 範本 v3 起，電子通知的同意也要委託人本人選過（#1321，有選擇紀錄才算）
                      AND (coalesce(CASE WHEN jsonb_typeof(c.fields -> 'templateVersion') = 'number' THEN (c.fields ->> 'templateVersion')::numeric END, 1) < 3
                           OR jsonb_typeof(c.fields #> '{managementTerms,electronicNotice,mandator,partyId}') IS NOT DISTINCT FROM 'string')
                 FROM org.contracts c
                WHERE c.id = org.case_contract_id(k.org_id, k.id) AND c.org_id = k.org_id
                  AND c.contract_type = 'management' AND c.status = 'draft')
            END AS contact_filled
       FROM org.cases k
      WHERE k.case_kind IN ('management', 'letting_mandate')
        AND k.state <> 'aborted'
        AND org.case_relations_of_current_party(k.id) && ARRAY['mandator']
      ORDER BY k.id`,
    [[...MANDATOR_CONTACT_KEYS]],
  );
  return rows.map((row) => ({
    caseId: row.id,
    state: row.state,
    practiceName: row.source_request_id === null ? null : (requests.find((r) => r.requestId === row.source_request_id)?.practiceName ?? null),
    validUntil: row.valid_until,
    contactFilled: row.contact_filled,
  }));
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

interface RosterCountRow {
  unit_id: string;
  row_count: number;
}

/**
 * 每個單位呼叫者自己讀得到的所有權部列數，一次 lateral 查詢。get_ownership_roster 是呼叫者視角：
 * 物件未核對或呼叫者沒有已核對的節點時回 0 列。不得用租賃單位 ID 反查別組織，這裡只傳屋主自己物件的單位。
 */
async function readRosterCounts(tx: OrgTx, unitIds: readonly string[]): Promise<Map<string, number>> {
  if (unitIds.length === 0) return new Map();
  const { rows } = await tx.query<RosterCountRow>(
    `SELECT w.unit_id, count(r.row_no)::int AS row_count
       FROM unnest($1::text[]) AS w(unit_id)
       LEFT JOIN LATERAL registry.get_ownership_roster(w.unit_id) r ON true
      GROUP BY w.unit_id`,
    [[...unitIds]],
  );
  return new Map(rows.map((r) => [r.unit_id, r.row_count]));
}

/**
 * 屋主的單位集合：自己組織的、沒封存的物件列。被合併的單位指向同一個存續單位裡最早建立的那一列。
 * openRepairs 先是 null，由 readOwnerOverviewFacts 依案件填入。coOwned：同一個存續單位只要有一列的名單多於一列，代表列就是共有。
 */
async function readUnits(tx: OrgTx): Promise<UnitFact[]> {
  const owned = (await listProperties(tx, { scope: 'all' })).filter((p) => p.archived_at === null);
  // 最早建立的在前；ULID 隨時間遞增
  owned.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const unitIds = owned.map((p) => p.rental_unit_id);
  const survivorKeys = await readSurvivorKeys(tx, unitIds);
  const rosterCounts = await readRosterCounts(tx, unitIds);
  const representative = new Map<string, string>();
  const groupCoOwned = new Map<string, boolean>();
  const units = owned.map((p): UnitFact => {
    const key = survivorKeys.get(p.rental_unit_id) ?? `self:${p.rental_unit_id}`;
    const first = representative.get(key);
    if (first === undefined) representative.set(key, p.rental_unit_id);
    const coOwned = (rosterCounts.get(p.rental_unit_id) ?? 0) > 1;
    groupCoOwned.set(key, (groupCoOwned.get(key) ?? false) || coOwned);
    return {
      unitId: p.rental_unit_id,
      address: p.address,
      unitLabel: p.unit ? unitShortText(p.unit) : '整戶',
      mergedInto: first ?? null,
      authority: authorityOfProperty(p),
      openRepairs: null,
      coOwned,
    };
  });
  // 代表列代表整個存續單位，共有標示取同組的聯集
  return units.map((u) => (u.mergedInto === null ? { ...u, coOwned: groupCoOwned.get(survivorKeys.get(u.unitId) ?? `self:${u.unitId}`) ?? false } : u));
}

/**
 * 各代表單位的未完成修繕數。屋主讀得到修繕的案件才算：單位上沒有任何這樣的案件是 null（畫面隱藏），有案件而沒有未完成修繕是 0。
 * 合併的單位上的案件算在代表單位。
 */
function openRepairsByUnit(cases: readonly CaseRow[], resolve: (id: string) => string): Map<string, number> {
  const byUnit = new Map<string, number>();
  for (const row of cases) {
    if (row.open_repairs === null) continue;
    const unitId = resolve(row.rental_unit_id);
    byUnit.set(unitId, (byUnit.get(unitId) ?? 0) + row.open_repairs);
  }
  return byUnit;
}

/**
 * 案件的業者：屋主組織以外主辦的案件才有。案件有來源申請（source_request_id）而且是屋主自己送出的申請時，業者就是那份申請的業者，
 * 不看申請現在的狀態（案件已成立，後來申請結束也是同一家）。沒有來源申請，或來源申請不在屋主的申請裡時，
 * 退回舊規則：同一個單位上進行中或已成立的申請，種類要對得上，取最新的。找不到是 null。
 */
function managerOf(row: CaseRow, ownerOrgId: string, requests: readonly RequestFact[], resolve: (id: string) => string): string | null {
  if (row.handler_org_id === ownerOrgId) return null;
  if (row.source_request_id !== null) {
    const source = requests.find((r) => r.requestId === row.source_request_id);
    if (source) return source.practiceId;
  }
  const kind: MandateRequestKind = row.case_kind === 'master_lease' ? 'master_lease' : 'management';
  const unitId = resolve(row.rental_unit_id);
  const hits = requests
    .filter((r) => r.kind === kind && (r.status === 'accepted' || r.status === 'completed') && r.unitIds.some((id) => resolve(id) === unitId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return hits[0]?.practiceId ?? null;
}

interface SignerRoleRow {
  contract_id: string;
  role: ContractSignerRole;
}

/**
 * 別的組織主辦、簽約中的案件，目前輪到的簽署席位。簽署模組的查詢只讀目前組織的簽署任務（MIL-89），
 * 讀不到主辦組織的，所以這裡在屋主的交易內另查：靠簽署任務與簽署人的 member_read（出租人、委託人、受託人），
 * 並明確要求簽署任務屬於案件的主辦組織。只取席位，不取姓名與 email。
 */
async function readHostedSigners(tx: OrgTx, targets: ReadonlyArray<{ contractId: string; orgId: string }>): Promise<Map<string, ContractSignerRole>> {
  if (targets.length === 0) return new Map();
  const { rows } = await tx.query<SignerRoleRow>(
    `SELECT DISTINCT ON (t.subject_id) t.subject_id AS contract_id, s.role
       FROM unnest($1::text[], $2::text[]) AS w(contract_id, org_id)
       JOIN org.sign_tasks t ON t.subject_type = 'contract' AND t.subject_id = w.contract_id AND t.org_id = w.org_id
       JOIN org.signers s ON s.sign_task_id = t.id AND s.org_id = t.org_id
      WHERE t.status = 'in_progress' AND s.status = 'pending'
      ORDER BY t.subject_id, s.position`,
    [targets.map((t) => t.contractId), targets.map((t) => t.orgId)],
  );
  return new Map(rows.map((r) => [r.contract_id, r.role]));
}

/**
 * 在屋主組織的交易內讀出總覽的全部事實。呼叫端負責開交易與 authorize()。
 * ownerOrgId 只放進事實，供推導判斷「屋主組織自己的案件」；查詢一律以交易的組織脈絡為準。
 * 查詢數是 9 次，不隨單位數與案件數增加：物件列表 4 次、存續單位分組 1 次、所有權部列數 1 次、申請 1 次、案件 1 次（含未完成修繕數）、
 * 委託管理案件 1 次（含三個欄位填了沒有）。
 * 另有別的組織主辦、簽約中的案件時多 1 次（簽署席位）。沒有物件時不查存續單位分組與所有權部列數，沒有簽約中的案件時不查簽署席位。
 * 屋主自己組織、簽約中的案件，awaitingSigner 先是 null，由 withOwnOrgSigningProgress 在交易之後補上。
 */
export async function readOwnerOverviewFacts(tx: OrgTx, ownerOrgId: string, now: Date): Promise<OverviewFacts> {
  const baseUnits = await readUnits(tx);
  const { requests, entities } = await readRequests(tx, now);
  const cases = await readCases(tx);
  const mandatorCases = await readMandatorCases(tx, requests);

  const merged = new Map(baseUnits.map((u) => [u.unitId, u.mergedInto]));
  const resolve = (id: string): string => merged.get(id) ?? id;

  const repairs = openRepairsByUnit(cases, resolve);
  const units = baseUnits.map((u): UnitFact => (u.mergedInto === null ? { ...u, openRepairs: repairs.get(u.unitId) ?? null } : u));

  const hostedSigners = await readHostedSigners(
    tx,
    cases.flatMap((row) => (row.state === 'signing' && row.current_contract_id !== null && row.org_id !== ownerOrgId ? [{ contractId: row.current_contract_id, orgId: row.org_id }] : [])),
  );

  const leaseCases = cases.map(
    (row): LeaseCaseFact => {
      const hostedRole = row.current_contract_id === null ? undefined : hostedSigners.get(row.current_contract_id);
      return {
        caseId: row.id,
        orgId: row.org_id,
        unitId: row.rental_unit_id,
        caseKind: row.case_kind,
        businessType: row.case_kind === 'master_lease' ? null : row.business_type,
        state: row.state,
        managerId: managerOf(row, ownerOrgId, requests, resolve),
        contractId: row.current_contract_id,
        leaseEnd: row.lease_end,
        awaitingSigner: row.state === 'signing' && hostedRole ? awaitingSignerTitle(hostedRole, row.case_kind) : null,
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
      };
    },
  );

  return {
    ownerOrgId,
    finance: 'unavailable',
    units,
    ownerOrgUnitIds: units.map((u) => u.unitId),
    leaseCases,
    // 委託標的清單不回屋主端。委託業者改讀屋主送出的申請（requests）
    mandateCases: [],
    mandatorCases,
    practiceEntities: entities,
    requests,
    asOf: now.toISOString(),
  };
}

/**
 * 屋主自己組織、簽約中的案件，補上目前輪到的簽署角色。一次 signing.getProgressBatch，不逐案查詢。
 * 簽署模組在交易之外自己開組織交易，所以這一步在 readOwnerOverviewFacts 的交易結束之後。
 * 只取 currentSigner.role 轉成法定稱謂，不帶姓名與 email。沒有簽署任務或任務不在進行中時維持 null。
 */
export async function withOwnOrgSigningProgress(facts: OverviewFacts): Promise<OverviewFacts> {
  const targets = facts.leaseCases.filter((c) => c.orgId === facts.ownerOrgId && c.state === 'signing' && c.contractId !== null);
  if (targets.length === 0) return facts;
  // 簽署模組在載入時就建立檔案儲存。只有需要簽署進度時才載入，讀事實的其他呼叫端（與它們的測試替身）不受影響
  const { contractSubject, signing, signingSubjectKey } = await import('./signing-module');
  const progress = await signing.getProgressBatch(targets.map((c) => contractSubject(c.contractId as string)));
  const roleOf = new Map<string, SignerRole>();
  for (const c of targets) {
    const role = progress.get(signingSubjectKey(contractSubject(c.contractId as string)))?.currentSigner?.role;
    if (role) roleOf.set(c.caseId, awaitingSignerTitle(role, c.caseKind));
  }
  if (roleOf.size === 0) return facts;
  return { ...facts, leaseCases: facts.leaseCases.map((c) => (roleOf.has(c.caseId) ? { ...c, awaitingSigner: roleOf.get(c.caseId) as SignerRole } : c)) };
}

/**
 * 頁面用的資料來源。身分取自請求脈絡，必須是同一位屋主：session 與請求脈絡不一致時丟錯，不讀任何資料。
 * 三個 authorize() 都是 ALL_ROLES 的讀取動作，檢查的是這個組織身分有沒有資格讀物件、案件與申請。
 */
export function createPgOverviewSource(now: () => Date = () => new Date()): OwnerOverviewSource {
  return {
    async load(session: OwnerSession): Promise<OverviewFacts> {
      const rc = await requestContext();
      if (rc.kind !== 'org' || rc.orgId !== session.ownerOrgId || rc.partyId !== session.partyId) {
        throw new Error('屋主總覽的身分與請求脈絡不一致');
      }
      const facts = await withTx(toDbContext(rc), async (tx) => {
        bindAccessContext(tx, rc);
        await authorize(tx, 'property.read', { type: 'org' });
        await authorize(tx, 'case.list', { type: 'org' });
        await authorize(tx, 'request.read', { type: 'org' });
        return readOwnerOverviewFacts(tx, session.ownerOrgId, now());
      });
      return withOwnOrgSigningProgress(facts);
    },
  };
}
