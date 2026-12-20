import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { auditRepairExportSent, loadRepairExport, renderRepairExport, sendRepairExport, type ExportFailure, type RepairExportData } from '@/lib/repairs/export';
import { inHostOrgTx } from '@/lib/repairs/route-support';

// 轉租的修繕紀錄匯出 PDF（#1036，ADR-0100 決議 5）。只有轉租案件的主辦組織（包租業者）用得到。
// 內容是承租人看得到的版本：沒有內部備註，費用與付款方只在付款方或墊付人是承租人時出現。
//
// GET：下載 PDF。權限是 repair.read（主辦組織所有角色），不寄信，不寫稽核。
//   回應 200 application/pdf，Content-Disposition 是 attachment。
// POST：把同一份 PDF 以附件寄給案件目前有效的每位承租人與共同承租人。權限是 repair.manage（只有主辦組織的寫入角色，案件在營運中）。
//   沒有請求本文：收件人由伺服器端取案件的承租人，呼叫端不能指定。
//   至少一位寄出就寫稽核事件 repair.export_send（只放筆數、人數、SHA-256、位元組數，不放收件地址）。
//   回應 201 { data: { recordCount, sent, failed, fileName, sha256 } }；全部寄失敗回 502 send_failed，不寫稽核。
// 兩者的失敗：409 not_applicable（不是轉租案件）、409 no_records（沒有修繕紀錄）、409 no_recipient（POST，沒有可寄的承租人）。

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
  const holder: { data: RepairExportData | null } = { data: null };
  const first = await inHostOrgTx('repair.manage', caseId, async (tx, rc) => {
    const loaded = await loadRepairExport(tx, caseId, rc.orgId, { needRecipients: true });
    if (!loaded.ok) return failureResponse(loaded.reason);
    holder.data = loaded.data;
    return jsonOk({ ok: true });
  });
  const data = holder.data;
  if (!data) return first;

  // 產生與寄信都在交易外（ADR-0012 決議 10）
  const file = await renderRepairExport(data);
  const outcome = await sendRepairExport(data, file);
  if (outcome.sent === 0) return jsonError(502, '寄信失敗，請稍後再試', 'send_failed');

  const audited = await inHostOrgTx('repair.manage', caseId, async (tx) => {
    await auditRepairExportSent(tx, data, file, outcome);
    return jsonOk({ ok: true });
  });
  if (audited.status !== 200) return audited;
  return jsonOk({ data: { recordCount: data.records.length, sent: outcome.sent, failed: outcome.failed, fileName: file.fileName, sha256: file.sha256 } }, { status: 201 });
}
