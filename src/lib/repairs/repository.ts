import { repairHandlerOf } from '../access';
import { isEntrustmentCaseKind, type StatutoryCaseKind } from '../cases/case-kind';
import { appendAudit } from '../audit';
import { Forbidden } from '../authorize';
import { loadOnBehalfFacts } from '../authorize/on-behalf-facts';
import { isTenantRelation } from '../cases';
import type { CaseMemberTx } from '../case-store';
import { contractEquipmentAnnex } from '../equipment';
import type { StoredPhoto } from '../file-store';
import { notify } from '../notifications';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { decideRepairTransition, type RepairPayer, type RepairRejection, type RepairState } from '../tenancy-records';
import type { EquipmentAnnexSnapshot } from '../types';
import {
  checkDetailsConsistency,
  MAX_PHOTOS_PER_REPAIR,
  MAX_PHOTOS_PER_TENANT_REPORT,
  patchedFields,
  type DetailsPatch,
  type ForwardInput,
  type ReportInput,
  type TransitionRequest,
} from './content';
import type {
  RepairAnnexRow,
  RepairAudience,
  RepairChannel,
  RepairInternalNote,
  RepairPhoto,
  RepairRecord,
  RepairRecordKind,
  RepairView,
  ReporterRelation,
  SettlementMethod,
  LiabilityBasis,
} from './types';
import { CASE_MEMBER_NAME_SQL, CASE_PARTY_NAME_SQL } from '../case-store/party-name-sql';

// 修繕紀錄的 repository（MIL-133，ADR-0051 決議 10，migration 0110_inspections_and_repairs）。
//
// 平台只記錄。這裡不判斷期限是否相當，不判斷費用該由誰負擔，不寫鏡像帳，也不通知屋主組織以外的人。
//
// 兩種呼叫者，兩種交易：
// - 主辦組織（自管、包租、轉租案件的出租方，代管案件的代管業者）：第一個參數是 OrgTx，route 在 authorize() 之後呼叫。
//   每個查詢都帶 caseId 與 org_id，別的組織的案件與不存在的案件沒有差別。
//   誰能處理由 authorize() 決定（repair.manage）：自管由出租人，包租與轉租由主辦的包租業，代管由屋主，
//   委託範圍含修繕時由代管業者。委託範圍不含修繕時，代管業者只能記「已轉知屋主」（repair.forward）。
// - 承租人：第一個參數是 CaseMemberTx（withCaseMemberTx 第 3 步之後的交易，看得到整個組織的資料）。
//   每個查詢都用 tx.caseId 過濾，不接受呼叫端傳別的案件。承租人只有一個寫入方法：reportRepairByLessee。
//   承租人的 party ID 讀自資料庫的 app.party_id，不收呼叫端傳入的值。承租人不能改狀態、不能改紀錄、讀不到內部備註。
//
// 完成與取消之後整列不得修改，由資料庫的觸發器擋下。紀錄至少保存 5 年，不得刪除。
// 稽核事件與業務資料在同一個交易。代操作時（onBehalf 為真）payload 多一個 onBehalf: true。

const ORG = `current_setting('app.org_id', true)`;
// 資料庫的現在與今天。control.clock_now() 對網站的身分永遠是 now()，只有種子在交易內撥過時鐘時是撥的值（ADR-0115 第 4 點，#1206）
const NOW = 'control.clock_now()';
const TODAY = `(${NOW} AT TIME ZONE 'Asia/Taipei')::date`;

const OPEN_STATES: readonly RepairState[] = ['reported', 'in_progress'];

const DATE_COLUMNS = [
  'reported_on',
  'lessor_notified_on',
  'demand_on',
  'demand_deadline',
  'lessor_responded_on',
  'entry_notice_on',
  'impact_from',
  'impact_to',
  'lessee_terminated_on',
  'completed_on',
  'settlement_on',
] as const;

const dateSelect = DATE_COLUMNS.map((c) => `to_char(r.${c}, 'YYYY-MM-DD') AS ${c}`).join(', ');

const RECORD_SELECT = `SELECT r.id, r.case_id, r.record_kind, r.related_record_id, r.rental_unit_id, r.state,
    r.reporter_party_id, ${CASE_PARTY_NAME_SQL('r.case_id', 'rp.id', { relation: 'r.reporter_relation', at: 'r.created_at' })} AS reporter_name, r.reporter_relation, r.report_channel,
    r.location, r.description, r.annex_row,
    r.liability_basis, r.lessor_notified_via, r.demand_via, r.lessor_response, r.impact_scope,
    r.handler_party_id, CASE WHEN hp.id IS NOT NULL THEN ${CASE_PARTY_NAME_SQL('r.case_id', 'hp.id')} END AS handler_name, r.started_at,
    r.repaired_by, r.cost, r.payer, r.advanced_by, r.settlement_method, r.completed_at,
    r.cancel_reason, r.cancelled_at, r.created_by_party_id, r.created_at, r.updated_at,
    ${dateSelect}
  FROM org.repair_records r
  JOIN control.parties rp ON rp.id = r.reporter_party_id
  LEFT JOIN control.parties hp ON hp.id = r.handler_party_id`;

interface RecordRow {
  id: string;
  case_id: string;
  record_kind: RepairRecordKind;
  related_record_id: string | null;
  rental_unit_id: string | null;
  state: RepairState;
  reporter_party_id: string;
  reporter_name: string;
  reporter_relation: ReporterRelation;
  report_channel: RepairChannel;
  location: string;
  description: string;
  annex_row: RepairAnnexRow | null;
  liability_basis: LiabilityBasis | null;
  lessor_notified_via: RepairChannel | null;
  demand_via: RepairChannel | null;
  lessor_response: string;
  impact_scope: string;
  handler_party_id: string | null;
  handler_name: string | null;
  started_at: Date | null;
  repaired_by: string;
  cost: number | null;
  payer: RepairPayer | null;
  advanced_by: RepairPayer | null;
  settlement_method: SettlementMethod | null;
  completed_at: Date | null;
  cancel_reason: string;
  cancelled_at: Date | null;
  created_by_party_id: string;
  created_at: Date;
  updated_at: Date | null;
  reported_on: string;
  lessor_notified_on: string | null;
  demand_on: string | null;
  demand_deadline: string | null;
  lessor_responded_on: string | null;
  entry_notice_on: string | null;
  impact_from: string | null;
  impact_to: string | null;
  lessee_terminated_on: string | null;
  completed_on: string | null;
  settlement_on: string | null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toRecord(r: RecordRow): RepairRecord {
  return {
    id: r.id,
    caseId: r.case_id,
    kind: r.record_kind,
    relatedRecordId: r.related_record_id,
    rentalUnitId: r.rental_unit_id,
    state: r.state,
    reporterPartyId: r.reporter_party_id,
    reporterName: r.reporter_name,
    reporterRelation: r.reporter_relation,
    reportChannel: r.report_channel,
    reportedOn: r.reported_on,
    location: r.location,
    description: r.description,
    annexRow: r.annex_row,
    liabilityBasis: r.liability_basis,
    lessorNotifiedOn: r.lessor_notified_on,
    lessorNotifiedVia: r.lessor_notified_via,
    demandOn: r.demand_on,
    demandVia: r.demand_via,
    demandDeadline: r.demand_deadline,
    lessorRespondedOn: r.lessor_responded_on,
    lessorResponse: r.lessor_response,
    entryNoticeOn: r.entry_notice_on,
    impactScope: r.impact_scope,
    impactFrom: r.impact_from,
    impactTo: r.impact_to,
    lesseeTerminatedOn: r.lessee_terminated_on,
    handlerPartyId: r.handler_party_id,
    handlerName: r.handler_name,
    startedAt: iso(r.started_at),
    completedOn: r.completed_on,
    repairedBy: r.repaired_by,
    cost: r.cost,
    payer: r.payer,
    advancedBy: r.advanced_by,
    settlementMethod: r.settlement_method,
    settlementOn: r.settlement_on,
    completedAt: iso(r.completed_at),
    cancelReason: r.cancel_reason,
    cancelledAt: iso(r.cancelled_at),
    createdByPartyId: r.created_by_party_id,
    createdAt: r.created_at.toISOString(),
    updatedAt: iso(r.updated_at),
  };
}

/** 讀一筆紀錄。lock 為真時鎖列，之後在同一個交易改它。 */
async function findRecord(tx: OrgTx, caseId: string, repairId: string, lock = false): Promise<RepairRecord | null> {
  // FOR UPDATE 不能與外部連接的可空一側同用，所以鎖列時先單獨鎖 repair_records，再讀完整的列
  if (lock) {
    const locked = await tx.query(`SELECT 1 FROM org.repair_records WHERE id = $1 AND case_id = $2 AND org_id = ${ORG} FOR UPDATE`, [repairId, caseId]);
    if (locked.rows.length === 0) return null;
  }
  const { rows } = await tx.query<RecordRow>(`${RECORD_SELECT} WHERE r.id = $1 AND r.case_id = $2 AND r.org_id = ${ORG}`, [repairId, caseId]);
  return rows[0] ? toRecord(rows[0]) : null;
}

/** 稽核 payload。代操作多 onBehalf: true；屋主自己處理（#1080）多 byOwner: true，兩者不會同時出現。 */
const payload = (base: Record<string, unknown>, onBehalf: boolean | undefined, byOwner?: boolean) => {
  if (onBehalf) return { ...base, onBehalf: true };
  return byOwner ? { ...base, byOwner: true } : base;
};

// --- 案件與承租人 ----------------------------------------------------------------------------------------

interface CaseRow {
  case_kind: string;
  rental_unit_id: string | null;
  current_contract_id: string | null;
}

async function loadCase(tx: OrgTx, caseId: string): Promise<CaseRow> {
  const { rows } = await tx.query<CaseRow>(
    `SELECT case_kind, rental_unit_id, org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases WHERE id = $1 AND org_id = ${ORG} FOR SHARE`,
    [caseId],
  );
  if (!rows[0]) throw new Error(`案件 ${caseId} 不存在`);
  return rows[0];
}

/** 委託管理案件沒有承租人，不適用修繕紀錄。 */
const isApplicable = (kase: CaseRow) => !isEntrustmentCaseKind(kase.case_kind as StatutoryCaseKind);

export interface RequiredLessee {
  partyId: string;
  relation: 'lessee' | 'co_lessee';
}

export interface LesseeContact extends RequiredLessee {
  displayName: string;
  email: string;
}

/**
 * 案件目前有效的承租人與共同承租人，含姓名與 email（同一個人只出現一次）。
 * 報修人的檢查（activeLessees）與匯出修繕紀錄的收件人（export.ts）共用這一個查詢，「有效」的定義只寫在這裡。
 */
export async function activeLesseeContacts(tx: OrgTx, caseId: string): Promise<LesseeContact[]> {
  const { rows } = await tx.query<{ party_id: string; relation: 'lessee' | 'co_lessee'; display_name: string; email: string }>(
    `SELECT DISTINCT ON (m.party_id) m.party_id, m.relation, ${CASE_MEMBER_NAME_SQL('m.id')} AS display_name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.org_id = ${ORG} AND m.relation IN ('lessee', 'co_lessee') AND m.valid_period @> now()
      ORDER BY m.party_id, m.relation`,
    [caseId],
  );
  return rows.map((r) => ({ partyId: r.party_id, relation: r.relation, displayName: r.display_name, email: r.email }));
}

/** 案件目前有效的承租人與共同承租人。 */
async function activeLessees(tx: OrgTx, caseId: string): Promise<RequiredLessee[]> {
  return (await activeLesseeContacts(tx, caseId)).map(({ partyId, relation }) => ({ partyId, relation }));
}

export type AnnexFailure = 'no_completed_contract' | 'unknown_annex_row';

/** 從案件目前合約凍結的設備附件快照一列。rowNo 是 contractEquipmentAnnex() 回傳陣列的 0 起算索引。 */
async function snapshotAnnexRow(tx: OrgTx, kase: CaseRow, caseId: string, rowNo: number): Promise<{ ok: true; row: RepairAnnexRow } | { ok: false; reason: AnnexFailure }> {
  const contract = kase.current_contract_id
    ? (
        await tx.query<{ status: string; fields: EquipmentAnnexSnapshot }>(`SELECT status, fields FROM org.contracts WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`, [
          kase.current_contract_id,
          caseId,
        ])
      ).rows[0]
    : undefined;
  if (!contract || contract.status !== 'completed') return { ok: false, reason: 'no_completed_contract' };
  const row = contractEquipmentAnnex(contract.fields)[rowNo];
  if (!row) return { ok: false, reason: 'unknown_annex_row' };
  return { ok: true, row: { rowNo, ...row } };
}

// --- 讀取 ---------------------------------------------------------------------------------------------

interface PhotoRow {
  id: string;
  record_id: string;
  caption: string;
  file_name: string;
  content_type: string;
  byte_size: number;
  created_at: Date;
}

const toPhoto = (r: PhotoRow): RepairPhoto => ({
  id: r.id,
  recordId: r.record_id,
  caption: r.caption,
  fileName: r.file_name,
  contentType: r.content_type,
  byteSize: r.byte_size,
  createdAt: r.created_at.toISOString(),
});

async function photosOf(tx: OrgTx, caseId: string, recordId: string): Promise<RepairPhoto[]> {
  const { rows } = await tx.query<PhotoRow>(
    `SELECT id, record_id, caption, file_name, content_type, byte_size, created_at
       FROM org.repair_photos WHERE record_id = $1 AND case_id = $2 AND org_id = ${ORG} ORDER BY id`,
    [recordId, caseId],
  );
  return rows.map(toPhoto);
}

/**
 * 承租人端的費用過濾（MIL-133 F4，民法第 430 條）。
 * 預設不給承租人看費用、付款方、墊付人、償還方式與日期。
 * 例外：付款方是承租人，或墊付人是承租人。承租人自行修繕後得請求出租人償還，或從租金扣除，費用是他的請求依據。
 */
export function withholdCostForLessee(record: RepairRecord): RepairRecord {
  if (record.payer === 'lessee' || record.advancedBy === 'lessee') return record;
  return { ...record, cost: null, payer: null, advancedBy: null, settlementMethod: null, settlementOn: null };
}

async function buildView(tx: OrgTx, source: RepairRecord, audience: RepairAudience): Promise<RepairView> {
  const record = audience === 'lessee' ? withholdCostForLessee(source) : source;
  const photos = await photosOf(tx, record.caseId, record.id);
  // 內部備註只給主辦組織（audience 是 lessor）。屋主與承租人的 audience 不查這張表
  let internalNotes: RepairInternalNote[] | null = null;
  if (audience === 'lessor') {
    const { rows } = await tx.query<{ id: string; record_id: string; display_name: string; body: string; created_at: Date }>(
      `SELECT n.id, n.record_id, ${CASE_PARTY_NAME_SQL('n.case_id', 'p.id', { at: 'n.created_at' })} AS display_name, n.body, n.created_at
         FROM org.repair_internal_notes n JOIN control.parties p ON p.id = n.author_party_id
        WHERE n.record_id = $1 AND n.case_id = $2 AND n.org_id = ${ORG} ORDER BY n.id`,
      [record.id, record.caseId],
    );
    internalNotes = rows.map((n) => ({ id: n.id, recordId: n.record_id, authorName: n.display_name, body: n.body, createdAt: n.created_at.toISOString() }));
  }
  return { record, photos, internalNotes };
}

/** 案件目前合約凍結的設備附件列（合約已完成才有，否則空陣列）。登錄修繕時選「對應設備」用。 */
export async function listAnnexRows(tx: OrgTx, caseId: string): Promise<RepairAnnexRow[]> {
  const { rows } = await tx.query<{ status: string; fields: EquipmentAnnexSnapshot }>(
    `SELECT c.status, c.fields FROM org.contracts c JOIN org.cases k ON k.org_id = c.org_id AND org.case_contract_id(k.org_id, k.id) = c.id
      WHERE k.id = $1 AND c.org_id = ${ORG}`,
    [caseId],
  );
  const contract = rows[0];
  if (!contract || contract.status !== 'completed') return [];
  return contractEquipmentAnnex(contract.fields).map((row, rowNo) => ({ rowNo, ...row }));
}

/** 案件的修繕紀錄（含轉知紀錄、照片），新的在前。內部備註只給 audience 為 lessor 的呼叫者。 */
export async function listRepairs(tx: OrgTx, caseId: string, audience: RepairAudience): Promise<RepairView[]> {
  const { rows } = await tx.query<RecordRow>(`${RECORD_SELECT} WHERE r.case_id = $1 AND r.org_id = ${ORG} ORDER BY r.id DESC`, [caseId]);
  return Promise.all(rows.map((r) => buildView(tx, toRecord(r), audience)));
}

/** 單筆。找不到回 null。 */
export async function getRepair(tx: OrgTx, caseId: string, repairId: string, audience: RepairAudience): Promise<RepairView | null> {
  const record = await findRecord(tx, caseId, repairId);
  return record ? buildView(tx, record, audience) : null;
}

export interface RepairPhotoFile {
  objectKey: string;
  sha256: string;
  contentType: string;
  fileName: string;
}

/** 下載照片前查檔案紀錄。查到後由 route 在交易外讀 FileStore 並核對 SHA-256。 */
export async function findRepairPhotoFile(tx: OrgTx, caseId: string, repairId: string, photoId: string): Promise<RepairPhotoFile | null> {
  const { rows } = await tx.query<{ object_key: string; sha256: string; content_type: string; file_name: string }>(
    `SELECT object_key, sha256, content_type, file_name FROM org.repair_photos
      WHERE id = $1 AND record_id = $2 AND case_id = $3 AND org_id = ${ORG}`,
    [photoId, repairId, caseId],
  );
  const r = rows[0];
  return r ? { objectKey: r.object_key, sha256: r.sha256, contentType: r.content_type, fileName: r.file_name } : null;
}

/**
 * 未完成修繕數，依租賃單位分組（給屋主總覽，MIL-99 的接點）。
 * 未完成是 state IN ('reported', 'in_progress')。「已轉知屋主」的紀錄不算：它是業者的轉知紀錄，不是一件待處理的修繕。
 * 範圍完全由資料庫的政策決定：主辦組織脈絡看自己組織的紀錄，屋主組織脈絡加 party 時再看到自己是出租人（lessor）的案件。
 * 這個函式沒有 org_id 或案件參數可以擴大範圍。unitIds 只縮小結果。沒有租賃單位的紀錄不列。
 */
export async function countOpenRepairsByUnit(tx: OrgTx, unitIds?: readonly string[]): Promise<Record<string, number>> {
  const { rows } = await tx.query<{ rental_unit_id: string; n: number }>(
    `SELECT rental_unit_id, count(*)::int AS n FROM org.repair_records
      WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress') AND rental_unit_id IS NOT NULL
        AND ($1::text[] IS NULL OR rental_unit_id = ANY($1::text[]))
      GROUP BY rental_unit_id`,
    [unitIds ? [...unitIds] : null],
  );
  return Object.fromEntries(rows.map((r) => [r.rental_unit_id, r.n]));
}

/** 一件動產的修繕紀錄，給動產詳情用（#518）。只有報修日期、位置、內容、狀態與完成日期。 */
export interface MovableRepair {
  reportedOn: string;
  location: string;
  description: string;
  state: RepairState;
  completedOn: string | null;
}

/**
 * 由動產查修繕紀錄，新的在前。只回目前組織自己的動產、自己主辦的案件的紀錄。
 * 案件由管理方主辦時，紀錄在管理方的資料區，由 hostedMovableRepairs 讀（#521）。
 */
export async function listRepairsOfMovable(tx: OrgTx, movableId: string): Promise<MovableRepair[]> {
  const { rows } = await tx.query<{ reported_on: string; location: string; description: string; state: RepairState; completed_on: string | null }>(
    `SELECT to_char(r.reported_on, 'YYYY-MM-DD') AS reported_on, r.location, r.description, r.state, to_char(r.completed_on, 'YYYY-MM-DD') AS completed_on
       FROM org.repair_records r JOIN org.movables m ON m.org_id = r.org_id AND m.id = r.movable_id
      WHERE r.movable_id = $1 AND r.org_id = ${ORG} AND r.record_kind = 'repair' ORDER BY r.id DESC`,
    [movableId],
  );
  return rows.map((r) => ({ reportedOn: r.reported_on, location: r.location, description: r.description, state: r.state, completedOn: r.completed_on }));
}

// --- 建立 -----------------------------------------------------------------------------------------------

export interface RepairPhotoInput {
  stored: StoredPhoto;
  caption: string;
}

export type CreateFailure = 'not_applicable' | 'no_completed_contract' | 'unknown_annex_row' | 'unknown_reporter' | 'unknown_related' | 'too_many_photos';

export type CreateResult = { ok: true; view: RepairView } | { ok: false; reason: CreateFailure };

interface InsertParams {
  id: string;
  caseId: string;
  kind: RepairRecordKind;
  relatedRecordId: string | null;
  rentalUnitId: string | null;
  reporter: { partyId: string; relation: ReporterRelation };
  channel: RepairChannel;
  reportedOn: string | null;
  location: string;
  description: string;
  annex: RepairAnnexRow | null;
  actorPartyId: string;
  lessorNotifiedOn?: string | null;
  lessorNotifiedVia?: RepairChannel | null;
  lessorRespondedOn?: string | null;
  lessorResponse?: string;
}

async function insertRecord(tx: OrgTx, p: InsertParams): Promise<void> {
  await tx.query(
    `INSERT INTO org.repair_records
       (id, org_id, case_id, record_kind, related_record_id, rental_unit_id, reporter_party_id, reporter_relation, report_channel,
        reported_on, location, description, annex_row_no, annex_row, lessor_notified_on, lessor_notified_via,
        lessor_responded_on, lessor_response, created_by_party_id, movable_id)
     VALUES ($1, ${ORG}, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::date, ${TODAY}), $10, $11, $12, $13::jsonb,
             $14::date, $15, $16::date, $17, $18, $19)`,
    [
      p.id,
      p.caseId,
      p.kind,
      p.relatedRecordId,
      p.rentalUnitId,
      p.reporter.partyId,
      p.reporter.relation,
      p.channel,
      p.reportedOn,
      p.location,
      p.description,
      p.annex ? p.annex.rowNo : null,
      p.annex ? JSON.stringify(p.annex) : null,
      p.lessorNotifiedOn ?? null,
      p.lessorNotifiedVia ?? null,
      p.lessorRespondedOn ?? null,
      p.lessorResponse ?? '',
      p.actorPartyId,
      // 動產編號只取自附件的那一列，不接受另填（#518）
      p.annex?.movableId ?? null,
    ],
  );
}

async function insertPhotoRow(tx: OrgTx, record: { id: string; caseId: string }, actorPartyId: string, stored: StoredPhoto, caption: string): Promise<RepairPhoto> {
  const id = newUlid();
  const { rows } = await tx.query<PhotoRow>(
    `INSERT INTO org.repair_photos
       (id, org_id, case_id, record_id, caption, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
     VALUES ($1, ${ORG}, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, record_id, caption, file_name, content_type, byte_size, created_at`,
    [id, record.caseId, record.id, caption.slice(0, 200), stored.objectKey, stored.sha256, stored.contentType, stored.byteSize, stored.fileName, actorPartyId],
  );
  return toPhoto(rows[0]);
}

/** 建立修繕紀錄的共用部分：檢查案件、設備附件列與張數，寫紀錄與照片，寫稽核。報修人由呼叫端決定。 */
async function createRecord(
  tx: OrgTx,
  input: {
    id?: string;
    caseId: string;
    actorPartyId: string;
    reporter: { partyId: string; relation: ReporterRelation };
    report: ReportInput;
    photos: RepairPhotoInput[];
    onBehalf?: boolean;
    /** 紀錄寫入後、稽核前呼叫。回報修通知送給誰（owner 或 host），記進 repair.create 的 payload（不放個資）。 */
    notifyAfterInsert?: (recordId: string) => Promise<'owner' | 'host'>;
  },
): Promise<CreateResult> {
  const kase = await loadCase(tx, input.caseId);
  if (!isApplicable(kase)) return { ok: false, reason: 'not_applicable' };
  if (input.photos.length > MAX_PHOTOS_PER_REPAIR) return { ok: false, reason: 'too_many_photos' };
  let annex: RepairAnnexRow | null = null;
  if (input.report.annexRowNo !== null) {
    const snapshot = await snapshotAnnexRow(tx, kase, input.caseId, input.report.annexRowNo);
    if (!snapshot.ok) return snapshot;
    annex = snapshot.row;
  }
  const id = input.id ?? newUlid();
  await insertRecord(tx, {
    id,
    caseId: input.caseId,
    kind: 'repair',
    relatedRecordId: null,
    rentalUnitId: kase.rental_unit_id,
    reporter: input.reporter,
    channel: input.report.channel,
    reportedOn: input.report.reportedOn,
    location: input.report.location,
    description: input.report.description,
    annex,
    actorPartyId: input.actorPartyId,
  });
  for (const photo of input.photos) await insertPhotoRow(tx, { id, caseId: input.caseId }, input.actorPartyId, photo.stored, photo.caption);
  const notifiedTo = input.notifyAfterInsert ? await input.notifyAfterInsert(id) : undefined;
  await appendAudit(tx, {
    action: 'repair.create',
    object: { type: 'repair', id },
    payload: payload(
      {
        caseId: input.caseId,
        reporterRelation: input.reporter.relation,
        annexRowNo: annex ? annex.rowNo : null,
        photoCount: input.photos.length,
        channel: input.report.channel,
        ...(notifiedTo ? { notifiedTo } : {}),
      },
      input.onBehalf,
    ),
  });
  return { ok: true, view: (await getRepair(tx, input.caseId, id, 'lessor'))! };
}

/**
 * 主辦組織登錄一筆修繕紀錄（例如承租人用電話或訊息報修）。route 在 authorize('repair.manage') 之後呼叫。
 * 報修人預設是登錄的人（關係 host）。指定 report.reporterPartyId 時，必須是案件目前有效的承租人或共同承租人。
 * 案件必須是租賃、包租或轉租案件。委託管理案件回 not_applicable。
 * 連結設備附件列時（annexRowNo），從目前已完成的合約快照那一列，之後不再讀合約。
 */
export async function createRepair(
  tx: OrgTx,
  input: { id?: string; caseId: string; actorPartyId: string; report: ReportInput; photos?: RepairPhotoInput[]; onBehalf?: boolean },
): Promise<CreateResult> {
  let reporter: { partyId: string; relation: ReporterRelation } = { partyId: input.actorPartyId, relation: 'host' };
  if (input.report.reporterPartyId !== null) {
    const match = (await activeLessees(tx, input.caseId)).find((l) => l.partyId === input.report.reporterPartyId);
    if (!match) return { ok: false, reason: 'unknown_reporter' };
    reporter = { partyId: match.partyId, relation: match.relation };
  }
  return createRecord(tx, { ...input, reporter, photos: input.photos ?? [] });
}

export type ForwardFailure = 'not_applicable' | 'unknown_reporter' | 'unknown_related';

export type ForwardResult = { ok: true; view: RepairView } | { ok: false; reason: ForwardFailure };

/**
 * 代管業者記一筆「已轉知屋主」（決定 7）。route 在 authorize('repair.forward') 之後呼叫。
 * 這筆紀錄不能改狀態，寫入後不得修改，承租人讀得到。它不是修繕紀錄：不進未完成修繕數。
 * 可以指向同一個案件的修繕紀錄（relatedRecordId，例如承租人已報修的那一筆）。
 */
export async function createForwardRecord(
  tx: OrgTx,
  input: { id?: string; caseId: string; actorPartyId: string; forward: ForwardInput; onBehalf?: boolean },
): Promise<ForwardResult> {
  const kase = await loadCase(tx, input.caseId);
  if (!isApplicable(kase)) return { ok: false, reason: 'not_applicable' };
  let reporter: { partyId: string; relation: ReporterRelation } = { partyId: input.actorPartyId, relation: 'host' };
  if (input.forward.reporterPartyId !== null) {
    const match = (await activeLessees(tx, input.caseId)).find((l) => l.partyId === input.forward.reporterPartyId);
    if (!match) return { ok: false, reason: 'unknown_reporter' };
    reporter = { partyId: match.partyId, relation: match.relation };
  }
  if (input.forward.relatedRecordId !== null) {
    const related = await findRecord(tx, input.caseId, input.forward.relatedRecordId);
    if (!related || related.kind !== 'repair') return { ok: false, reason: 'unknown_related' };
  }
  const id = input.id ?? newUlid();
  await insertRecord(tx, {
    id,
    caseId: input.caseId,
    kind: 'forwarded_to_owner',
    relatedRecordId: input.forward.relatedRecordId,
    rentalUnitId: kase.rental_unit_id,
    reporter,
    channel: input.forward.channel,
    reportedOn: input.forward.reportedOn,
    location: '',
    description: input.forward.description,
    annex: null,
    actorPartyId: input.actorPartyId,
    lessorNotifiedOn: input.forward.lessorNotifiedOn ?? (await todayTaipei(tx)),
    lessorNotifiedVia: input.forward.lessorNotifiedVia,
    lessorRespondedOn: input.forward.lessorRespondedOn,
    lessorResponse: input.forward.lessorResponse,
  });
  await appendAudit(tx, {
    action: 'repair.forward',
    object: { type: 'repair', id },
    payload: payload({ caseId: input.caseId, relatedRecordId: input.forward.relatedRecordId }, input.onBehalf),
  });
  return { ok: true, view: (await getRepair(tx, input.caseId, id, 'lessor'))! };
}

async function todayTaipei(tx: OrgTx): Promise<string> {
  const { rows } = await tx.query<{ d: string }>(`SELECT (${TODAY})::text AS d`);
  return rows[0].d;
}

// --- 處理 -----------------------------------------------------------------------------------------------

export type UpdateFailure = 'not_found' | 'not_a_repair' | 'immutable' | 'inconsistent_dates';

export type UpdateResult = { ok: true; view: RepairView } | { ok: false; reason: UpdateFailure; message?: string };

const DETAIL_COLUMNS: Record<keyof DetailsPatch, { column: string; cast: string }> = {
  liabilityBasis: { column: 'liability_basis', cast: '' },
  lessorNotifiedOn: { column: 'lessor_notified_on', cast: '::date' },
  lessorNotifiedVia: { column: 'lessor_notified_via', cast: '' },
  demandOn: { column: 'demand_on', cast: '::date' },
  demandVia: { column: 'demand_via', cast: '' },
  demandDeadline: { column: 'demand_deadline', cast: '::date' },
  lessorRespondedOn: { column: 'lessor_responded_on', cast: '::date' },
  lessorResponse: { column: 'lessor_response', cast: '' },
  entryNoticeOn: { column: 'entry_notice_on', cast: '::date' },
  impactScope: { column: 'impact_scope', cast: '' },
  impactFrom: { column: 'impact_from', cast: '::date' },
  impactTo: { column: 'impact_to', cast: '::date' },
  lesseeTerminatedOn: { column: 'lessee_terminated_on', cast: '::date' },
};

/** 改處理過程的欄位（通知、催告、期限、回應、影響範圍等自述）。已完成與已取消的紀錄回 immutable，轉知紀錄回 not_a_repair。 */
export async function updateRepairDetails(
  tx: OrgTx,
  input: { caseId: string; repairId: string; patch: DetailsPatch; onBehalf?: boolean },
): Promise<UpdateResult> {
  const record = await findRecord(tx, input.caseId, input.repairId, true);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.kind !== 'repair') return { ok: false, reason: 'not_a_repair' };
  if (!OPEN_STATES.includes(record.state)) return { ok: false, reason: 'immutable' };
  const inconsistent = checkDetailsConsistency({ ...record, ...input.patch });
  if (inconsistent) return { ok: false, reason: 'inconsistent_dates', message: inconsistent };

  const sets: string[] = [];
  const params: unknown[] = [input.repairId, input.caseId];
  for (const key of Object.keys(input.patch) as (keyof DetailsPatch)[]) {
    const spec = DETAIL_COLUMNS[key];
    params.push(input.patch[key]);
    sets.push(`${spec.column} = $${params.length}${spec.cast}`);
  }
  await tx.query(`UPDATE org.repair_records SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`, params);
  await appendAudit(tx, {
    action: 'repair.update',
    object: { type: 'repair', id: record.id },
    payload: payload({ caseId: record.caseId, fields: patchedFields(input.patch) }, input.onBehalf),
  });
  return { ok: true, view: (await getRepair(tx, input.caseId, record.id, 'lessor'))! };
}

export type TransitionFailure = 'not_found' | 'not_a_repair' | RepairRejection | 'completed_before_reported';

export type TransitionResult = { ok: true; view: RepairView } | { ok: false; reason: TransitionFailure };

/**
 * 狀態轉移（開始處理、完成、取消）。轉移規則在純函式 decideRepairTransition：只能往前，完成時必須有費用與付款方，費用得為 0。
 * 完成與取消之後整列不得修改（資料庫的觸發器）。開始處理與完成時，處理者記為呼叫的人（已有處理者時不改）。
 * 完成日省略時用今天（台北時區），不得早於報修日。
 */
export async function transitionRepair(
  tx: OrgTx,
  input: { caseId: string; repairId: string; actorPartyId: string; transition: TransitionRequest; onBehalf?: boolean; byOwner?: boolean; audience?: RepairAudience },
): Promise<TransitionResult> {
  const record = await findRecord(tx, input.caseId, input.repairId, true);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.kind !== 'repair') return { ok: false, reason: 'not_a_repair' };
  const decision = decideRepairTransition(record.state, input.transition.input);
  if (!decision.ok) return { ok: false, reason: decision.reason };
  const where = `WHERE id = $1 AND case_id = $2 AND org_id = ${ORG}`;
  const base: [string, string] = [record.id, record.caseId];

  if (input.transition.input.type === 'start') {
    await tx.query(`UPDATE org.repair_records SET state = $3, started_at = ${NOW}, handler_party_id = COALESCE(handler_party_id, $4), updated_at = now() ${where}`, [
      ...base,
      decision.state,
      input.actorPartyId,
    ]);
    await appendAudit(tx, { action: 'repair.start', object: { type: 'repair', id: record.id }, payload: payload({ caseId: record.caseId }, input.onBehalf, input.byOwner) });
  } else if (input.transition.input.type === 'complete') {
    const { cost, payer } = input.transition.input;
    const extras = input.transition.extras;
    const completedOn = extras.completedOn ?? (await todayTaipei(tx));
    if (completedOn < record.reportedOn) return { ok: false, reason: 'completed_before_reported' };
    await tx.query(
      `UPDATE org.repair_records
          SET state = $3, completed_at = ${NOW}, completed_on = $4::date, repaired_by = $5, cost = $6, payer = $7, advanced_by = $8,
              settlement_method = $9, settlement_on = $10::date, handler_party_id = COALESCE(handler_party_id, $11), updated_at = now()
        ${where}`,
      [...base, decision.state, completedOn, extras.repairedBy, cost, payer, extras.advancedBy, extras.settlementMethod, extras.settlementOn, input.actorPartyId],
    );
    await appendAudit(tx, {
      action: 'repair.complete',
      object: { type: 'repair', id: record.id },
      payload: payload({ caseId: record.caseId, cost, payer }, input.onBehalf, input.byOwner),
    });
  } else {
    await tx.query(`UPDATE org.repair_records SET state = $3, cancelled_at = now(), cancel_reason = $4, updated_at = now() ${where}`, [
      ...base,
      decision.state,
      input.transition.extras.reason,
    ]);
    await appendAudit(tx, { action: 'repair.cancel', object: { type: 'repair', id: record.id }, payload: payload({ caseId: record.caseId }, input.onBehalf, input.byOwner) });
  }
  return { ok: true, view: (await getRepair(tx, input.caseId, record.id, input.audience ?? 'lessor'))! };
}

// --- 照片與內部備註 -----------------------------------------------------------------------------------------

export type PhotoFailure = 'not_found' | 'not_a_repair' | 'immutable' | 'too_many';

/** 新增照片前的檢查：紀錄是修繕紀錄、未完成、張數沒超過上限。route 在寫 FileStore 之前呼叫，失敗就不寫檔。 */
export async function checkCanAddRepairPhoto(tx: OrgTx, caseId: string, repairId: string): Promise<{ ok: true } | { ok: false; reason: PhotoFailure }> {
  const record = await findRecord(tx, caseId, repairId);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.kind !== 'repair') return { ok: false, reason: 'not_a_repair' };
  if (!OPEN_STATES.includes(record.state)) return { ok: false, reason: 'immutable' };
  const { rows } = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.repair_photos WHERE record_id = $1 AND case_id = $2 AND org_id = ${ORG}`, [repairId, caseId]);
  return rows[0].n >= MAX_PHOTOS_PER_REPAIR ? { ok: false, reason: 'too_many' } : { ok: true };
}

export type AddPhotoResult = { ok: true; photo: RepairPhoto } | { ok: false; reason: PhotoFailure };

/** 新增照片。檔案已經在交易外寫進 FileStore，這裡只存 key 與 SHA-256。照片只增不改，完成後不得再加。 */
export async function addRepairPhoto(
  tx: OrgTx,
  input: { caseId: string; repairId: string; actorPartyId: string; stored: StoredPhoto; caption: string; onBehalf?: boolean },
): Promise<AddPhotoResult> {
  // 先鎖父列再檢查，與完成同時發生時，後到的交易看到最新的狀態
  const locked = await findRecord(tx, input.caseId, input.repairId, true);
  if (!locked) return { ok: false, reason: 'not_found' };
  const checked = await checkCanAddRepairPhoto(tx, input.caseId, input.repairId);
  if (!checked.ok) return checked;
  const photo = await insertPhotoRow(tx, { id: input.repairId, caseId: input.caseId }, input.actorPartyId, input.stored, input.caption);
  await appendAudit(tx, {
    action: 'repair.photo_add',
    object: { type: 'repair', id: input.repairId },
    payload: payload({ caseId: input.caseId, photoId: photo.id, byteSize: input.stored.byteSize }, input.onBehalf),
  });
  return { ok: true, photo };
}

export type AddNoteResult = { ok: true; note: RepairInternalNote } | { ok: false; reason: 'not_found' };

/** 新增內部備註。只給出租方看，承租人讀不到。只增不改。紀錄完成或取消之後仍能新增。 */
export async function addInternalNote(
  tx: OrgTx,
  input: { caseId: string; repairId: string; actorPartyId: string; body: string; onBehalf?: boolean },
): Promise<AddNoteResult> {
  const record = await findRecord(tx, input.caseId, input.repairId);
  if (!record) return { ok: false, reason: 'not_found' };
  const id = newUlid();
  const { rows } = await tx.query<{ created_at: Date; display_name: string }>(
    `WITH ins AS (
       INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body)
       VALUES ($1, ${ORG}, $2, $3, $4, $5) RETURNING created_at, author_party_id, case_id)
     SELECT ins.created_at, ${CASE_PARTY_NAME_SQL('ins.case_id', 'p.id')} AS display_name FROM ins JOIN control.parties p ON p.id = ins.author_party_id`,
    [id, input.caseId, input.repairId, input.actorPartyId, input.body],
  );
  await appendAudit(tx, {
    action: 'repair.note_add',
    object: { type: 'repair', id: input.repairId },
    payload: payload({ caseId: input.caseId, noteId: id }, input.onBehalf),
  });
  return { ok: true, note: { id, recordId: input.repairId, authorName: rows[0].display_name, body: input.body, createdAt: rows[0].created_at.toISOString() } };
}

// --- 承租人（只有 reportRepairByLessee 一個寫入方法，收 CaseMemberTx）----------------------------------------------

/** 目前這個交易的 party。讀自資料庫的 app.party_id，不收呼叫端傳入的值。 */
async function actorParty(tx: CaseMemberTx): Promise<string> {
  const { rows } = await tx.query<{ party_id: string }>(`SELECT current_setting('app.party_id', true) AS party_id`);
  return rows[0].party_id;
}

/** 承租人端只服務承租人與共同承租人。出租人、屋主等關係的 party 即使通過 authorize()，也不得從這裡寫。 */
function requireLessee(tx: CaseMemberTx): void {
  if (!tx.relations.some(isTenantRelation)) throw new Forbidden('not_a_member', 'repair.report', { type: 'case', id: tx.caseId });
}

/** 承租人讀修繕紀錄。讀不到內部備註。 */
export async function listRepairsForLessee(tx: CaseMemberTx): Promise<RepairView[]> {
  requireLessee(tx);
  return listRepairs(tx, tx.caseId, 'lessee');
}

/** 承租人讀單筆。找不到回 null。讀不到內部備註。 */
export async function getRepairForLessee(tx: CaseMemberTx, repairId: string): Promise<RepairView | null> {
  requireLessee(tx);
  return getRepair(tx, tx.caseId, repairId, 'lessee');
}

/** 承租人下載照片前查檔案紀錄。 */
export async function findRepairPhotoFileForLessee(tx: CaseMemberTx, repairId: string, photoId: string): Promise<RepairPhotoFile | null> {
  requireLessee(tx);
  return findRepairPhotoFile(tx, tx.caseId, repairId, photoId);
}

/** 承租人報修前的檢查（route 在寫 FileStore 之前呼叫，失敗就不寫檔）。成功回案件所在的組織，照片的 key 用它組。 */
export async function prepareLesseeRepairReport(tx: CaseMemberTx): Promise<{ ok: true; orgId: string } | { ok: false; reason: 'not_applicable' }> {
  requireLessee(tx);
  const kase = await loadCase(tx, tx.caseId);
  return isApplicable(kase) ? { ok: true, orgId: tx.orgId } : { ok: false, reason: 'not_applicable' };
}

export const REPORTED_NOTICE = { kind: 'repair.reported', title: '有一筆新的報修' } as const;

/**
 * 承租人報修（固定的 repository 方法，經 withCaseMemberTx）。承租人與共同承租人在任何案件變體、任何委託範圍下都能報修。
 * 報修人固定是本人，管道固定是平台，報修日是今天。輸入裡的管道、報修日與報修人一律忽略。
 * 狀態是已報修。通知不放報修內容。代管案件由屋主處理時（repairHandlerOf：範圍不含修繕、委託無效，或範圍含修繕但業者不符代操作條件），
 * 通知寫進出租人（屋主）所屬的組織，主辦組織不收；其餘寫進主辦組織。找不到屋主可通知時退回主辦組織，報修不會沒人收到。
 * 通知送給誰記進 repair.create 的稽核 payload（notifiedTo）。屋主另靠總覽的未完成修繕數看到（決定 10）。
 * 稽核事件與紀錄在同一個交易。承租人不能改狀態、不能改紀錄、讀不到內部備註。
 * id 選填：route 要先用紀錄 ID 組照片的 key 時，先產生 ULID 再傳進來。
 */
export async function reportRepairByLessee(tx: CaseMemberTx, input: { id?: string; report: ReportInput; photos: RepairPhotoInput[] }): Promise<CreateResult> {
  requireLessee(tx);
  // 承租人一次最多 3 張，報修後不能補照片。route 先擋一次，這裡是第二道
  if (input.photos.length > MAX_PHOTOS_PER_TENANT_REPORT) return { ok: false, reason: 'too_many_photos' };
  const actor = await actorParty(tx);
  const me = (await activeLessees(tx, tx.caseId)).find((l) => l.partyId === actor);
  if (!me) throw new Forbidden('not_a_member', 'repair.report', { type: 'case', id: tx.caseId });
  const created = await createRecord(tx, {
    id: input.id,
    caseId: tx.caseId,
    actorPartyId: actor,
    reporter: { partyId: me.partyId, relation: me.relation },
    report: { ...input.report, channel: 'platform', reportedOn: null, reporterPartyId: null },
    photos: input.photos,
    // 由屋主處理的案件，通知送屋主，其餘通知主辦組織（#1080）。送給誰記進稽核
    notifyAfterInsert: async (recordId) => {
      if ((await notifyOwnerOfReport(tx, recordId)) === 'owner') return 'owner';
      await notify(tx, {
        ...REPORTED_NOTICE,
        body: '承租人提出了報修。請到案件的「修繕」查看。',
        linkPath: `/cases/${tx.caseId}`,
      });
      return 'host';
    },
  });
  return created;
}

/**
 * 通知屋主有新的報修。只有由屋主處理的案件才通知（repairHandler 是 owner），而且資料庫函式 registry.notify_repair_to_owner 找得到收件人：
 * 跨組織寫入只能經它，它只核對伺服器端事實，不判斷誰處理。同一筆紀錄只通知一次。
 * 回 owner 代表屋主已有通知（本次寫入，或先前已寫），呼叫端不必再通知主辦組織。
 * 其餘回 host：不是屋主處理、或找不到收件人（出租人沒有任何組織），退回通知主辦組織，報修不會沒人收到。
 */
async function notifyOwnerOfReport(tx: CaseMemberTx, recordId: string): Promise<'owner' | 'host'> {
  if ((await repairHandler(tx)) !== 'owner') return 'host';
  const { rows } = await tx.query<{ outcome: string }>('SELECT outcome FROM registry.notify_repair_to_owner($1, $2)', [tx.caseId, recordId]);
  const outcome = rows[0]?.outcome;
  return outcome === 'notified' || outcome === 'already_notified' ? 'owner' : 'host';
}

// --- 屋主（代管案件，由屋主處理的修繕，#1080）-----------------------------------------------------------------

/**
 * 這個案件的修繕由誰處理。代管租賃案件看代操作事實（repairHandlerOf，與業者的 repair.manage 同一個判斷），其餘案件是主辦組織。
 * 事實來自 loadOnBehalfFacts：委託範圍是完成時的快照（業者與屋主都寫不到），業者資格由案件主辦組織的脈絡查詢。
 * 第 3 步之後的 CaseMemberTx 就在案件主辦組織的脈絡內，所以查得到。
 */
async function repairHandler(tx: CaseMemberTx): Promise<'host' | 'owner'> {
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.cases WHERE id = $1 AND org_id = ${ORG} AND case_kind = 'lease' AND business_type = 'managed'`,
    [tx.caseId],
  );
  if (rows[0].n === 0) return 'host';
  return repairHandlerOf(await loadOnBehalfFacts(tx, tx.caseId, new Date(), 'case_member'));
}

/**
 * 屋主能不能處理這個案件的修繕（ADR-0100 的 2026-12-12 修訂，ADR-0051 決議 10，民法第 429 條第 1 項）。
 * 兩個條件都成立：目前身分是案件的出租人（lessor，authorize() 已載入），而且修繕由屋主處理（repairHandler 是 owner）。
 * 租賃物的修繕除契約另有訂定外由出租人負擔，所以業者不能合法代操作時一律由屋主處理：
 * 委託範圍不含修繕、委託無效（到期、終止、未生效）、範圍含修繕但業者的代管業別未驗證或沒有可簽章的專任管理人員。
 * 只有委託有效、範圍含修繕、業者符合 ADR-0023 決議 7 的條件時由業者處理，屋主不能寫。
 */
export async function canOwnerHandleRepairs(tx: CaseMemberTx): Promise<boolean> {
  if (!tx.relations.includes('lessor')) return false;
  return (await repairHandler(tx)) === 'owner';
}

/**
 * 屋主推進同一筆修繕紀錄（開始處理、完成、取消），經 withCaseMemberTx（action 是 repair.manage）。
 * 規則與主辦組織相同（decideRepairTransition）：只能往前，完成時必須有費用與付款方，費用得為 0。稽核標示 byOwner，執行者是屋主本人。
 * 不能處理時（不是出租人、業者處理、不是代管案件）丟 Forbidden，route 轉成與案件不存在相同的回應。
 * 回傳的 view 是屋主能讀的範圍（沒有內部備註）。屋主不能改處理過程的欄位、加照片與內部備註。
 */
export async function transitionRepairByOwner(tx: CaseMemberTx, input: { repairId: string; transition: TransitionRequest }): Promise<TransitionResult> {
  if (!(await canOwnerHandleRepairs(tx))) throw new Forbidden('not_granted', 'repair.manage', { type: 'case', id: tx.caseId });
  return transitionRepair(tx, {
    caseId: tx.caseId,
    repairId: input.repairId,
    actorPartyId: await actorParty(tx),
    transition: input.transition,
    byOwner: true,
    audience: 'lessor_external',
  });
}
