import { appendAudit } from '../audit';
import type { CaseMemberTx } from '../case-store';
import type { InspectionKind } from '../inspection-records';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { SentVerification } from '../signing-module/subscriber';
import { isContentIntact } from './content';
import type {
  CertificateContent,
  CertificateLapseReason,
  CertificateState,
  InspectionCertificate,
  InspectionCertificateView,
} from './types';

// 點交證明的 repository（MIL-138 段二，migration 0110_inspections_and_repairs）。
//
// 形狀照 src/lib/inspection-records/repository.ts：第一個參數是 OrgTx，查詢一律帶 org_id 與 case_id，
// 別的組織的案件與不存在的案件沒有差別。承租人與屋主（別的組織的案件成員）經 withCaseMemberTx 讀取，
// 交易已在案件所在的組織脈絡內，讀取用的函式收 OrgTx 即可，狀態過濾由 audience 參數明確指定。
//
// 寫入有兩條路：
// - 出租方（主辦組織）：產出、作廢、送簽。route 在 authorize() 之後呼叫。
// - 簽署模組的訂閱者：送簽、簽署完成與失效事件，在簽署模組開的交易內呼叫（subscriber.ts）。

const ORG = `current_setting('app.org_id', true)`;

interface Row {
  id: string;
  case_id: string;
  inspection_id: string;
  kind: InspectionKind;
  state: CertificateState;
  lapse_reason: CertificateLapseReason | null;
  content: CertificateContent;
  content_sha256: string;
  rule_id: string | null;
  rule_version: number | null;
  generated_by_party_id: string;
  created_at: Date;
  sent_at: Date | null;
  completed_at: Date | null;
  lapsed_at: Date | null;
}

const COLUMNS = `id, case_id, inspection_id, kind, state, lapse_reason, content, content_sha256, rule_id, rule_version,
  generated_by_party_id, created_at, sent_at, completed_at, lapsed_at`;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toCertificate(r: Row): InspectionCertificate {
  return {
    id: r.id,
    caseId: r.case_id,
    inspectionId: r.inspection_id,
    kind: r.kind,
    state: r.state,
    lapseReason: r.lapse_reason,
    content: r.content,
    contentSha256: r.content_sha256,
    ruleId: r.rule_id,
    ruleVersion: r.rule_version,
    generatedByPartyId: r.generated_by_party_id,
    createdAt: r.created_at.toISOString(),
    sentAt: iso(r.sent_at),
    completedAt: iso(r.completed_at),
    lapsedAt: iso(r.lapsed_at),
  };
}

/** canDownload 由呼叫端決定：主辦組織的交易是 true，案件成員的交易用 certificateViewer（只有那一份的簽署人）。 */
export const toCertificateView = (c: InspectionCertificate, canDownload: boolean): InspectionCertificateView => ({
  ...c,
  contentIntact: isContentIntact(c.content, c.contentSha256),
  canDownload,
});

/**
 * 讀的人（案件成員）是簽署人的那幾份證明。已簽的證明上有每位簽署人的姓名與 Email，所以只給簽的人（#1783）：
 * 在案件裡不代表簽過，送簽之後才加入的共同承租人不是簽署人。
 * 依據是送簽時寫下的簽署人（org.signers），用 Email 比對；承租人合法更正過 Email 的，更正之前的也算同一個人（org.case_member_trail）。
 */
export async function listCertificateIdsSignedByReader(tx: CaseMemberTx): Promise<Set<string>> {
  const { rows } = await tx.query<{ id: string }>(
    `WITH reader AS (
       SELECT a.id, lower(a.email) AS email FROM control.parties a WHERE a.id = current_setting('app.party_id', true)
     ), mine AS (
       SELECT email FROM reader
       UNION
       SELECT lower(a.email) FROM reader r JOIN org.case_members m ON m.case_id = $1 AND m.org_id = ${ORG} AND m.party_id = r.id
         CROSS JOIN LATERAL org.case_member_trail(m.id) t JOIN control.parties a ON a.id = t.trail_party_id
     )
     SELECT DISTINCT ic.id
       FROM org.inspection_certificates ic
       JOIN org.sign_tasks t ON t.org_id = ic.org_id AND t.subject_type = 'handover_certificate' AND t.subject_id = ic.id
       JOIN org.signers s ON s.org_id = t.org_id AND s.sign_task_id = t.id
      WHERE ic.case_id = $1 AND ic.org_id = ${ORG} AND lower(btrim(s.email)) IN (SELECT email FROM mine)`,
    [tx.caseId],
  );
  return new Set(rows.map((r) => r.id));
}

/** 案件成員讀到的證明：能不能下載依他是不是那一份的簽署人。 */
export async function certificateViewer(tx: CaseMemberTx): Promise<(c: InspectionCertificate) => InspectionCertificateView> {
  const signed = await listCertificateIdsSignedByReader(tx);
  return (c) => toCertificateView(c, signed.has(c.id));
}

/** 讀取的對象。承租人與共同承租人只讀得到已送出的證明，政策同樣擋，這裡再明確過濾一次（承租人的交易在案件的組織脈絡內）。 */
export type CertificateAudience = 'lessor' | 'lessee';

const audienceFilter = (audience: CertificateAudience) => (audience === 'lessee' ? 'AND sent_at IS NOT NULL' : '');

/** 案件的點交證明，依產出時間由新到舊。inspectionId 有值時只列那一筆點交紀錄的。 */
export async function listCertificates(
  tx: OrgTx,
  caseId: string,
  audience: CertificateAudience,
  inspectionId?: string,
): Promise<InspectionCertificate[]> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.inspection_certificates
      WHERE case_id = $1 AND org_id = ${ORG} ${inspectionId ? 'AND inspection_id = $2' : ''} ${audienceFilter(audience)}
      ORDER BY id DESC`,
    inspectionId ? [caseId, inspectionId] : [caseId],
  );
  return rows.map(toCertificate);
}

/** 單筆。找不到（含承租人讀還沒送簽的證明）回 null。lock 為真時鎖列，之後在同一個交易改它。 */
export async function findCertificate(
  tx: OrgTx,
  caseId: string,
  certificateId: string,
  audience: CertificateAudience,
  lock = false,
): Promise<InspectionCertificate | null> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.inspection_certificates
      WHERE id = $1 AND case_id = $2 AND org_id = ${ORG} ${audienceFilter(audience)}${lock ? ' FOR UPDATE' : ''}`,
    [certificateId, caseId],
  );
  return rows[0] ? toCertificate(rows[0]) : null;
}

/** 簽署模組的訂閱者用：只憑 ID 找，RLS 與 org_id 限制組織。 */
export async function findCertificateById(tx: OrgTx, certificateId: string, lock = false): Promise<InspectionCertificate | null> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.inspection_certificates WHERE id = $1 AND org_id = ${ORG}${lock ? ' FOR UPDATE' : ''}`,
    [certificateId],
  );
  return rows[0] ? toCertificate(rows[0]) : null;
}

/** 這筆點交紀錄目前有效的證明（沒有失效的那一列）。 */
export async function findLiveCertificate(tx: OrgTx, caseId: string, inspectionId: string): Promise<InspectionCertificate | null> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.inspection_certificates
      WHERE case_id = $1 AND inspection_id = $2 AND org_id = ${ORG} AND state <> 'lapsed'`,
    [caseId, inspectionId],
  );
  return rows[0] ? toCertificate(rows[0]) : null;
}

/** 點交紀錄是否已有簽完的證明。退租點交要靠它通過推進前提（E2-4 的 certificateCompleted）。 */
export async function hasCompletedCertificate(tx: OrgTx, caseId: string, inspectionId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.inspection_certificates
      WHERE case_id = $1 AND inspection_id = $2 AND org_id = ${ORG} AND state = 'completed' LIMIT 1`,
    [caseId, inspectionId],
  );
  return rows.length > 0;
}

/** 案件目前有簽完的證明的點交紀錄 ID。畫面標示「已有簽完的證明」用，一次查完。 */
export async function listInspectionIdsWithCompletedCertificate(tx: OrgTx, caseId: string): Promise<string[]> {
  const { rows } = await tx.query<{ inspection_id: string }>(
    `SELECT DISTINCT inspection_id FROM org.inspection_certificates
      WHERE case_id = $1 AND org_id = ${ORG} AND state = 'completed'`,
    [caseId],
  );
  return rows.map((r) => r.inspection_id);
}

export interface NewCertificate {
  caseId: string;
  inspectionId: string;
  kind: InspectionKind;
  content: CertificateContent;
  contentSha256: string;
  actorPartyId: string;
}

export type InsertResult = { ok: true; certificate: InspectionCertificate } | { ok: false; reason: 'already_live' };

/**
 * 寫入一列新的證明，狀態是 generated。同一筆點交紀錄已經有有效的證明時回 already_live（部分唯一索引擋下）。
 * 資料庫的插入觸發器另外擋：紀錄還沒完成確認、種類不符。
 */
export async function insertCertificate(tx: OrgTx, input: NewCertificate): Promise<InsertResult> {
  const id = newUlid();
  const { rows } = await tx.query<Row>(
    `INSERT INTO org.inspection_certificates
       (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id)
     VALUES ($1, ${ORG}, $2, $3, $4, $5::jsonb, $6, $7)
     ON CONFLICT (org_id, inspection_id) WHERE state <> 'lapsed' DO NOTHING
     RETURNING ${COLUMNS}`,
    [id, input.caseId, input.inspectionId, input.kind, JSON.stringify(input.content), input.contentSha256, input.actorPartyId],
  );
  if (rows.length === 0) return { ok: false, reason: 'already_live' };
  await appendAudit(tx, {
    action: 'inspection_certificate.generate',
    object: { type: 'inspection_certificate', id },
    payload: { caseId: input.caseId, inspectionId: input.inspectionId, kind: input.kind, contentSha256: input.contentSha256 },
  });
  return { ok: true, certificate: toCertificate(rows[0]) };
}

/**
 * 送簽：generated 變 signing，凍結規則列與規則表版本。回傳是否有寫入（不在 generated 時回 false）。
 * verification 是實際送出的驗證方式與簽署人數量，寫進稽核事件供對帳（ADR-0098 決議 8）。不放姓名、手機號碼與 email。
 */
export async function markSent(
  tx: OrgTx,
  certificateId: string,
  rule: { ruleId: string; ruleVersion: number },
  verification: SentVerification,
): Promise<boolean> {
  const { rows } = await tx.query<{ case_id: string; kind: string }>(
    `UPDATE org.inspection_certificates
        SET state = 'signing', sent_at = now(), rule_id = $2, rule_version = $3
      WHERE id = $1 AND org_id = ${ORG} AND state = 'generated' RETURNING case_id, kind`,
    [certificateId, rule.ruleId, rule.ruleVersion],
  );
  if (rows.length === 0) return false;
  await appendAudit(tx, {
    action: 'inspection_certificate.send',
    object: { type: 'inspection_certificate', id: certificateId },
    payload: {
      caseId: rows[0].case_id,
      kind: rows[0].kind,
      ruleId: rule.ruleId,
      ruleVersion: rule.ruleVersion,
      verifyMethods: verification.methods,
      signerCount: verification.signerCount,
    },
  });
  return true;
}

/** 全員完成簽署：signing 變 completed。回傳是否有寫入（重送的事件回 false，不重複寫稽核）。 */
export async function markCompleted(tx: OrgTx, certificateId: string, at: string): Promise<boolean> {
  const { rows } = await tx.query<{ case_id: string; inspection_id: string }>(
    `UPDATE org.inspection_certificates SET state = 'completed', completed_at = $2::timestamptz
      WHERE id = $1 AND org_id = ${ORG} AND state = 'signing' RETURNING case_id, inspection_id`,
    [certificateId, at],
  );
  if (rows.length === 0) return false;
  await appendAudit(tx, {
    action: 'inspection_certificate.complete',
    object: { type: 'inspection_certificate', id: certificateId },
    payload: { caseId: rows[0].case_id, inspectionId: rows[0].inspection_id },
  });
  return true;
}

/**
 * 失效：signing 變 lapsed（拒簽或撤回），或 generated 變 lapsed（送簽前作廢）。
 * 失效之後同一筆點交紀錄得重新產出新的一列。回傳是否有寫入。
 */
export async function markLapsed(tx: OrgTx, certificateId: string, reason: CertificateLapseReason, at: string | null): Promise<boolean> {
  const from = reason === 'discarded' ? 'generated' : 'signing';
  const { rows } = await tx.query<{ case_id: string; inspection_id: string }>(
    `UPDATE org.inspection_certificates
        SET state = 'lapsed', lapse_reason = $2, lapsed_at = COALESCE($3::timestamptz, now())
      WHERE id = $1 AND org_id = ${ORG} AND state = $4 RETURNING case_id, inspection_id`,
    [certificateId, reason, at, from],
  );
  if (rows.length === 0) return false;
  await appendAudit(tx, {
    action: reason === 'discarded' ? 'inspection_certificate.discard' : 'inspection_certificate.lapse',
    object: { type: 'inspection_certificate', id: certificateId },
    payload: { caseId: rows[0].case_id, inspectionId: rows[0].inspection_id, reason },
  });
  return true;
}
