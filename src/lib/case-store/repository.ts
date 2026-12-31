import type { CaseEvent, CaseMemberRelation, CaseState, MandateCaseFacts, MasterLeaseCaseFacts, NewCase, NewCaseMember } from '../cases';
import { taiwanDate } from '../cases';
import { memberLiveSql } from '../cases/member-live-sql';
import type { CaseEndSource } from '../case-end-source';
import type { CaseTermOverlap } from '../case-term-overlap';
import { displayNameFromEmail } from '../auth/email';
import { newOpaqueId, newUlid } from '../pg/ulid';
import { normalizePartyEmail } from '../party-email';
import type { OrgTx } from '../pg/with-tx';
import { ATTACH_CONTRACT_SQL } from './link-sql';
import { CASE_MEMBER_NAME_SQL, MEMBER_NAMES_SQL } from './party-name-sql';
import type { CaseEventRecord, CaseMemberRecord, CaseRecord } from './types';

// 案件、案件成員、案件事件的 repository（MIL-115）。寫法照 src/lib/contracts/repository.ts：
// - 第一個參數是 withTx 給的 tx。INSERT 取交易的 app.org_id，查詢靠 RLS 篩選。
// - 日期欄位在 SQL 內轉成 YYYY-MM-DD 字串，避免驅動依時區轉成 Date。
// - 這裡的寫入函式不做權限判斷，也不做狀態轉移的決策。呼叫端先 authorize()，轉移一律走 dispatch()。

interface CaseRow {
  id: string;
  org_id: string;
  case_kind: CaseRecord['caseKind'];
  state: CaseState;
  state_version: number;
  business_type: CaseRecord['businessType'];
  title: string;
  rental_unit_id: string | null;
  property_id: string | null;
  current_contract_id: string | null;
  linked_mandate_case_id: string | null;
  linked_master_lease_case_id: string | null;
  predecessor_case_id: string | null;
  handover_id: string | null;
  term_start: string | null;
  term_end: string | null;
  original_term_end: string | null;
  assignee_member_id: string | null;
  monthly_rent: number | null;
  social_housing: boolean;
  default_rent_account_id: string | null;
  default_deposit_account_id: string | null;
  created_at: Date;
  updated_at: Date | null;
}

const CASE_COLUMNS = `id, org_id, case_kind, state, state_version, business_type, title, rental_unit_id, property_id,
  org.case_contract_id(org_id, id) AS current_contract_id,
  org.case_prerequisite_id(org_id, id, 'managed_under') AS linked_mandate_case_id,
  org.case_prerequisite_id(org_id, id, 'sublet_under') AS linked_master_lease_case_id, predecessor_case_id, handover_id,
  to_char(term_start, 'YYYY-MM-DD') AS term_start, to_char(term_end, 'YYYY-MM-DD') AS term_end,
  to_char(original_term_end, 'YYYY-MM-DD') AS original_term_end, assignee_member_id, monthly_rent, social_housing, default_rent_account_id,
  default_deposit_account_id, created_at, updated_at`;

/** 領域程式分租賃類與委託管理兩類。資料庫只存案件種類，類別由它推出。 */
const kindOf = (caseKind: CaseRecord['caseKind']): CaseRecord['kind'] => (caseKind === 'management' || caseKind === 'letting_mandate' ? 'management' : 'lease');

function toCase(row: CaseRow): CaseRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    kind: kindOf(row.case_kind),
    caseKind: row.case_kind,
    state: row.state,
    stateVersion: row.state_version,
    businessType: row.business_type,
    title: row.title,
    rentalUnitId: row.rental_unit_id,
    propertyId: row.property_id,
    currentContractId: row.current_contract_id,
    linkedMandateCaseId: row.linked_mandate_case_id,
    linkedMasterLeaseCaseId: row.linked_master_lease_case_id,
    predecessorCaseId: row.predecessor_case_id,
    handoverId: row.handover_id,
    termStart: row.term_start,
    termEnd: row.term_end,
    originalTermEnd: row.original_term_end,
    assigneeMemberId: row.assignee_member_id,
    monthlyRent: row.monthly_rent,
    socialHousing: row.social_housing,
    defaultRentAccountId: row.default_rent_account_id,
    defaultDepositAccountId: row.default_deposit_account_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at ? row.updated_at.toISOString() : null,
  };
}

/** 讀一個案件，找不到（含看不到的別的組織的案件）回 null。 */
export async function getCase(tx: OrgTx, id: string): Promise<CaseRecord | null> {
  const { rows } = await tx.query<CaseRow>(`SELECT ${CASE_COLUMNS} FROM org.cases WHERE id = $1`, [id]);
  return rows[0] ? toCase(rows[0]) : null;
}

/** 新建案件列與它的前提關係。`NewCase` 來自 `decideCaseCreation`。合約之後用 `setCurrentContract` 掛上。標的由資料庫從 `rentalUnitId` 帶入。 */
export async function insertCase(
  tx: OrgTx,
  newCase: NewCase,
  extra: {
    title: string;
    propertyId: string | null;
    rentalUnitId: string | null;
    termStart?: string | null;
    termEnd?: string | null;
    monthlyRent?: number | null;
    /** 社宅代管案件旗標，預設 false（MIL-123）。 */
    socialHousing?: boolean;
    /** 案件來自哪一份申請（MIL-239）。資料庫的觸發器 cases_source_guard 再檢查一次，建立後不能修改。 */
    sourceRequestId?: string | null;
    /** 從哪一筆刊登的詢問擬約（ADR-0108 決議 3）。 */
    sourceInquiryId?: string | null;
    /** 承辦人：建立案件的人。他是主辦組織的成員時記下，不是時留空。改派的畫面還沒做。 */
    assigneePartyId?: string | null;
  },
  now: Date,
): Promise<void> {
  const lease = newCase.kind === 'lease' ? newCase : null;
  await tx.query(
    `INSERT INTO org.cases
       (id, org_id, case_kind, state, state_version, business_type, title, rental_unit_id, property_id,
        predecessor_case_id, handover_id, term_start, term_end, monthly_rent, created_at, social_housing, source_request_id, source_inquiry_id, assignee_member_id)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, 0, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
       (SELECT om.id FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
         WHERE om.org_id = current_setting('app.org_id', true) AND u.party_id = $17 LIMIT 1))`,
    [
      newCase.id,
      newCase.caseKind,
      newCase.state,
      lease?.businessType ?? null,
      extra.title,
      extra.rentalUnitId,
      extra.propertyId,
      lease?.predecessorCaseId ?? null,
      lease?.handoverId ?? null,
      extra.termStart ?? null,
      (newCase.kind === 'management' ? newCase.validUntil : null) ?? extra.termEnd ?? null,
      extra.monthlyRent ?? null,
      now.toISOString(),
      extra.socialHousing ?? false,
      extra.sourceRequestId ?? null,
      extra.sourceInquiryId ?? null,
      extra.assigneePartyId ?? null,
    ],
  );
  if (lease?.linkedMandateCaseId) await setPrerequisite(tx, newCase.id, 'managed_under', lease.linkedMandateCaseId);
  if (lease?.linkedMasterLeaseCaseId) await setPrerequisite(tx, newCase.id, 'sublet_under', lease.linkedMasterLeaseCaseId);
}

/**
 * 把這個租賃單位有生效委託租賃案件的經紀業者帶入居間（ADR-0106 決議 8）。建立租賃案件之後、建立合約之前呼叫。
 * 回有沒有帶入。不回是哪一家。
 */
export async function linkBrokeringCase(tx: OrgTx, caseId: string, now: Date): Promise<boolean> {
  const { rows } = await tx.query<{ linked: boolean }>('SELECT registry.link_brokering_case($1, $2::date) AS linked', [caseId, taiwanDate(now)]);
  return rows[0].linked;
}

/**
 * 這件案件用這段期間送簽，會不會和同一個租賃單位上的同一種委託或包租重疊（ADR-0104 決議 4、ADR-0106 決議 4、5）。
 * 送簽時資料庫會再擋一次（23P01）。先問是為了在服務商建立任務之前擋下，並給清楚的訊息。
 */
export async function caseTermAvailable(tx: OrgTx, caseId: string, term: { start: string; end: string }): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>('SELECT registry.case_term_available($1, $2::date, $3::date) AS ok', [caseId, term.start, term.end]);
  return rows[0].ok;
}

/**
 * 這件案件用這段期間送簽，和已經佔著期間的案件重疊在哪一段（`registry.case_term_overlap`，#1605）。沒有重疊回 null，有多段時回最早的那一段。
 * 兩份租約或兩份轉租時，內容說重疊的期間、整戶還是哪一個分租單位佔著；其他規則只說種類。都不說是哪一家或哪一件案件。說明由 `termOverlapRefusal`（../case-term-overlap）組。
 */
export async function caseTermOverlap(tx: OrgTx, caseId: string, term: { start: string; end: string }): Promise<CaseTermOverlap | null> {
  const { rows } = await tx.query<{ overlap: CaseTermOverlap | null }>('SELECT registry.case_term_overlap($1, $2::date, $3::date) AS overlap', [caseId, term.start, term.end]);
  return rows[0].overlap;
}

/**
 * 連到同一個組織的前提案件。已有同一種關係時改連新的那一件（續約）。
 * 仲介成交的前提（brokered_under）可能在別的組織，只由資料庫的 `registry.link_brokering_case` 寫入。
 */
export async function setPrerequisite(tx: OrgTx, caseId: string, kind: 'managed_under' | 'sublet_under', prerequisiteCaseId: string): Promise<void> {
  await tx.query(
    `INSERT INTO org.case_links (org_id, case_id, kind, prerequisite_case_id) VALUES (current_setting('app.org_id', true), $1, $2, $3)
     ON CONFLICT (org_id, case_id, kind) DO UPDATE SET prerequisite_case_id = EXCLUDED.prerequisite_case_id`,
    [caseId, kind, prerequisiteCaseId],
  );
}

/**
 * 案件來自哪一份申請。沒有來源申請、案件不存在、案件是別的組織的，一律回 null（RLS 只讓自己的組織看到自己的列）。
 * 不放進 `CaseRecord`：案件的 API 回應不帶申請 ID，屋主與其他成員讀案件時不需要它。
 */
export async function getCaseSourceRequestId(tx: OrgTx, caseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ source_request_id: string | null }>(
    `SELECT source_request_id FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return rows[0]?.source_request_id ?? null;
}

/**
 * 找涵蓋這個租賃單位、目前組織主辦的有效包租案件，給「建立轉租案件」的判定函式當事實（ADR-0030 決議 5）。
 * 涵蓋由資料庫的共用判斷 `registry.master_lease_covers_unit` 決定（#1260，ADR-0116 的 2026-12-24 補充）：
 * 單位是標的，或是業者因同一份申請事後分出的單位而且出租人簽完的附件二每一列都是「全部」。
 *
 * 誰能呼叫：已在 `inOrgTx` 內的程式碼，由呼叫端先 authorize()。
 * 回什麼：包租案件的事實。優先回生效中的那一筆，最後是最新的一筆；沒有則回 null。有沒有效由 src/lib/case-model 判斷。
 *   - `ownerPartyId`：包租案件現在有效的 `lessor` 成員。只有案件來自已接受的申請（`source_request_id` 不是空值）時才回，
 *     因為沒有申請的舊包租案件，`lessor` 是業者自己的人員，不是屋主。
 *   - `leaseStart`、`leaseEnd`：案件的租期起迄，送簽時由合約寫入。還沒送簽時是 null。
 * 為什麼安全：查詢明確限定 `org_id` 等於目前組織，所以即使目前身分因成員關係讀得到別的組織的案件，
 * 這裡也不會回它們。判定函式對「沒有」「別的組織」「沒涵蓋」「不是生效中」回完全相同的說明，
 * 呼叫者因此無法由拒絕訊息得知別的組織有沒有包租案件。案件與合約的狀態在業者自己的表，不得只靠它們授權（MIL-239 已知缺口）：
 * 轉租案件的 owner 成員只讓屋主讀得到租期與狀態，不給任何寫入權限。
 */
export async function findCoveringMasterLeaseCase(tx: OrgTx, rentalUnitId: string): Promise<MasterLeaseCaseFacts | null> {
  const { rows } = await tx.query<{
    id: string;
    org_id: string;
    state: MasterLeaseCaseFacts['state'];
    owner_party_id: string | null;
    term_start: string | null;
    term_end: string | null;
  }>(
    `SELECT k.id, k.org_id, k.state,
            CASE WHEN k.source_request_id IS NOT NULL THEN
              (SELECT m.party_id FROM org.case_members m
                WHERE m.case_id = k.id AND m.org_id = k.org_id AND m.relation = 'lessor' AND upper_inf(m.valid_period)
                ORDER BY m.id LIMIT 1)
            END AS owner_party_id,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end
       FROM org.cases k
      WHERE k.case_kind = 'master_lease' AND k.id IN (SELECT registry.caller_master_leases_covering($1)) AND k.org_id = current_setting('app.org_id', true)
      ORDER BY (k.state = 'active') DESC, k.term_end DESC NULLS LAST, k.id DESC
      LIMIT 1`,
    [rentalUnitId],
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        orgId: row.org_id,
        state: row.state,
        coversRentalUnit: true,
        ownerPartyId: row.owner_party_id,
        leaseStart: row.term_start,
        leaseEnd: row.term_end,
      }
    : null;
}

/**
 * 找涵蓋這個租賃單位、目前組織主辦的有效委託管理案件，給「建立代管的租賃案件」的判定函式當事實（ADR-0023 決議 4）。
 * 案件涵蓋哪些租賃單位看 `org.case_targets`。委託管理案件的標的由資料庫跟著合約的委託標的清單同步。
 * 優先回 active 的那一筆；沒有則回 null。查詢明確限定 `org_id` 等於目前組織，與 `findCoveringMasterLeaseCase` 同理。
 * 委託範圍（收租、押金、修繕、點交）不在這裡判斷：它限制受託人的動作，不決定能不能建案件。
 */
export async function findCoveringMandateCase(tx: OrgTx, rentalUnitId: string): Promise<MandateCaseFacts | null> {
  const { rows } = await tx.query<{ id: string; state: MandateCaseFacts['state']; term_end: string | null }>(
    `SELECT k.id, k.state, to_char(k.term_end, 'YYYY-MM-DD') AS term_end FROM org.cases k
       JOIN org.case_targets t ON t.org_id = k.org_id AND t.case_id = k.id
      WHERE k.case_kind = 'management' AND k.org_id = current_setting('app.org_id', true) AND t.rental_unit_id = $1
      ORDER BY (k.state = 'active') DESC, k.id DESC
      LIMIT 1`,
    [rentalUnitId],
  );
  const row = rows[0];
  return row ? { id: row.id, state: row.state, termEnd: row.term_end, coversRentalUnit: true } : null;
}

/**
 * 委託管理案件目前有效的委託人（`mandator` 成員）的 party ID。沒有回 null。
 * 只看目前組織自己的案件。代管的租賃案件的出租人由它決定（MIL-212 資料段二）。
 */
export async function getMandatorPartyId(tx: OrgTx, mandateCaseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ party_id: string }>(
    `SELECT m.party_id FROM org.case_members m
       JOIN org.cases k ON k.org_id = m.org_id AND k.id = m.case_id
      WHERE m.case_id = $1 AND m.org_id = current_setting('app.org_id', true) AND k.case_kind = 'management'
        AND m.relation = 'mandator' AND upper_inf(m.valid_period)
      ORDER BY m.id LIMIT 1`,
    [mandateCaseId],
  );
  return rows[0]?.party_id ?? null;
}

/**
 * 案件的契約項目改指向另一份合約。不寫事件，事件由呼叫端的 `attachContract` 寫。
 * 契約項目的 requirement_key 一律是 `<案件種類>.contract`（`src/lib/case-model/definitions`）。
 */
export async function setCurrentContract(tx: OrgTx, caseId: string, contractId: string): Promise<void> {
  const { rows } = await tx.query(`${ATTACH_CONTRACT_SQL} RETURNING case_id`, [caseId, contractId]);
  if (rows.length === 0) throw new Error(`案件 ${caseId} 不存在，無法掛上合約`);
}

/** 租期與租金：送簽時從合約欄位同步進案件，讓只讀案件的成員（轉租案件的 owner）也看得到（ADR-0016 決議 15）。 */
export async function updateLeaseTerms(
  tx: OrgTx,
  caseId: string,
  terms: { termStart: string | null; termEnd: string | null; monthlyRent: number | null },
  now: Date,
): Promise<void> {
  await tx.query(
    `UPDATE org.cases SET term_start = $2, term_end = $3, monthly_rent = $4, updated_at = $5 WHERE id = $1`,
    [caseId, terms.termStart, terms.termEnd, terms.monthlyRent, now.toISOString()],
  );
}

// --- 案件事件 ---

interface EventRow {
  id: string;
  case_id: string;
  type: CaseEventRecord['type'];
  from_state: CaseState | null;
  to_state: CaseState | null;
  payload: CaseEventRecord['payload'];
  actor_party_id: string | null;
  occurred_at: Date;
}

export interface NewCaseEvent {
  event: CaseEvent;
  fromState?: CaseState | null;
  toState?: CaseState | null;
  actorPartyId?: string | null;
}

/** 寫一筆案件事件。append-only，資料庫的 trigger 擋下修改與刪除。 */
export async function insertCaseEvent(tx: OrgTx, caseId: string, entry: NewCaseEvent): Promise<void> {
  await tx.query(
    `INSERT INTO org.case_events (id, org_id, case_id, type, from_state, to_state, payload, actor_party_id, occurred_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [
      newUlid(),
      caseId,
      entry.event.type,
      entry.fromState ?? null,
      entry.toState ?? null,
      JSON.stringify(entry.event.payload),
      entry.actorPartyId ?? null,
      entry.event.occurredAt,
    ],
  );
}

/** 依發生順序（ULID 單調遞增）。成員讀取時，RLS 只放行 lessor、mandator、mandatary。 */
export async function listCaseEvents(tx: OrgTx, caseId: string): Promise<CaseEventRecord[]> {
  const { rows } = await tx.query<EventRow>(
    `SELECT id, case_id, type, from_state, to_state, payload, actor_party_id, occurred_at
       FROM org.case_events WHERE case_id = $1 ORDER BY id ASC`,
    [caseId],
  );
  return rows.map((r) => ({
    id: r.id,
    caseId: r.case_id,
    type: r.type,
    fromState: r.from_state,
    toState: r.to_state,
    payload: r.payload,
    actorPartyId: r.actor_party_id,
    occurredAt: r.occurred_at.toISOString(),
  }));
}

// --- 案件成員 ---

interface MemberRow {
  id: string;
  case_id: string;
  party_id: string;
  relation: CaseMemberRelation;
  display_name: string;
  email: string;
  valid_from: Date;
  valid_until: Date | null;
}

/**
 * 案件成員，含已結束的關係。關係還有效的在前。RLS 決定看得到哪些列：
 * 主辦組織與 lessor、mandator、mandatary 看整個案件，其他關係只看到自己（ADR-0012 決議 7）。
 */
export async function listCaseMembers(tx: OrgTx, caseId: string): Promise<CaseMemberRecord[]> {
  const { rows } = await tx.query<MemberRow>(
    `SELECT m.id, m.case_id, m.party_id, m.relation, ${CASE_MEMBER_NAME_SQL('m.id')} AS display_name, p.email,
            lower(m.valid_period) AS valid_from, upper(m.valid_period) AS valid_until
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1
      ORDER BY upper_inf(m.valid_period) DESC, m.id ASC`,
    [caseId],
  );
  return rows.map((r) => ({
    id: r.id,
    caseId: r.case_id,
    partyId: r.party_id,
    relation: r.relation,
    displayName: r.display_name,
    email: r.email,
    validFrom: r.valid_from.toISOString(),
    validUntil: r.valid_until ? r.valid_until.toISOString() : null,
  }));
}

/** 加入的成員。`displayName` 是這個組織替這位成員填的姓名，存在主辦組織自己的表（`org.case_member_names`，migration 0611）。 */
export type NewCaseMemberRow = NewCaseMember & { displayName?: string | null };

/**
 * 加入成員。同一人同一關係已經有效時不重複加，回傳 false。
 * 回傳 true 才表示新增了一列，呼叫端據此決定要不要寫 `member_added` 事件。
 *
 * 有帶 `displayName` 時，另寫一列主辦組織替他填的姓名。成員列本身沒有姓名：同案別的組織讀得到成員列，讀不到那張表。
 * 沒帶時，同一個交易稍早用 `findOrCreateParty` 替這位當事人填過姓名的，用那個姓名。
 * 都沒有就不寫：主辦組織看到的是同一件案件合約上的姓名，再沒有時承租人與共同承租人顯示「未填姓名」（`org.case_member_name`）。
 */
export async function insertCaseMember(
  tx: OrgTx,
  caseId: string,
  member: NewCaseMemberRow,
  now: Date,
): Promise<boolean> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, tstzrange($5::timestamptz, NULL, '[)'))
     ON CONFLICT (org_id, case_id, party_id, relation) WHERE upper_inf(valid_period) DO NOTHING
     RETURNING id`,
    [newUlid(), caseId, member.partyId, member.relation, now.toISOString()],
  );
  if (rows.length === 0) return false;
  const typed = member.displayName === undefined ? typedNames.get(tx)?.get(member.partyId) : member.displayName;
  if (typed?.trim()) await setMemberDisplayName(tx, caseId, rows[0].id, typed);
  return true;
}

/**
 * 這個人在這件案件裡、這個關係目前有效的那一列成員的編號。沒有回 null。
 * 這個編號只在這件案件裡有意義：對外的回應用它，不用跨組織共用的當事人編號。
 */
export async function findActiveMemberId(tx: OrgTx, caseId: string, partyId: string, relation: CaseMemberRelation): Promise<string | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM org.case_members
      WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND party_id = $2 AND relation = $3 AND upper_inf(valid_period)`,
    [caseId, partyId, relation],
  );
  return rows[0]?.id ?? null;
}

/**
 * 寫入或改掉主辦組織替這一列成員填的姓名（`org.case_member_names`）。空白的姓名不寫入。
 * 回傳有沒有改到（列不存在、不在這件案件，或姓名沒變時是 false）。
 * 只有主辦組織自己開的交易寫得進去：案件成員的交易與接手的組織寫入時，資料庫以 42501 拒絕。
 */
export async function setMemberDisplayName(tx: OrgTx, caseId: string, memberId: string, displayName: string): Promise<boolean> {
  const name = displayName.trim();
  if (!name) return false;
  const { rows } = await tx.query(
    `INSERT INTO org.case_member_names (id, org_id, case_id, display_name)
     SELECT m.id, m.org_id, m.case_id, $3 FROM org.case_members m
      WHERE m.id = $1 AND m.case_id = $2 AND m.org_id = current_setting('app.org_id', true)
     ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, updated_at = now()
       WHERE org.case_member_names.display_name IS DISTINCT FROM excluded.display_name
     RETURNING id`,
    [memberId, caseId, name],
  );
  return rows.length > 0;
}

/**
 * 主辦組織替一件案件現在有效的承租人或共同承租人填的姓名，以當事人編號為鍵。沒有填過的不在裡面。
 * 只給「把自己填的姓名帶到另一列」用（續約帶入共同承租人）；顯示姓名一律用 party-name-sql.ts。
 */
export async function activeTenantOwnNames(tx: OrgTx, caseId: string, relation: 'lessee' | 'co_lessee'): Promise<Map<string, string>> {
  const { rows } = await tx.query<{ party_id: string; display_name: string }>(
    `SELECT m.party_id, n.display_name FROM org.case_members m JOIN org.case_member_names n ON n.org_id = m.org_id AND n.id = m.id
      WHERE m.case_id = $1 AND m.org_id = current_setting('app.org_id', true) AND m.relation = $2 AND upper_inf(m.valid_period)`,
    [caseId, relation],
  );
  return new Map(rows.map((r) => [r.party_id, r.display_name]));
}

/**
 * 更新 email 前讀成員列並鎖住（FOR UPDATE），同一列的並行更新會排隊。含舊 party 的 email。
 * `ownName` 是主辦組織自己替這一列填的姓名（沒有填過是 null），不含合約上的姓名：更正 Email 時只把自己填的帶到新的一列，
 * 合約上的姓名由讀取時沿更正紀錄找回，不另外抄一份。
 */
export async function lockMemberForReplacement(
  tx: OrgTx,
  caseId: string,
  memberId: string,
): Promise<{ partyId: string; relation: CaseMemberRelation; active: boolean; ownName: string | null; email: string } | null> {
  const { rows } = await tx.query<{ party_id: string; relation: CaseMemberRelation; active: boolean; own_name: string | null; email: string }>(
    `SELECT m.party_id, m.relation, upper_inf(m.valid_period) AS active, p.email,
            (SELECT n.display_name FROM org.case_member_names n WHERE n.org_id = m.org_id AND n.id = m.id) AS own_name
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.id = $1 AND m.case_id = $2
        FOR UPDATE OF m`,
    [memberId, caseId],
  );
  const r = rows[0];
  return r ? { partyId: r.party_id, relation: r.relation, active: r.active, ownName: r.own_name, email: r.email } : null;
}

/**
 * 這個 email 是不是案件的有效成員（任何關係）。離開組織的人留下的、已經不算數的列不算（migration 0610）：
 * 成員列與期間原樣留著，只看期間會把他當成還在。
 */
export async function isEmailActiveMember(tx: OrgTx, caseId: string, email: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND p.email = $2 AND upper_inf(m.valid_period) AND ${memberLiveSql('m')} LIMIT 1`,
    [caseId, email],
  );
  return rows.length > 0;
}

/**
 * 這位當事人在這件案件是不是留著同一種關係、還沒關閉、但已經不算數的列（靠在職身分才有的列，當事人已經離開所靠的組織）。
 * 「同一人同一關係同時只有一列有效」的唯一索引只看期間，這種列會擋住再加一列。列與期間不改寫，由呼叫端回明確的說明。
 */
export async function hasStaleOpenRelation(tx: OrgTx, caseId: string, partyId: string, relation: CaseMemberRelation): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.case_members m
      WHERE m.case_id = $1 AND m.party_id = $2 AND m.relation = $3 AND upper_inf(m.valid_period) AND NOT ${memberLiveSql('m')} LIMIT 1`,
    [caseId, partyId, relation],
  );
  return rows.length > 0;
}

/**
 * 關閉成員列的有效期，不刪列。終點用資料庫的 now()，與讀取政策同一個時鐘，成員資格立即失效。
 * 範圍不得變空：成員剛在同一個交易加入時，終點至少比起點晚 1 微秒。
 */
export async function closeMemberPeriod(tx: OrgTx, memberId: string): Promise<void> {
  await tx.query(
    `UPDATE org.case_members
        SET valid_period = tstzrange(lower(valid_period), greatest(now(), lower(valid_period) + interval '1 microsecond'), '[)')
      WHERE id = $1 AND upper_inf(valid_period)`,
    [memberId],
  );
}

// --- 當事人 ---

// 格式規則搬到 lib/party-email（瀏覽器的草稿畫面也要用，這個檔會帶進資料庫程式）。既有的匯入照舊從這裡取。
export { normalizePartyEmail };

// 同一個交易裡，這個組織替哪位當事人填了什麼姓名。findOrCreateParty 記下，insertCaseMember 取用。
// 姓名不寫進 control.parties：那一列是跨組織共用的，寫進去別的組織就讀得到。
const typedNames = new WeakMap<object, Map<string, string>>();

function rememberTypedName(tx: OrgTx, partyId: string, displayName: string | undefined): void {
  const name = displayName?.trim();
  if (!name) return;
  const names = typedNames.get(tx) ?? new Map<string, string>();
  names.set(partyId, name);
  typedNames.set(tx, names);
}

/**
 * 依 email 找當事人，找不到就建，回傳當事人編號。承租人在登入前就可以是案件成員，所以 party 不等於帳號。
 * 同時兩個交易建同一個 email 時，後到的 INSERT 不寫入，再查一次取回先到的那一列。
 *
 * `displayName` 是這個組織替這個人填的姓名。它不寫進當事人：
 * - 當事人的名稱（`control.parties.display_name`）是帳號名稱，一律由 email 推導（和本人自己註冊時相同），不由別人決定；
 *   資料庫的觸發器也擋下別的寫法（migration 0611）。
 * - 填的姓名記在這個交易，之後用 `insertCaseMember` 加成員時存進主辦組織自己的表（`org.case_member_names`）。
 * 當事人編號是跨組織共用的，不得放進對外的回應；新建的編號不帶建立時間（`newOpaqueId`）。
 */
export async function findOrCreateParty(tx: OrgTx, email: string, displayName?: string): Promise<string> {
  const normalized = normalizePartyEmail(email);
  if (!normalized) throw new Error('email 格式不正確');
  const partyId = await findOrCreatePartyId(tx, normalized);
  rememberTypedName(tx, partyId, displayName);
  return partyId;
}

async function findOrCreatePartyId(tx: OrgTx, normalized: string): Promise<string> {
  const existing = await tx.query<{ id: string }>(`SELECT id FROM control.parties WHERE email = $1`, [normalized]);
  if (existing.rows[0]) return existing.rows[0].id;
  const created = await tx.query<{ id: string }>(
    `INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [newOpaqueId(), normalized, displayNameFromEmail(normalized)],
  );
  if (created.rows[0]) return created.rows[0].id;
  const raced = await tx.query<{ id: string }>(`SELECT id FROM control.parties WHERE email = $1`, [normalized]);
  return raced.rows[0].id;
}

// --- 清單與詳情用的讀取 ---

/** 案件清單的一列。 */
export interface CaseSummary {
  id: string;
  orgId: string;
  /** 主辦組織的名稱。 */
  orgName: string;
  kind: CaseRecord['kind'];
  /** 案件種類（ADR-0030）：租賃、委託管理、包租、轉租。 */
  caseKind: CaseRecord['caseKind'];
  state: CaseState;
  businessType: CaseRecord['businessType'];
  title: string;
  /** 主辦組織的物件。別的組織主辦、自己是成員的案件，這裡是那個組織的物件 ID，不是自己的。 */
  propertyId: string | null;
  /** 代管的租賃案件連到的委託管理案件。 */
  linkedMandateCaseId: string | null;
  /** 轉租案件連到的包租案件。舊的轉租案件沒有。 */
  linkedMasterLeaseCaseId: string | null;
  termStart: string | null;
  termEnd: string | null;
  monthlyRent: number | null;
  /** 目前合約的狀態。沒有合約（後繼案件、草稿被刪）是 null。 */
  contractStatus: string | null;
  /** 結案後結束的來源（#1556）：到期、提前終止、續約、起租前解除。只有主辦組織讀得到；還沒結案、沒有紀錄或別的組織主辦時是 null。 */
  endSource: CaseEndSource | null;
  /** 承租人與共同承租人的姓名，用「、」串起。看得到成員、但沒有權限看姓名的，最後加一次「沒有權限看姓名」。目前身分讀不到成員時是 null。 */
  lesseeNames: string | null;
  createdAt: string;
  updatedAt: string | null;
}

interface SummaryRow extends CaseRow {
  org_name: string;
  contract_status: string | null;
  lessee_names: string | null;
  end_source: CaseEndSource | null;
}

/**
 * 目前身分看得到的案件，新的在前（含主辦組織的全部案件與自己是成員的別組織案件）。
 * 承租人名稱靠 RLS 篩選：主辦組織與 lessor、mandator、mandatary 讀得到整個案件的成員，其他關係讀不到，名稱是 null。
 * 別的組織主辦的案件，不給連到的包租案件 ID（轉租案件的 `linkedMasterLeaseCaseId`），與詳情一致。
 * `sourceRequestId`：只列呼叫者組織自己主辦、來源是這份申請的案件（MIL-210 畫面段，業者申請詳情判斷已建立哪些案件）。不讀別的組織的案件。
 * 月租金只給主辦組織與租賃雙方、委託雙方、執業人員、經紀業者。轉租案件的 `owner` 只讀得到租期與狀態（MIL-211，P0-09 AC5）：
 * 轉租租金是包租業者與次承租人之間的約定，屋主不需要，也不該讀到。
 */
export async function listCaseSummaries(tx: OrgTx, filter: { propertyId?: string; sourceRequestId?: string } = {}): Promise<CaseSummary[]> {
  const { rows } = await tx.query<SummaryRow>(
    `SELECT k.id, k.org_id, o.name AS org_name, k.case_kind, k.state, k.business_type, k.title,
            k.property_id, org.case_prerequisite_id(k.org_id, k.id, 'managed_under') AS linked_mandate_case_id,
            CASE WHEN k.org_id = current_setting('app.org_id', true) THEN org.case_prerequisite_id(k.org_id, k.id, 'sublet_under') END AS linked_master_lease_case_id,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            CASE WHEN k.org_id = current_setting('app.org_id', true)
                   OR org.case_relations_of_current_party(k.id)
                      && ARRAY['lessor', 'lessee', 'co_lessee', 'mandator', 'mandatary', 'practitioner', 'broker']
                 THEN k.monthly_rent END AS monthly_rent,
            k.created_at, k.updated_at, c.status AS contract_status,
            CASE WHEN k.org_id = current_setting('app.org_id', true) THEN org.case_end_source(k.org_id, k.id) END AS end_source,
            ${MEMBER_NAMES_SQL("m.case_id = k.id AND m.relation IN ('lessee', 'co_lessee') AND upper_inf(m.valid_period)")} AS lessee_names
       FROM org.cases k
       JOIN control.orgs o ON o.id = k.org_id
       LEFT JOIN org.contracts c ON c.id = org.case_contract_id(k.org_id, k.id)
      WHERE ($1::text IS NULL OR k.property_id = $1)
        AND ($2::text IS NULL OR (k.source_request_id = $2 AND k.org_id = current_setting('app.org_id', true)))
      ORDER BY k.id DESC`,
    [filter.propertyId ?? null, filter.sourceRequestId ?? null],
  );
  return rows.map((r) => ({
    id: r.id,
    orgId: r.org_id,
    orgName: r.org_name,
    kind: kindOf(r.case_kind),
    caseKind: r.case_kind,
    state: r.state,
    businessType: r.business_type,
    title: r.title,
    propertyId: r.property_id,
    linkedMandateCaseId: r.linked_mandate_case_id,
    linkedMasterLeaseCaseId: r.linked_master_lease_case_id,
    termStart: r.term_start,
    termEnd: r.term_end,
    monthlyRent: r.monthly_rent,
    contractStatus: r.contract_status,
    endSource: r.end_source,
    lesseeNames: r.lessee_names,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at ? r.updated_at.toISOString() : null,
  }));
}

/**
 * 目前身分（`app.party_id`）在這個案件現在有效的關係。看不到的案件、不是成員、沒有 party 脈絡，都回空陣列。
 * 用資料庫的 `org.case_relations_of_current_party`，與讀取政策同一個時鐘與同一份判斷。
 */
export async function listCurrentPartyRelations(tx: OrgTx, caseId: string): Promise<CaseMemberRelation[]> {
  const { rows } = await tx.query<{ relations: CaseMemberRelation[] }>('SELECT org.case_relations_of_current_party($1) AS relations', [caseId]);
  return rows[0]?.relations ?? [];
}

/**
 * 案件現在有效、而且算數的某個關係的成員（最早加入的一位）的姓名與 email。讀不到時回 null。
 * 靠在職身分才有的列，當事人離開組織之後不算（org.case_member_live，migration 0610）：
 * 回傳的 email 會用來寄含別人姓名的通知、帶進合約當簽署的地址，不得給已經離開的人。
 * 不握住成員資格的鎖（第三個參數是 false）：呼叫端多半已經鎖了案件，再等成員資格會違反鎖的順序。寄出之前另外再問一次。
 * 建包租合約時，出租人的姓名與 email 取自案件的 `lessor` 成員（由申請帶入的屋主），不取自使用者輸入。
 */
export async function findActiveMemberIdentity(
  tx: OrgTx,
  caseId: string,
  relation: CaseMemberRelation,
): Promise<{ partyId: string; displayName: string; email: string } | null> {
  const { rows } = await tx.query<{ party_id: string; display_name: string; email: string }>(
    `SELECT m.party_id, ${CASE_MEMBER_NAME_SQL('m.id')} AS display_name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.relation = $2 AND upper_inf(m.valid_period) AND ${memberLiveSql('m', { hold: false })}
      ORDER BY m.id LIMIT 1`,
    [caseId, relation],
  );
  const row = rows[0];
  return row ? { partyId: row.party_id, displayName: row.display_name, email: row.email } : null;
}

export async function getOrgName(tx: OrgTx, orgId: string): Promise<string | null> {
  const { rows } = await tx.query<{ name: string }>('SELECT name FROM control.orgs WHERE id = $1', [orgId]);
  return rows[0]?.name ?? null;
}

/** 案件詳情「合約」分頁的一列。 */
export interface CaseContractRow {
  id: string;
  status: string;
  derivedFrom: string | null;
  createdAt: string;
  /** 是不是案件的目前合約。 */
  isCurrent: boolean;
}

/** 案件下的合約，新的在前。主辦組織與 lessor 等關係讀得到（contracts 的 member_read 政策）。 */
export async function listContractsOfCase(tx: OrgTx, caseId: string): Promise<CaseContractRow[]> {
  const { rows } = await tx.query<{ id: string; status: string; derived_from: string | null; created_at: Date; is_current: boolean }>(
    `SELECT c.id, c.status, c.derived_from, c.created_at, (c.id = org.case_contract_id(k.org_id, k.id)) AS is_current
       FROM org.contracts c JOIN org.cases k ON k.id = c.case_id
      WHERE c.case_id = $1 ORDER BY c.id DESC`,
    [caseId],
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    derivedFrom: r.derived_from,
    createdAt: r.created_at.toISOString(),
    isCurrent: r.is_current,
  }));
}

/** 案件下還有沒有合約（不分狀態）。 */
export async function caseHasContracts(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query('SELECT 1 FROM org.contracts WHERE case_id = $1 LIMIT 1', [caseId]);
  return rows.length > 0;
}

/**
 * 委託管理與委託租賃案件的委託期間（MIL-245）：送簽時從合約的 `termStart`、`termEnd` 寫進案件。
 * 只在案件還是草稿時寫：案件離開草稿之後觸發器不讓改（cases_term_freeze）。
 * 呼叫端必須在 `contract_sent` 轉移之前呼叫，案件才還在草稿。回是否有寫入。
 */
export async function setMandateTerm(tx: OrgTx, caseId: string, term: { termStart: string | null; termEnd: string | null }, now: Date): Promise<boolean> {
  const { rows } = await tx.query(
    `UPDATE org.cases SET term_start = $2::date, term_end = $3::date, updated_at = $4
      WHERE id = $1 AND case_kind IN ('management', 'letting_mandate') AND state = 'draft' RETURNING id`,
    [caseId, term.termStart, term.termEnd, now.toISOString()],
  );
  return rows.length > 0;
}
