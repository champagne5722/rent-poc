// 指派的 repository（MIL-69 建立，MIL-85 搬進 PostgreSQL，MIL-200 改存案件成員）。
// 判定事實快照在 MIL-70 改由簽章紀錄承接，見 src/lib/signature-records/。
//
// 指派存成案件成員（org.case_members 的席位欄）。簽章人員是案件的成員，整批取代在草稿合約上做，案件成員同時只有一列有效。
// 寫入時要帶執業人員的 party ID 與關係（practitioner 或 broker），由呼叫端在交易外查登錄後帶進來，
// repository 不碰登錄（ADR-0012 決議 10）。建約路徑建立的合約都屬於一個案件。沒有案件的合約不能指派。
//
// 形狀照 src/lib/contracts/repository.ts：第一個參數是 withTx 給的 tx（OrgTx），
// 不傳 org_id：INSERT 取交易的 app.org_id，查詢靠 RLS 篩選。別的組織的合約和不存在的合約沒有差別。

import { getContractCaseId } from '../contracts/repository';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { BROKER_SLOT } from './broker-slot';
import type { PractitionerAssignmentInput } from './seats';

export type { PractitionerAssignmentInput };

export interface PractitionerAssignment extends PractitionerAssignmentInput {
  assignedAt: string;
}

/** 案件成員那一邊需要的席位資料：執業人員的 party 與關係。 */
export interface CaseSeatMember {
  slot: string;
  /** 執業人員自己的 party ID，登錄的 `PractitionerCandidate.partyId`。 */
  partyId: string;
  relation: 'practitioner' | 'broker';
}

interface AssignmentRow {
  slot: string;
  entity_id: string;
  practitioner_id: string;
  party_signer_id: string | null;
  assigned_at: Date;
}

const toAssignment = (r: AssignmentRow): PractitionerAssignment => ({
  slot: r.slot,
  entityId: r.entity_id,
  practitionerId: r.practitioner_id,
  partySignerId: r.party_signer_id,
  assignedAt: r.assigned_at.toISOString(),
});

/** 合約的指派，也就是案件現在有效的席位成員。合約不存在或看不到時是空的。 */
export async function getAssignments(tx: OrgTx, contractId: string): Promise<PractitionerAssignment[]> {
  const caseId = await getContractCaseId(tx, contractId);
  if (!caseId) return [];
  const { rows } = await tx.query<AssignmentRow>(
    `SELECT slot, entity_id, employment_id AS practitioner_id, party_signer_id, lower(valid_period) AS assigned_at
       FROM org.case_members
      WHERE case_id = $1 AND slot IS NOT NULL AND valid_period @> now() ORDER BY slot`,
    [caseId],
  );
  return rows.map(toAssignment);
}

const INSERT_SEAT_MEMBER = `INSERT INTO org.case_members
    (id, org_id, case_id, party_id, relation, slot, entity_id, employment_id, party_signer_id)
  VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8)`;

/**
 * 寫入指派之前呼叫：這些執業主體現在是不是都屬於目前的組織，並鎖到交易結束（registry.hold_own_practice_entities，migration 0610）。
 * 登錄在開寫入交易之前查過一次，查過之後執業主體可能被審核台改判給別的組織。false 時不得寫入，回和一開始就查不到相同的回應。
 * 席位寫入當下由資料庫記住是哪個組織派的，沒有先過這一關的席位分不出依據，一律不算數。
 */
export async function holdOwnEntities(tx: OrgTx, assignments: readonly PractitionerAssignmentInput[]): Promise<boolean> {
  if (assignments.length === 0) return true;
  const { rows } = await tx.query<{ own: boolean }>('SELECT registry.hold_own_practice_entities($1::text[]) AS own', [assignments.map((a) => a.entityId)]);
  return rows[0].own;
}

/**
 * 整批取代。改派與取消都走這裡，不留舊資料。同一個席位出現兩次時整批拒絕（唯一鍵），交易回滾。
 * 合約不存在（含別的組織的合約）時丟錯。
 *
 * `seats` 必須涵蓋每一個指派的席位（執業人員的 party 與關係），缺少時丟錯。
 * 同一個案件的席位成員整批取代：先刪掉案件上帶席位欄的成員，再寫新的。仲介成交的經紀人席位由經紀業者指派，不動。一般成員（承租人、共同承租人等）不動。
 */
export async function replaceAssignments(
  tx: OrgTx,
  contractId: string,
  assignments: readonly PractitionerAssignmentInput[],
  seats: readonly CaseSeatMember[] = [],
): Promise<void> {
  const caseId = await getContractCaseId(tx, contractId);
  if (!caseId) throw new Error(`合約 ${contractId} 沒有案件，不能指派執業人員`);
  const seatBySlot = new Map(seats.map((s) => [s.slot, s]));
  for (const a of assignments) {
    if (!seatBySlot.has(a.slot)) throw new Error(`案件下的指派缺少席位成員資料：${a.slot}`);
  }
  await tx.query('DELETE FROM org.case_members WHERE case_id = $1 AND slot IS NOT NULL AND slot <> $2', [caseId, BROKER_SLOT]);
  for (const a of assignments) {
    const seat = seatBySlot.get(a.slot)!;
    await tx.query(INSERT_SEAT_MEMBER, [
      newUlid(),
      caseId,
      seat.partyId,
      seat.relation,
      a.slot,
      a.entityId,
      a.practitionerId,
      a.partySignerId,
    ]);
  }
}
