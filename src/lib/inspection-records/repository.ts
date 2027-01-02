import { isEntrustmentCaseKind, type StatutoryCaseKind } from '../cases/case-kind';
import { appendAudit } from '../audit';
import { BRAND_NAME } from '../brand-name';
import { Forbidden } from '../authorize';
import { isTenantRelation } from '../cases';
import type { CaseMemberTx } from '../case-store';
import { isCancelledBeforeStart, reportInterruptedCancellation } from '../before-start-cancellation/interrupt';
import { lockCase } from '../case-store/case-lock';
import { getOrgName } from '../case-store/repository';
import type { StoredPhoto } from '../file-store';
import { notify, NotifyInputError, type NotifyReceipt } from '../notifications';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { compareHandoverRecords, decideHandoverRecordTransition, decideLesseeConfirmation, type HandoverRecordState } from '../tenancy-records';
import { advanceCaseAfterMoveOutInspection, type AdvanceOutcome } from './case-advance';
import {
  applyDraftPatch,
  MAX_PHOTOS_PER_RECORD,
  MAX_PHOTOS_PER_SUPPLEMENT,
  missingForSubmit,
  patchedFields,
  snapshotEquipmentRows,
  toComparableContent,
  type DraftPatch,
  type SubmitMissing,
  type SupplementInput,
} from './content';
import { chooseCurrent, currentOptionsOf, loadCurrentCandidates, refreshCurrent, withCurrent } from './current-movables';
import type {
  ConfirmationMethod,
  DemandMethod,
  InspectionAudience,
  InspectionConfirmation,
  InspectionDemandNotice,
  InspectionDemandState,
  InspectionKind,
  InspectionPhoto,
  InspectionProgress,
  InspectionRecord,
  InspectionRow,
  InspectionSupplement,
  InspectionView,
  MoveOutComparison,
  SupplementSide,
} from './types';
import { CASE_MEMBER_NAME_SQL, CASE_PARTY_NAME_SQL } from '../case-store/party-name-sql';

// 點交紀錄的 repository（MIL-135，ADR-0051 決議 3）。
//
// 兩種呼叫者，兩種交易：
// - 出租方（自管、包租、轉租案件的主辦組織）：第一個參數是 OrgTx，route 在 authorize('inspection.record') 之後呼叫。
//   每個查詢都帶 caseId 與 org_id，別的組織的案件與不存在的案件沒有差別。
// - 承租人：第一個參數是 CaseMemberTx（withCaseMemberTx 第 3 步之後的交易，看得到整個組織的資料）。
//   每個查詢都用 tx.caseId 過濾，不接受呼叫端傳別的案件。承租人只有兩個寫入方法：
//   confirmInspection 與 addLesseeSupplement。承租人的 party ID 讀自資料庫的 app.party_id，不收呼叫端傳入的值。
//
// 承租人看不到草稿：member_read 政策擋，但 CaseMemberTx 在案件的組織脈絡內，政策不擋，所以讀取函式用 audience 參數明確過濾。
// 通知與稽核事件和業務資料在同一個交易。email 要等交易提交後，由 route 用回傳的單據呼叫 dispatchNotificationEmail。

const ORG = `current_setting('app.org_id', true)`;

interface RecordRow {
  id: string;
  case_id: string;
  kind: InspectionKind;
  state: HandoverRecordState;
  inspected_on: string | null;
  electricity: number | null;
  gas: number | null;
  water: number | null;
  equipment_rows: InspectionRow[];
  note: string;
  created_by_party_id: string;
  created_at: Date;
  submitted_at: Date | null;
  confirmed_at: Date | null;
  deemed_completed_at: Date | null;
  deemed_notice_id: string | null;
}

const RECORD_COLUMNS = `id, case_id, kind, state, to_char(inspected_on, 'YYYY-MM-DD') AS inspected_on,
  electricity_reading::float8 AS electricity, gas_reading::float8 AS gas, water_reading::float8 AS water,
  equipment_rows, note, created_by_party_id, created_at, submitted_at, confirmed_at, deemed_completed_at, deemed_notice_id`;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toRecord(row: RecordRow): InspectionRecord {
  return {
    id: row.id,
    caseId: row.case_id,
    kind: row.kind,
    state: row.state,
    inspectedOn: row.inspected_on,
    meters: { electricity: row.electricity, gas: row.gas, water: row.water },
    rows: row.equipment_rows,
    note: row.note,
    createdByPartyId: row.created_by_party_id,
    createdAt: row.created_at.toISOString(),
    submittedAt: iso(row.submitted_at),
    confirmedAt: iso(row.confirmed_at),
    deemedCompletedAt: iso(row.deemed_completed_at),
    deemedNoticeId: row.deemed_notice_id,
  };
}

/** 讀一筆紀錄。lock 為真時鎖列（FOR UPDATE），之後在同一個交易改它。承租人不得讀草稿。 */
export async function findRecord(
  tx: OrgTx,
  caseId: string,
  where: { id: string } | { kind: InspectionKind },
  audience: InspectionAudience,
  lock = false,
): Promise<InspectionRecord | null> {
  const column = 'id' in where ? 'id' : 'kind';
  const value = 'id' in where ? where.id : where.kind;
  const { rows } = await tx.query<RecordRow>(
    `SELECT ${RECORD_COLUMNS} FROM org.inspection_records
      WHERE case_id = $1 AND org_id = ${ORG} AND ${column} = $2 AND state <> 'withdrawn' ${audience === 'lessee' ? `AND state <> 'draft'` : ''}${lock ? ' FOR UPDATE' : ''}`,
    [caseId, value],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

export interface RequiredLessee {
  partyId: string;
  relation: 'lessee' | 'co_lessee';
  name: string;
  email: string;
}

/** 案件目前有效的承租人與共同承租人。必須全部確認，點交紀錄才算確認完成。 */
export async function requiredLessees(tx: OrgTx, caseId: string): Promise<RequiredLessee[]> {
  const { rows } = await tx.query<{ party_id: string; relation: 'lessee' | 'co_lessee'; display_name: string; email: string }>(
    `SELECT DISTINCT ON (m.party_id) m.party_id, m.relation, ${CASE_MEMBER_NAME_SQL('m.id')} AS display_name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.org_id = ${ORG} AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()
      ORDER BY m.party_id, m.relation`,
    [caseId],
  );
  return rows.map((r) => ({ partyId: r.party_id, relation: r.relation, name: r.display_name, email: r.email }));
}

export async function confirmedPartyIds(tx: OrgTx, recordId: string): Promise<string[]> {
  const { rows } = await tx.query<{ party_id: string }>(
    `SELECT party_id FROM org.inspection_confirmations WHERE record_id = $1 AND org_id = ${ORG}`,
    [recordId],
  );
  return rows.map((r) => r.party_id);
}

// --- 讀取 ---------------------------------------------------------------------------------------------

interface PhotoRow {
  id: string;
  record_id: string;
  supplement_id: string | null;
  row_no: number | null;
  caption: string;
  file_name: string;
  content_type: string;
  byte_size: number;
  created_at: Date;
}

const toPhoto = (r: PhotoRow): InspectionPhoto => ({
  id: r.id,
  recordId: r.record_id,
  supplementId: r.supplement_id,
  rowNo: r.row_no,
  caption: r.caption,
  fileName: r.file_name,
  contentType: r.content_type,
  byteSize: r.byte_size,
  createdAt: r.created_at.toISOString(),
});

/** 資料庫的台北日期（YYYY-MM-DD）。催告的期限一律用它判斷，不用應用程式的時鐘。 */
export async function dbToday(tx: OrgTx): Promise<string> {
  const { rows } = await tx.query<{ today: string }>(`SELECT to_char(org.inspection_today(), 'YYYY-MM-DD') AS today`);
  return rows[0].today;
}

interface NoticeRow {
  id: string;
  record_id: string;
  noticed_on: string;
  deadline_on: string;
  method: DemandMethod;
  content: string;
  display_name: string;
  created_at: Date;
}

const toNotice = (n: NoticeRow): InspectionDemandNotice => ({
  id: n.id,
  recordId: n.record_id,
  noticedOn: n.noticed_on,
  deadlineOn: n.deadline_on,
  method: n.method,
  content: n.content,
  recordedByName: n.display_name,
  createdAt: n.created_at.toISOString(),
});

/** 一份點交紀錄的催告，由早到晚。 */
export async function listDemandNotices(tx: OrgTx, caseId: string, recordId: string): Promise<InspectionDemandNotice[]> {
  const { rows } = await tx.query<NoticeRow>(
    `SELECT n.id, n.record_id, to_char(n.noticed_on, 'YYYY-MM-DD') AS noticed_on, to_char(n.deadline_on, 'YYYY-MM-DD') AS deadline_on,
            n.method, n.content, ${CASE_PARTY_NAME_SQL('n.case_id', 'p.id', { at: 'n.created_at' })} AS display_name, n.created_at
       FROM org.inspection_demand_notices n JOIN control.parties p ON p.id = n.recorded_by_party_id
      WHERE n.record_id = $1 AND n.case_id = $2 AND n.org_id = ${ORG} ORDER BY n.created_at, n.id`,
    [recordId, caseId],
  );
  return rows.map(toNotice);
}

/** 所定期限最晚的那一筆（相同時取 ID 較大的）。沒有催告回 null。視為完成必須依據這一筆。 */
export function latestDeadlineNotice(notices: readonly InspectionDemandNotice[]): InspectionDemandNotice | null {
  return notices.reduce<InspectionDemandNotice | null>(
    (best, n) => (best === null || n.deadlineOn > best.deadlineOn || (n.deadlineOn === best.deadlineOn && n.id > best.id) ? n : best),
    null,
  );
}

async function loadDemandState(tx: OrgTx, record: InspectionRecord): Promise<InspectionDemandState> {
  if (record.kind !== 'move_out') return { notices: [], latestDeadlineOn: null, deadlinePassed: false, canDeemCompleted: false };
  const notices = await listDemandNotices(tx, record.caseId, record.id);
  const latest = latestDeadlineNotice(notices);
  const deadlinePassed = latest !== null && (await dbToday(tx)) > latest.deadlineOn;
  return {
    notices,
    latestDeadlineOn: latest?.deadlineOn ?? null,
    deadlinePassed,
    canDeemCompleted: deadlinePassed && record.state === 'pending_lessee_confirmation',
  };
}

/**
 * 退租點交的逐列對照。基準是入住點交：已送出才算（草稿還會改，不是雙方認得的事實）。
 * 沒有入住點交時，基準是退租點交自己的設備列（建立時從合約凍結的設備附件快照），每一列入住狀態是空字串，度數不能比較。
 */
async function loadMoveOutComparison(tx: OrgTx, record: InspectionRecord): Promise<MoveOutComparison> {
  const moveIn = await findRecord(tx, record.caseId, { kind: 'move_in' }, 'lessee');
  const content = toComparableContent(record);
  if (moveIn) {
    return { baseline: 'move_in_record', moveInRecordId: moveIn.id, comparison: compareHandoverRecords(toComparableContent(moveIn), content) };
  }
  const annex = { meters: {}, rows: record.rows.map((r) => ({ rowNo: r.rowNo, movableId: r.movableId, name: r.name, condition: '' })) };
  return { baseline: 'contract_annex', moveInRecordId: null, comparison: compareHandoverRecords(annex, content) };
}

async function buildView(tx: OrgTx, record: InspectionRecord, audience: InspectionAudience): Promise<InspectionView> {
  const photos = await tx.query<PhotoRow>(
    `SELECT id, record_id, supplement_id, row_no, caption, file_name, content_type, byte_size, created_at
       FROM org.inspection_photos WHERE record_id = $1 AND case_id = $2 AND org_id = ${ORG} ORDER BY id`,
    [record.id, record.caseId],
  );
  const supplements = await tx.query<{
    id: string;
    record_id: string;
    author_side: SupplementSide;
    display_name: string;
    stance: 'note' | 'disagree';
    body: string;
    created_at: Date;
  }>(
    `SELECT s.id, s.record_id, s.author_side, ${CASE_PARTY_NAME_SQL('s.case_id', 'p.id', { at: 's.created_at' })} AS display_name, s.stance, s.body, s.created_at
       FROM org.inspection_supplements s JOIN control.parties p ON p.id = s.author_party_id
      WHERE s.record_id = $1 AND s.case_id = $2 AND s.org_id = ${ORG} ORDER BY s.id`,
    [record.id, record.caseId],
  );
  const confirmations = await tx.query<{
    party_id: string;
    display_name: string;
    relation: 'lessee' | 'co_lessee';
    confirmed_at: Date;
    method: ConfirmationMethod;
    recorded_by_name: string | null;
  }>(
    `SELECT c.party_id, ${CASE_PARTY_NAME_SQL('c.case_id', 'p.id', { relation: 'c.relation', at: 'c.confirmed_at' })} AS display_name, c.relation, c.confirmed_at, c.method,
            CASE WHEN rp.id IS NOT NULL THEN ${CASE_PARTY_NAME_SQL('c.case_id', 'rp.id', { at: 'c.confirmed_at' })} END AS recorded_by_name
       FROM org.inspection_confirmations c JOIN control.parties p ON p.id = c.party_id
       LEFT JOIN control.parties rp ON rp.id = c.recorded_by_party_id
      WHERE c.record_id = $1 AND c.case_id = $2 AND c.org_id = ${ORG} ORDER BY c.id`,
    [record.id, record.caseId],
  );
  const required = await requiredLessees(tx, record.caseId);
  const confirmedIds = new Set(confirmations.rows.map((c) => c.party_id));
  const progress: InspectionProgress = {
    requiredCount: required.length,
    confirmedCount: required.filter((l) => confirmedIds.has(l.partyId)).length,
  };
  const external = await tx.query<{ completed_on: string; created_at: Date }>(
    `SELECT to_char(completed_on, 'YYYY-MM-DD') AS completed_on, created_at
       FROM org.inspection_external_completions WHERE inspection_id = $1 AND case_id = $2 AND org_id = ${ORG}`,
    [record.id, record.caseId],
  );
  return {
    record,
    demand: await loadDemandState(tx, record),
    comparison: record.kind === 'move_out' ? await loadMoveOutComparison(tx, record) : null,
    photos: photos.rows.map(toPhoto),
    supplements: supplements.rows.map(
      (s): InspectionSupplement => ({
        id: s.id,
        recordId: s.record_id,
        authorSide: s.author_side,
        authorName: s.display_name,
        stance: s.stance,
        body: s.body,
        createdAt: s.created_at.toISOString(),
      }),
    ),
    confirmations: confirmations.rows.map(
      (c): InspectionConfirmation => ({
        partyId: c.party_id,
        partyName: c.display_name,
        relation: c.relation,
        confirmedAt: c.confirmed_at.toISOString(),
        method: c.method,
        recordedByName: c.recorded_by_name,
      }),
    ),
    progress,
    certificateExternalCompletion: external.rows[0]
      ? { completedOn: external.rows[0].completed_on, recordedAt: external.rows[0].created_at.toISOString() }
      : null,
    ...(audience === 'lessor' && record.kind === 'move_out' && record.state === 'draft' && record.rows.length > 0
      ? { currentOptions: currentOptionsOf(await loadCurrentCandidates(tx, record.caseId)) }
      : {}),
  };
}

/** 案件的點交紀錄（含照片、補充紀錄、確認進度），入住在前。承租人看不到草稿。 */
export async function listInspections(tx: OrgTx, caseId: string, audience: InspectionAudience): Promise<InspectionView[]> {
  const { rows } = await tx.query<RecordRow>(
    `SELECT ${RECORD_COLUMNS} FROM org.inspection_records
      WHERE case_id = $1 AND org_id = ${ORG} AND state <> 'withdrawn' ${audience === 'lessee' ? `AND state <> 'draft'` : ''} ORDER BY kind ASC`,
    [caseId],
  );
  return Promise.all(rows.map((r) => buildView(tx, toRecord(r), audience)));
}

/** 單筆。找不到（含承租人讀草稿）回 null。 */
export async function getInspection(tx: OrgTx, caseId: string, recordId: string, audience: InspectionAudience): Promise<InspectionView | null> {
  const record = await findRecord(tx, caseId, { id: recordId }, audience);
  return record ? buildView(tx, record, audience) : null;
}

export interface PhotoFile {
  objectKey: string;
  sha256: string;
  contentType: string;
  fileName: string;
}

/** 下載照片前查檔案紀錄。承租人讀不到草稿的照片。查到後由 route 在交易外讀 FileStore 並核對 SHA-256。 */
export async function findPhotoFile(tx: OrgTx, caseId: string, recordId: string, photoId: string, audience: InspectionAudience): Promise<PhotoFile | null> {
  const { rows } = await tx.query<{ object_key: string; sha256: string; content_type: string; file_name: string }>(
    `SELECT p.object_key, p.sha256, p.content_type, p.file_name
       FROM org.inspection_photos p JOIN org.inspection_records r ON r.org_id = p.org_id AND r.id = p.record_id
      WHERE p.id = $1 AND p.record_id = $2 AND p.case_id = $3 AND p.org_id = ${ORG} ${audience === 'lessee' ? `AND r.state <> 'draft'` : ''}`,
    [photoId, recordId, caseId],
  );
  const r = rows[0];
  return r ? { objectKey: r.object_key, sha256: r.sha256, contentType: r.content_type, fileName: r.file_name } : null;
}

// --- 出租方：建立、改草稿、送出 --------------------------------------------------------------------------

export type CreateFailure = 'not_applicable' | 'wrong_state' | 'not_in_move_out' | 'no_completed_contract' | 'already_exists' | 'equipment_too_large';

export type CreateResult = { ok: true; view: InspectionView } | { ok: false; reason: CreateFailure };

/**
 * 建立點交的草稿。條件：租賃、包租或轉租案件（委託管理案件沒有承租人）、目前合約已完成。
 * 入住點交（move_in）要案件在 active。退租點交（move_out，MIL-136）要案件在 move_out：先發起退租，才能建退租點交。
 * 同一個案件同一個種類只有一筆：已經有就回 already_exists，不覆蓋。
 * 設備列從目前合約的 equipmentAnnex 整列快照，之後不再讀合約。入住與退租用動產編號對照（#519）。
 * 退租點交的每一列預填現在的那一件：還在就是原本那一件，汰換過就沿取代關係往後找，找不到標成不在這個租賃單位（#520）。
 */
export async function createInspection(tx: OrgTx, input: { caseId: string; kind: InspectionKind; actorPartyId: string; now?: Date }): Promise<CreateResult> {
  const { rows } = await tx.query<{ case_kind: string; state: string; current_contract_id: string | null }>(
    `SELECT case_kind, state, org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases WHERE id = $1 AND org_id = ${ORG} FOR SHARE`,
    [input.caseId],
  );
  const kase = rows[0];
  if (!kase) throw new Error(`案件 ${input.caseId} 不存在`);
  if (isEntrustmentCaseKind(kase.case_kind as StatutoryCaseKind)) return { ok: false, reason: 'not_applicable' };
  if (input.kind === 'move_in' && kase.state !== 'active') return { ok: false, reason: 'wrong_state' };
  if (input.kind === 'move_out' && kase.state !== 'move_out') return { ok: false, reason: 'not_in_move_out' };
  const contract = kase.current_contract_id
    ? (
        await tx.query<{ status: string; fields: Parameters<typeof snapshotEquipmentRows>[0] }>(
          `SELECT status, fields FROM org.contracts WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`,
          [kase.current_contract_id, input.caseId],
        )
      ).rows[0]
    : undefined;
  if (!contract || contract.status !== 'completed') return { ok: false, reason: 'no_completed_contract' };
  const annex = snapshotEquipmentRows(contract.fields);
  if (annex === null) return { ok: false, reason: 'equipment_too_large' };
  const candidates = input.kind === 'move_out' && annex.length > 0 ? await loadCurrentCandidates(tx, input.caseId) : [];
  const equipment = input.kind === 'move_out' ? annex.map((row) => withCurrent(row, candidates)) : annex;

  const id = newUlid();
  const inserted = await tx.query(
    `INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, created_by_party_id, created_at)
     VALUES ($1, ${ORG}, $2, $3, $4::jsonb, $5, COALESCE($6::timestamptz, now()))
     ON CONFLICT (org_id, case_id, kind) WHERE state <> 'withdrawn' DO NOTHING RETURNING id`,
    [id, input.caseId, input.kind, JSON.stringify(equipment), input.actorPartyId, input.now ?? null],
  );
  if (inserted.rows.length === 0) return { ok: false, reason: 'already_exists' };
  await appendAudit(tx, {
    action: 'inspection.create',
    object: { type: 'inspection', id },
    payload: { caseId: input.caseId, kind: input.kind, rowCount: equipment.length },
  });
  return { ok: true, view: (await getInspection(tx, input.caseId, id, 'lessor'))! };
}

/** current_not_allowed：入住點交沒有現在的動產。current_unavailable：選的動產不在候選集合。 */
export type DraftFailure = 'not_found' | 'immutable_use_supplement' | 'unknown_row' | 'current_not_allowed' | 'current_unavailable';

export type UpdateDraftResult = { ok: true; view: InspectionView } | { ok: false; reason: DraftFailure };

/** 改草稿的內容。已送出的紀錄回 immutable_use_supplement（資料庫的觸發器也會擋）。 */
export async function updateDraft(tx: OrgTx, input: { caseId: string; recordId: string; patch: DraftPatch }): Promise<UpdateDraftResult> {
  const record = await findRecord(tx, input.caseId, { id: input.recordId }, 'lessor', true);
  if (!record) return { ok: false, reason: 'not_found' };
  const decision = decideHandoverRecordTransition(record.state, { type: 'edit_content' });
  if (!decision.ok) return { ok: false, reason: 'immutable_use_supplement' };
  const next = applyDraftPatch(record, input.patch);
  if (!next) return { ok: false, reason: 'unknown_row' };
  const choices = (input.patch.rows ?? []).filter((r) => r.currentMovableId !== undefined);
  if (choices.length > 0) {
    if (record.kind !== 'move_out') return { ok: false, reason: 'current_not_allowed' };
    const candidates = await loadCurrentCandidates(tx, input.caseId);
    for (const choice of choices) {
      const index = next.rows.findIndex((r) => r.rowNo === choice.rowNo);
      const before = next.rows[index];
      // 沒有改的選擇只更新內容（例如數量）。那一件之後被汰換或搬走時先保留，其他欄位仍要存得進去，送出時才擋
      if (choice.currentMovableId === (before.current?.movableId ?? null)) {
        next.rows[index] = refreshCurrent(before, candidates) ?? before;
        continue;
      }
      const chosen = chooseCurrent(before, choice.currentMovableId ?? null, candidates);
      if (!chosen) return { ok: false, reason: 'current_unavailable' };
      next.rows[index] = chosen;
    }
  }
  await tx.query(
    `UPDATE org.inspection_records
        SET inspected_on = $3, electricity_reading = $4, gas_reading = $5, water_reading = $6, equipment_rows = $7::jsonb, note = $8
      WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`,
    [
      record.id,
      record.caseId,
      next.inspectedOn,
      next.meters.electricity,
      next.meters.gas,
      next.meters.water,
      JSON.stringify(next.rows),
      next.note,
    ],
  );
  await appendAudit(tx, {
    action: 'inspection.update',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: record.caseId, fields: patchedFields(input.patch) },
  });
  return { ok: true, view: (await getInspection(tx, input.caseId, record.id, 'lessor'))! };
}

/**
 * case_cancelled：案件已在起租前解除（#1561）。
 * current_unavailable：草稿選的現在的動產，送出時已汰換、搬走或不再使用，必須重選。
 */
export type SubmitFailure = 'not_found' | 'case_cancelled' | 'invalid_transition' | 'incomplete' | 'no_lessee' | 'current_unavailable';

export type SubmitResult =
  | { ok: true; view: InspectionView; notices: NotifyReceipt[] }
  | { ok: false; reason: SubmitFailure; missing?: SubmitMissing[] };

/** 通知信的本文：不放屋況細節，只放「有一筆入住點交待你確認」與連結。連結用 APP_ORIGIN，沒設定時請收件人登入後到我的案件。 */
export function submittedEmailText(caseId: string, origin: string | undefined = process.env.APP_ORIGIN, kind: InspectionKind = 'move_in'): string {
  const lines = [`有一筆${KIND_LABEL[kind]}待你確認。`];
  lines.push(origin ? `連結：${origin.replace(/\/+$/, '')}/tenant/cases/${caseId}` : '登入後，到「我的案件」就能找到。');
  return lines.join('\n');
}

const KIND_LABEL: Record<InspectionKind, string> = { move_in: '入住點交', move_out: '退租點交' };

/** 承租人標示不同意時通知主辦組織的標題與種類。 */
export const DISAGREED_NOTICE = (kind: InspectionKind) => ({ kind: 'inspection.disagreed', title: `承租人對${KIND_LABEL[kind]}標示不同意` }) as const;

export const SUBMITTED_NOTICE = { kind: 'inspection.submitted', title: '有一筆入住點交待你確認' } as const;

/** 送出時通知承租人的標題與種類。退租點交也用 inspection.submitted。 */
export const submittedNotice = (kind: InspectionKind) => ({ kind: 'inspection.submitted', title: `有一筆${KIND_LABEL[kind]}待你確認` }) as const;

/**
 * 出租方送出，視為出租方確認。必填欄位不齊回 incomplete。案件沒有有效的承租人回 no_lessee（沒人能確認）。
 * 通知每位承租人與共同承租人：只寄 email（inApp: false），寄件名義是主辦組織。承租人不上線時平台不代為確認，
 * 點交停在待承租人確認（沒有逾期視為確認）。回傳的 notices 由 route 在提交後派送。
 */
/** `now` 是送出的時間，預設是資料庫的現在。 */
export async function submitInspection(tx: OrgTx, input: { caseId: string; recordId: string; actorPartyId: string; now?: Date }): Promise<SubmitResult> {
  const record = await findRecord(tx, input.caseId, { id: input.recordId }, 'lessor', true);
  if (!record) return { ok: false, reason: 'not_found' };
  const decision = decideHandoverRecordTransition(record.state, { type: 'submit' });
  if (!decision.ok) return { ok: false, reason: 'invalid_transition' };
  if (record.kind === 'move_in') {
    // 和承租人同意起租前解除同時發生時，兩邊都鎖案件，後到的讀到先到的結果（#1561）
    await lockCase(tx, input.caseId);
    if (await isCancelledBeforeStart(tx, input.caseId)) return { ok: false, reason: 'case_cancelled' };
  }
  const missing = missingForSubmit(record);
  if (missing.length > 0) return { ok: false, reason: 'incomplete', missing };
  const lessees = await requiredLessees(tx, input.caseId);
  if (lessees.length === 0) return { ok: false, reason: 'no_lessee' };

  // 送出後不得改，所以凍結前以當下的動產更新一次（#520）
  if (record.kind === 'move_out' && record.rows.some((r) => r.current)) {
    const candidates = await loadCurrentCandidates(tx, input.caseId);
    const rows: InspectionRow[] = [];
    for (const row of record.rows) {
      const fresh = refreshCurrent(row, candidates);
      if (!fresh) return { ok: false, reason: 'current_unavailable' };
      rows.push(fresh);
    }
    await tx.query(`UPDATE org.inspection_records SET equipment_rows = $3::jsonb WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`, [record.id, record.caseId, JSON.stringify(rows)]);
  }

  await tx.query(
    `UPDATE org.inspection_records SET state = $3, submitted_at = COALESCE($5::timestamptz, now()), submitted_by_party_id = $4
      WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`,
    [record.id, record.caseId, decision.state, input.actorPartyId, input.now ?? null],
  );

  const orgName = await getOrgName(tx, (await tx.query<{ org_id: string }>(`SELECT ${ORG} AS org_id`)).rows[0].org_id);
  const from = (orgName ?? BRAND_NAME).slice(0, 100);
  const notices: NotifyReceipt[] = [];
  for (const lessee of lessees) {
    try {
      notices.push(
        await notify(tx, {
          ...submittedNotice(record.kind),
          body: submittedEmailText(record.caseId, undefined, record.kind),
          inApp: false,
          email: { to: lessee.email, from, caseId: record.caseId },
        }),
      );
    } catch (error) {
      // 一個承租人的 email 不合格，不讓送出回滾：點交已送出，承租人登入後仍看得到
      if (!(error instanceof NotifyInputError)) throw error;
    }
  }
  if (record.kind === 'move_in') await reportInterruptedCancellation(tx, input.caseId);
  await appendAudit(tx, {
    action: 'inspection.submit',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: record.caseId, kind: record.kind, notified: notices.length },
  });
  return { ok: true, view: (await getInspection(tx, input.caseId, record.id, 'lessor'))!, notices };
}

// --- 照片 -------------------------------------------------------------------------------------------------

export type PhotoFailure = 'not_found' | 'immutable_use_supplement' | 'too_many' | 'unknown_row';

/** 新增草稿照片前的檢查：紀錄在草稿、張數沒超過上限。route 在寫 FileStore 之前呼叫，失敗就不寫檔。 */
export async function checkCanAddDraftPhoto(tx: OrgTx, caseId: string, recordId: string): Promise<{ ok: true } | { ok: false; reason: PhotoFailure }> {
  const record = await findRecord(tx, caseId, { id: recordId }, 'lessor');
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.state !== 'draft') return { ok: false, reason: 'immutable_use_supplement' };
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.inspection_photos WHERE record_id = $1 AND supplement_id IS NULL AND org_id = ${ORG}`,
    [recordId],
  );
  return rows[0].n >= MAX_PHOTOS_PER_RECORD ? { ok: false, reason: 'too_many' } : { ok: true };
}

export type AddPhotoResult = { ok: true; photo: InspectionPhoto } | { ok: false; reason: PhotoFailure };

/** 新增草稿照片。檔案已經在交易外寫進 FileStore，這裡只存 key 與 SHA-256。 */
export async function addDraftPhoto(
  tx: OrgTx,
  input: { caseId: string; recordId: string; actorPartyId: string; stored: StoredPhoto; rowNo: number | null; caption: string },
): Promise<AddPhotoResult> {
  const checked = await checkCanAddDraftPhoto(tx, input.caseId, input.recordId);
  if (!checked.ok) return checked;
  const record = (await findRecord(tx, input.caseId, { id: input.recordId }, 'lessor', true))!;
  if (input.rowNo !== null && !record.rows.some((r) => r.rowNo === input.rowNo)) return { ok: false, reason: 'unknown_row' };
  const photo = await insertPhoto(tx, record, null, input.actorPartyId, input.stored, input.rowNo, input.caption);
  return { ok: true, photo };
}

async function insertPhoto(
  tx: OrgTx,
  record: InspectionRecord,
  supplementId: string | null,
  actorPartyId: string,
  stored: StoredPhoto,
  rowNo: number | null,
  caption: string,
): Promise<InspectionPhoto> {
  const id = newUlid();
  const { rows } = await tx.query<PhotoRow>(
    `INSERT INTO org.inspection_photos
       (id, org_id, case_id, record_id, supplement_id, row_no, caption, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
     VALUES ($1, ${ORG}, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, record_id, supplement_id, row_no, caption, file_name, content_type, byte_size, created_at`,
    [id, record.caseId, record.id, supplementId, rowNo, caption.slice(0, 200), stored.objectKey, stored.sha256, stored.contentType, stored.byteSize, stored.fileName, actorPartyId],
  );
  await appendAudit(tx, {
    action: 'inspection.photo_add',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: record.caseId, photoId: id, byteSize: stored.byteSize, supplementId },
  });
  return toPhoto(rows[0]);
}

/** objectKey 是可以刪掉的檔案。空的代表檔案要留著：前一手的紀錄裡有這張照片（#1593）。 */
export type RemovePhotoResult = { ok: true; objectKey: string | null } | { ok: false; reason: 'not_found' | 'immutable_use_supplement' };

/** 刪草稿照片。回傳 object_key 讓 route 在提交後刪 FileStore 的檔案。補充紀錄的照片與送出後的照片不得刪。 */
export async function removeDraftPhoto(tx: OrgTx, input: { caseId: string; recordId: string; photoId: string }): Promise<RemovePhotoResult> {
  const record = await findRecord(tx, input.caseId, { id: input.recordId }, 'lessor', true);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.state !== 'draft') return { ok: false, reason: 'immutable_use_supplement' };
  const { rows } = await tx.query<{ object_key: string }>(
    `DELETE FROM org.inspection_photos WHERE id = $1 AND record_id = $2 AND case_id = $3 AND supplement_id IS NULL AND org_id = ${ORG} RETURNING object_key`,
    [input.photoId, record.id, input.caseId],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  await appendAudit(tx, {
    action: 'inspection.photo_remove',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: record.caseId, photoId: input.photoId },
  });
  const { rows: kept } = await tx.query<{ kept: boolean }>('SELECT org.earlier_record_has_photo($1, $2) AS kept', [input.caseId, input.photoId]);
  return { ok: true, objectKey: kept[0].kept ? null : rows[0].object_key };
}

// --- 補充紀錄 -----------------------------------------------------------------------------------------------

export type SupplementFailure = 'not_found' | 'record_is_draft' | 'too_many_photos';

export type SupplementResult = { ok: true; supplement: InspectionSupplement; photos: InspectionPhoto[] } | { ok: false; reason: SupplementFailure };

export interface SupplementPhotoInput {
  stored: StoredPhoto;
  caption: string;
}

async function insertSupplement(
  tx: OrgTx,
  input: { caseId: string; recordId: string; actorPartyId: string; side: SupplementSide; supplement: SupplementInput; photos: SupplementPhotoInput[] },
): Promise<SupplementResult> {
  const record = await findRecord(tx, input.caseId, { id: input.recordId }, input.side === 'lessee_side' ? 'lessee' : 'lessor', true);
  if (!record) return { ok: false, reason: 'not_found' };
  // 補充紀錄在待承租人確認與已確認都允許，草稿不允許（承租人讀不到草稿，所以只有出租方會走到這裡）
  if (!decideHandoverRecordTransition(record.state, { type: 'add_supplement' }).ok) return { ok: false, reason: 'record_is_draft' };
  if (input.photos.length > MAX_PHOTOS_PER_SUPPLEMENT) return { ok: false, reason: 'too_many_photos' };

  const id = newUlid();
  const { rows } = await tx.query<{ created_at: Date; display_name: string }>(
    `WITH ins AS (
       INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, stance, body)
       VALUES ($1, ${ORG}, $2, $3, $4, $5, $6, $7) RETURNING created_at, author_party_id, case_id)
     SELECT ins.created_at, ${CASE_PARTY_NAME_SQL('ins.case_id', 'p.id')} AS display_name FROM ins JOIN control.parties p ON p.id = ins.author_party_id`,
    [id, record.caseId, record.id, input.actorPartyId, input.side, input.supplement.stance, input.supplement.body],
  );
  const photos: InspectionPhoto[] = [];
  for (const photo of input.photos) photos.push(await insertPhoto(tx, record, id, input.actorPartyId, photo.stored, null, photo.caption));
  await appendAudit(tx, {
    action: 'inspection.supplement',
    object: { type: 'inspection', id: record.id },
    payload: { caseId: record.caseId, supplementId: id, side: input.side, stance: input.supplement.stance, photoCount: photos.length },
  });
  // 承租人標示不同意時通知主辦組織（站內，MIL-141）。同一個交易。通知只寫進主辦組織，不放補充內容，也不放承租人的聯絡方式。
  // 一般補充（note）與出租方的補充不通知。承租人全部確認完成也不通知。
  if (input.side === 'lessee_side' && input.supplement.stance === 'disagree') {
    await notify(tx, { ...DISAGREED_NOTICE(record.kind), body: `承租人對${KIND_LABEL[record.kind]}標示不同意。請到案件的「點交」查看。`, linkPath: `/cases/${record.caseId}` });
  }
  return {
    ok: true,
    supplement: {
      id,
      recordId: record.id,
      authorSide: input.side,
      authorName: rows[0].display_name,
      stance: input.supplement.stance,
      body: input.supplement.body,
      createdAt: rows[0].created_at.toISOString(),
    },
    photos,
  };
}

/** 出租方補充。送出後（待承租人確認與已確認）才能補充。 */
export function addLessorSupplement(
  tx: OrgTx,
  input: { caseId: string; recordId: string; actorPartyId: string; supplement: SupplementInput; photos: SupplementPhotoInput[] },
): Promise<SupplementResult> {
  return insertSupplement(tx, { ...input, side: 'lessor_side' });
}

// --- 承租人（只有這兩個寫入方法，收 CaseMemberTx）--------------------------------------------------------------

/** 目前這個交易的 party。讀自資料庫的 app.party_id，不收呼叫端傳入的值。 */
async function actorParty(tx: CaseMemberTx): Promise<string> {
  const { rows } = await tx.query<{ party_id: string }>(`SELECT current_setting('app.party_id', true) AS party_id`);
  return rows[0].party_id;
}

/** 承租人端只服務承租人與共同承租人。出租人、屋主等關係的 party 即使通過 authorize()，也不得從這裡寫。 */
function requireLessee(tx: CaseMemberTx): void {
  if (!tx.relations.some(isTenantRelation)) throw new Forbidden('not_a_member', 'inspection.confirm', { type: 'case', id: tx.caseId });
}

/** 承租人讀點交紀錄。看不到草稿。 */
export async function listInspectionsForLessee(tx: CaseMemberTx): Promise<InspectionView[]> {
  requireLessee(tx);
  return listInspections(tx, tx.caseId, 'lessee');
}

/** 承租人下載照片前查檔案紀錄。看不到草稿的照片。 */
export async function findPhotoFileForLessee(tx: CaseMemberTx, recordId: string, photoId: string): Promise<PhotoFile | null> {
  requireLessee(tx);
  return findPhotoFile(tx, tx.caseId, recordId, photoId, 'lessee');
}

export type ConfirmFailure = 'not_found' | 'invalid_transition' | 'not_a_lessee';

export type ConfirmResult =
  | {
      ok: true;
      view: InspectionView;
      alreadyConfirmed: boolean;
      completed: boolean;
      /** 退租點交全部確認後，案件是否因此推進到 settling。入住點交與還沒完成時是 null。租賃代管與轉租案件要等點交證明（MIL-138）。 */
      advance: AdvanceOutcome | null;
    }
  | { ok: false; reason: ConfirmFailure };

/**
 * 承租人確認（固定的 repository 方法，經 withCaseMemberTx）。紀錄必須在待承租人確認。
 * 多位承租人時全部確認才算完成（事實檔 F4）：每位寫一列確認，最後一位確認時把紀錄標為已確認，同一個交易寫稽核。
 * 已經確認過的人再按一次不報錯，只重新判定是否完成。這條路徑只有承租人自己：出租方在現場記錄走 recordOnSiteConfirmation。
 */
export async function confirmInspection(tx: CaseMemberTx, recordId: string, now?: Date): Promise<ConfirmResult> {
  requireLessee(tx);
  const actor = await actorParty(tx);
  return applyConfirmation(tx, { caseId: tx.caseId, recordId, lesseePartyId: actor, recordedByPartyId: null, audience: 'lessee', now });
}

export type OnSiteConfirmFailure = ConfirmFailure | 'party_required';

export type OnSiteConfirmResult = Extract<ConfirmResult, { ok: true }> | { ok: false; reason: OnSiteConfirmFailure };

/**
 * 現場確認（R6，ADR-0100 決議 5）：承租人在現場當面確認，出租方或主辦組織代為記錄，不經點交確認連結。
 * 呼叫端在 inspection.record 授權之後呼叫（主辦組織的交易）。確認的人仍是案件目前有效的承租人，確認列的方式是 on_site，
 * 並記下記錄的人。不限案件種類：租賃自管、代管、包租與轉租都能記錄。
 * 完成之後案件是否推進與承租人自己確認相同（R11）：自管是雙方確認，代管、包租與轉租要等點交證明。
 * lesseePartyId 沒給時，案件只有一位承租人才能省略，多位時回 party_required。
 */
export async function recordOnSiteConfirmation(
  tx: OrgTx,
  input: { caseId: string; recordId: string; recordedByPartyId: string; lesseePartyId?: string; now?: Date },
): Promise<OnSiteConfirmResult> {
  let lesseePartyId = input.lesseePartyId;
  if (lesseePartyId === undefined) {
    const required = await requiredLessees(tx, input.caseId);
    if (required.length > 1) return { ok: false, reason: 'party_required' };
    // 沒有承租人時，後面的判定回 not_a_lessee
    lesseePartyId = required[0]?.partyId ?? '';
  }
  return applyConfirmation(tx, {
    caseId: input.caseId,
    recordId: input.recordId,
    lesseePartyId,
    recordedByPartyId: input.recordedByPartyId,
    audience: 'lessor',
    now: input.now,
  });
}

/** 承租人自己確認與現場確認共用：判定、寫確認列與稽核、全部確認時標為已確認，退租點交再推進案件。 */
async function applyConfirmation(
  tx: OrgTx,
  input: { caseId: string; recordId: string; lesseePartyId: string; recordedByPartyId: string | null; audience: InspectionAudience; now?: Date },
): Promise<ConfirmResult> {
  const { caseId, now } = input;
  const record = await findRecord(tx, caseId, { id: input.recordId }, input.audience, true);
  if (!record) return { ok: false, reason: 'not_found' };
  const required = await requiredLessees(tx, caseId);
  const confirmed = await confirmedPartyIds(tx, record.id);
  const decision = decideLesseeConfirmation({
    state: record.state,
    actorPartyId: input.lesseePartyId,
    requiredPartyIds: required.map((l) => l.partyId),
    confirmedPartyIds: confirmed,
  });
  if (!decision.ok) return { ok: false, reason: decision.reason };

  const onSite = input.recordedByPartyId !== null;
  if (!decision.alreadyConfirmed) {
    const relation = required.find((l) => l.partyId === input.lesseePartyId)!.relation;
    await tx.query(
      `INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, confirmed_at, method, recorded_by_party_id)
       VALUES ($1, ${ORG}, $2, $3, $4, $5, COALESCE($6::timestamptz, now()), $7, $8)`,
      [newUlid(), caseId, record.id, input.lesseePartyId, relation, now ?? null, onSite ? 'on_site' : 'link', input.recordedByPartyId],
    );
    await appendAudit(tx, {
      action: onSite ? 'inspection.confirm_on_site' : 'inspection.confirm',
      object: { type: 'inspection', id: record.id },
      payload: { caseId, confirmed: decision.progress.confirmedCount, required: decision.progress.requiredCount, ...(onSite ? { lesseePartyId: input.lesseePartyId } : {}) },
    });
  }
  const completed = decision.state === 'confirmed';
  if (completed) {
    await tx.query(
      `UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = COALESCE($3::timestamptz, now()) WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`,
      [record.id, caseId, now ?? null],
    );
    await appendAudit(tx, { action: 'inspection.complete', object: { type: 'inspection', id: record.id }, payload: { caseId, kind: record.kind } });
  }
  // 退租點交完成（承租人全部確認）：案件進 settling。同一個交易，推進失敗時確認一起回滾。
  const advance =
    completed && record.kind === 'move_out'
      ? await advanceCaseAfterMoveOutInspection(tx, { caseId, actorPartyId: input.recordedByPartyId ?? input.lesseePartyId, ...(now ? { now } : {}) })
      : null;
  return { ok: true, view: (await getInspection(tx, caseId, record.id, input.audience))!, alreadyConfirmed: decision.alreadyConfirmed, completed, advance };
}

/** 承租人補充前的檢查（route 在寫 FileStore 之前呼叫，失敗就不寫檔）。成功回案件所在的組織，照片的 key 用它組。 */
export async function prepareLesseeSupplement(
  tx: CaseMemberTx,
  recordId: string,
): Promise<{ ok: true; orgId: string } | { ok: false; reason: 'not_found' | 'record_is_draft' }> {
  requireLessee(tx);
  const checked = await checkCanSupplement(tx, tx.caseId, recordId, 'lessee');
  return checked.ok ? { ok: true, orgId: tx.orgId } : checked;
}

/** 承租人補充（含不同意）。送出後都能補充，不必先確認。 */
export function addLesseeSupplement(
  tx: CaseMemberTx,
  input: { recordId: string; supplement: SupplementInput; photos: SupplementPhotoInput[] },
): Promise<SupplementResult> {
  requireLessee(tx);
  return actorParty(tx).then((actorPartyId) =>
    insertSupplement(tx, { caseId: tx.caseId, recordId: input.recordId, actorPartyId, side: 'lessee_side', supplement: input.supplement, photos: input.photos }),
  );
}

/** 補充紀錄寫檔前的檢查（承租人）：紀錄存在而且不在草稿。route 在寫 FileStore 之前呼叫，失敗就不寫檔。 */
export async function checkCanSupplement(tx: OrgTx, caseId: string, recordId: string, audience: InspectionAudience): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'record_is_draft' }> {
  const record = await findRecord(tx, caseId, { id: recordId }, audience);
  if (!record) return { ok: false, reason: 'not_found' };
  return decideHandoverRecordTransition(record.state, { type: 'add_supplement' }).ok ? { ok: true } : { ok: false, reason: 'record_is_draft' };
}
