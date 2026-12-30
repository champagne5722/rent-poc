import { appendAudit } from '../audit';
import { getOrgName } from '../case-store/repository';
import { sha256Hex } from '../file-store';
import { getMailer } from '../mailer';
import { isReservedEmail } from '../auth/reserved-email';
import { renderRepairRecordPdf } from '../pdf-repair-record';
import { newUlid } from '../pg/ulid';
import { activeLesseeContacts, listRepairs } from './repository';
import type { RepairRecord } from './types';
import { AUDIT_EVENT_TABLES, keepTxWrites, type OrgTx } from '../pg/with-tx';

// 轉租的修繕紀錄匯出 PDF，寄給承租人（#1036，ADR-0100 決議 5「轉租的修繕紀錄」一列）。
// 只有轉租案件適用。內容是承租人看得到的版本：沒有內部備註，費用與付款方只在付款方或墊付人是承租人時出現。
// 寄信不經 outbox：通知 email 的列沒有附件欄位，而且信的內容就是這份 PDF。寄信在交易外（ADR-0012 決議 10），
// 寄完再開一個交易寫結果。順序：準備（交易內，含防重複）、寄信、結果。稽核 payload 只放案件 ID、筆數、人數、SHA-256 與位元組數，不放收件地址。

export const REPAIR_EXPORT_MAIL_KIND = 'repair.export';

export type ExportFailure = 'not_found' | 'not_applicable' | 'no_records' | 'no_recipient';

export interface ExportRecipient {
  name: string;
  email: string;
}

export interface RepairExportData {
  caseId: string;
  caseTitle: string;
  operatorName: string;
  /** 承租人看得到的修繕紀錄，舊的在前，不含「已轉知屋主」。 */
  records: RepairRecord[];
  recipients: ExportRecipient[];
}

const ORG = `current_setting('app.org_id', true)`;

/**
 * 讀匯出需要的資料。轉租以外的案件回 not_applicable。沒有修繕紀錄回 no_records。
 * needRecipients 為真（寄信）時，沒有可寄的承租人回 no_recipient；下載不需要收件人。
 */
export async function loadRepairExport(
  tx: OrgTx,
  caseId: string,
  orgId: string,
  options: { needRecipients: boolean },
): Promise<{ ok: true; data: RepairExportData } | { ok: false; reason: ExportFailure }> {
  const { rows } = await tx.query<{ case_kind: string; title: string }>(`SELECT case_kind, title FROM org.cases WHERE id = $1 AND org_id = ${ORG}`, [caseId]);
  if (!rows[0]) return { ok: false, reason: 'not_found' };
  if (rows[0].case_kind !== 'sublease') return { ok: false, reason: 'not_applicable' };

  const views = await listRepairs(tx, caseId, 'lessee');
  const records = views.map((v) => v.record).filter((r) => r.kind === 'repair').reverse();
  if (records.length === 0) return { ok: false, reason: 'no_records' };

  const lessees = await activeLesseeContacts(tx, caseId);
  const recipients = lessees.filter((l) => l.email.trim() !== '' && !isReservedEmail(l.email)).map((l) => ({ name: l.displayName, email: l.email }));
  if (options.needRecipients && recipients.length === 0) return { ok: false, reason: 'no_recipient' };

  const operatorName = ((await getOrgName(tx, orgId)) ?? '包租業者').slice(0, 100);
  return { ok: true, data: { caseId, caseTitle: rows[0].title, operatorName, records, recipients } };
}

export interface RenderedExport {
  bytes: Uint8Array;
  fileName: string;
  sha256: string;
}

/** 台北日期 YYYY-MM-DD。 */
export function taipeiDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export async function renderRepairExport(data: RepairExportData, now: Date = new Date()): Promise<RenderedExport> {
  const exportedOn = taipeiDate(now);
  const bytes = await renderRepairRecordPdf({ caseTitle: data.caseTitle, operatorName: data.operatorName, exportedOn, records: data.records });
  return { bytes, fileName: `修繕紀錄-${exportedOn.replaceAll('-', '')}.pdf`, sha256: sha256Hex(bytes) };
}

export interface SendOutcome {
  sent: number;
  failed: number;
}

/** 寄給每位收件人。一封失敗不影響其他封；錯誤只記訊息，不記收件地址。 */
export async function sendRepairExport(data: RepairExportData, file: RenderedExport): Promise<SendOutcome> {
  const mailer = getMailer();
  const outcome: SendOutcome = { sent: 0, failed: 0 };
  const subject = `【${data.operatorName}】${data.caseTitle} 修繕紀錄`.replace(/[\r\n]+/g, ' ');
  for (const recipient of data.recipients) {
    try {
      await mailer.send({
        to: recipient.email,
        from: data.operatorName,
        kind: REPAIR_EXPORT_MAIL_KIND,
        subject,
        text: `${recipient.name} 您好，\n\n附件是「${data.caseTitle}」截至今日的修繕紀錄（共 ${data.records.length} 筆）。\n如有疑問，請直接聯絡 ${data.operatorName}。\n`,
        attachments: [{ filename: file.fileName, contentType: 'application/pdf', content: file.bytes }],
      });
      outcome.sent += 1;
    } catch (error) {
      outcome.failed += 1;
      console.error('[repair-export] 寄信失敗', error instanceof Error ? error.message : String(error));
    }
  }
  return outcome;
}

/** 同一案件、同一份 PDF 在這段時間內寄過，就不再寄。 */
export const DUPLICATE_WINDOW_MINUTES = 5;

export interface ExportAuditContext {
  attemptId: string;
  /** 代操作時為真。轉租案件沒有代操作（委託範圍只適用代管），所以現在恆為 false，仍照 grant 寫入。 */
  onBehalf: boolean;
}

export const newExportAttempt = (onBehalf: boolean): ExportAuditContext => ({ attemptId: newUlid(), onBehalf });

const onBehalfPart = (ctx: ExportAuditContext) => (ctx.onBehalf ? { onBehalf: true } : {});


/**
 * 保留寫入（#1720）：修繕紀錄匯出的準備與結果，各一筆稽核事件。寄信全部失敗時請求回 502，
 * 這兩筆就是「試過、沒寄出」的紀錄：防重複靠結果的 sent 為 0 判斷能不能立刻重試。只放行稽核事件的表。
 */
function keepExportAudit(): void {
  keepTxWrites('修繕紀錄匯出的準備與結果稽核：寄信全部失敗回 502 時仍然留下，防重複靠它判斷能不能重試', AUDIT_EVENT_TABLES);
}

/**
 * 寄信前的準備：在交易內檢查有沒有重複，再寫一筆 repair.export_prepare（含 SHA-256 與收件人數）。
 * 重複的定義：同一案件、同一份 PDF（SHA-256 相同）在 DUPLICATE_WINDOW_MINUTES 內已經準備過，而且那一次不是全部寄失敗。
 * 用案件的 advisory lock 讓「檢查加寫入」不被同時的請求穿過。
 */
export async function prepareRepairExport(tx: OrgTx, data: RepairExportData, file: RenderedExport, ctx: ExportAuditContext): Promise<{ ok: true } | { ok: false; reason: 'duplicate' }> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`repair-export:${data.caseId}`]);
  const { rows } = await tx.query(
    `SELECT 1 FROM audit.events p
      WHERE p.action = 'repair.export_prepare' AND p.payload->>'caseId' = $1 AND p.payload->>'sha256' = $2
        AND p.occurred_at > now() - make_interval(mins => $3)
        AND NOT EXISTS (
          SELECT 1 FROM audit.events r
           WHERE r.action = 'repair.export_send' AND r.payload->>'attemptId' = p.payload->>'attemptId' AND (r.payload->>'sent')::int = 0)
      LIMIT 1`,
    [data.caseId, file.sha256, DUPLICATE_WINDOW_MINUTES],
  );
  if (rows.length > 0) return { ok: false, reason: 'duplicate' };
  keepExportAudit();
  await appendAudit(tx, {
    action: 'repair.export_prepare',
    object: { type: 'case', id: data.caseId },
    payload: { attemptId: ctx.attemptId, caseId: data.caseId, recordCount: data.records.length, recipientCount: data.recipients.length, sha256: file.sha256, byteSize: file.bytes.byteLength, ...onBehalfPart(ctx) },
  });
  return { ok: true };
}

/** 寄完之後寫結果。sent 為 0 代表全部失敗，讓防重複放行重試。 */
export async function auditRepairExportResult(tx: OrgTx, data: RepairExportData, file: RenderedExport, outcome: SendOutcome, ctx: ExportAuditContext): Promise<void> {
  keepExportAudit();
  await appendAudit(tx, {
    action: 'repair.export_send',
    object: { type: 'case', id: data.caseId },
    payload: { attemptId: ctx.attemptId, caseId: data.caseId, recordCount: data.records.length, sent: outcome.sent, failed: outcome.failed, sha256: file.sha256, byteSize: file.bytes.byteLength, ...onBehalfPart(ctx) },
  });
}
