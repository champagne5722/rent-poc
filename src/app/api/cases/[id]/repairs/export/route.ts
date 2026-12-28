import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { MAIL_ATTACHMENT_MAX_BYTES } from '@/lib/mailer/types';
import { withTx } from '@/lib/pg/database';
import { settledWork } from '@/lib/pg/with-tx';
import {
  auditRepairExportResult,
  DUPLICATE_WINDOW_MINUTES,
  loadRepairExport,
  newExportAttempt,
  prepareRepairExport,
  renderRepairExport,
  sendRepairExport,
  type ExportFailure,
  type RepairExportData,
} from '@/lib/repairs/export';
import { inHostOrgTx } from '@/lib/repairs/route-support';

// 轉租的修繕紀錄匯出 PDF（#1036，ADR-0100 決議 5）。只有轉租案件的主辦組織（包租業者）用得到。
// 內容是承租人看得到的版本：沒有內部備註，費用與付款方只在付款方或墊付人是承租人時出現。
//
// GET：下載 PDF。權限是 repair.read（主辦組織所有角色），不寄信，不寫稽核。
//   回應 200 application/pdf，Content-Disposition 是 attachment。
// POST：把同一份 PDF 以附件寄給案件目前有效的每位承租人與共同承租人。權限是 repair.manage（只有主辦組織的寫入角色，案件在營運中）。
//   沒有請求本文：收件人由伺服器端取案件的承租人，呼叫端不能指定。
//   順序：產生 PDF；超過附件上限回 413 attachment_too_large；交易內檢查重複並寫稽核 repair.export_prepare（SHA-256、收件人數）；
//   同一案件、同一份 PDF 5 分鐘內已準備過（而且不是全部失敗）回 409 duplicate_export；寄信（交易外）；寫結果 repair.export_send。
//   稽核只放筆數、人數、SHA-256、位元組數，不放收件地址。代操作時帶 onBehalf。
//   回應 201 { data: { recordCount, sent, failed, fileName, sha256, auditWarning? } }。結果稽核寫入失敗時仍回 201，並帶 auditWarning: true（信已寄出）。
//   全部寄失敗回 502 send_failed（結果稽核 sent 為 0，防重複放行重試）。
// 失敗：409 not_applicable（不是轉租案件）、409 no_records（沒有修繕紀錄）、409 no_recipient（POST，沒有可寄的承租人）。

function failureResponse(reason: ExportFailure): Response {
  switch (reason) {
    case 'not_found':
      return caseNotFound();
    case 'not_applicable':
      return jsonError(409, '只有轉租案件能匯出修繕紀錄給承租人', 'not_applicable');
    case 'no_records':
      return jsonError(409, '這個案件還沒有修繕紀錄', 'no_records');
    case 'no_recipient':
      return jsonError(409, '這個案件沒有能收到信的承租人，請改下載 PDF 後以其他方式交付', 'no_recipient');
  }
}

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const holder: { data: RepairExportData | null } = { data: null };
  const first = await inHostOrgTx('repair.read', caseId, async (tx, rc) => {
    const loaded = await loadRepairExport(tx, caseId, rc.orgId, { needRecipients: false });
    if (!loaded.ok) return failureResponse(loaded.reason);
    holder.data = loaded.data;
    return jsonOk({ ok: true });
  });
  if (!holder.data) return first;
  const file = await renderRepairExport(holder.data);
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      // 住戶的屋況紀錄，不讓共用快取留存
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const holder: { data: RepairExportData | null; onBehalf: boolean; actor: { orgId: string; partyId: string } | null } = { data: null, onBehalf: false, actor: null };
  const first = await inHostOrgTx('repair.manage', caseId, async (tx, rc, grant) => {
    const loaded = await loadRepairExport(tx, caseId, rc.orgId, { needRecipients: true });
    if (!loaded.ok) return failureResponse(loaded.reason);
    holder.data = loaded.data;
    holder.onBehalf = grant.onBehalf;
    holder.actor = { orgId: rc.orgId, partyId: rc.partyId };
    return jsonOk({ ok: true });
  });
  const { data, actor } = holder;
  if (!data || !actor) return first;

  // 產生 PDF 與寄信都在交易外（ADR-0012 決議 10）
  const file = await renderRepairExport(data);
  // 超過附件上限時寄不出去，重試也不會成功：請業者改用下載
  if (file.bytes.byteLength > MAIL_ATTACHMENT_MAX_BYTES) {
    return jsonError(413, '修繕紀錄的 PDF 超過信件附件的大小上限，請改用下載後以其他方式交付', 'attachment_too_large');
  }

  const attempt = newExportAttempt(holder.onBehalf);
  const prepared: { duplicate: boolean } = { duplicate: false };
  const gate = await inHostOrgTx('repair.manage', caseId, async (tx) => {
    const result = await prepareRepairExport(tx, data, file, attempt);
    if (!result.ok) {
      prepared.duplicate = true;
      return jsonError(409, `${DUPLICATE_WINDOW_MINUTES} 分鐘內已經寄過同一份修繕紀錄，內容沒有變動，不再重複寄出`, 'duplicate_export');
    }
    return jsonOk({ ok: true });
  });
  if (prepared.duplicate || gate.status !== 200) return gate;

  const outcome = await sendRepairExport(data, file);

  // 準備紀錄提交時這次匯出就成立，信也已經交給寄信服務：結果由已成立的工作記回來，經手人這時被移出組織也照樣留下紀錄（議題 #1789）。
  // 結果寫入失敗時，信可能已經寄出：不讓業者以為沒寄，回成功並附警示
  let auditWarning = false;
  try {
    await withTx(settledWork(actor), (tx) => auditRepairExportResult(tx, data, file, outcome, attempt));
  } catch (error) {
    auditWarning = true;
    console.error('[repair-export] 寄送結果的稽核寫入失敗', error instanceof Error ? error.message : String(error));
  }
  if (outcome.sent === 0) return jsonError(502, '寄信失敗，請稍後再試', 'send_failed');
  return jsonOk(
    { data: { recordCount: data.records.length, sent: outcome.sent, failed: outcome.failed, fileName: file.fileName, sha256: file.sha256, ...(auditWarning ? { auditWarning: true } : {}) } },
    { status: 201 },
  );
}
