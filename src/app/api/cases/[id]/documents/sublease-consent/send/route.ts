import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { prepareConsentOfCase, sendSubleaseConsent } from '@/lib/case-documents/sublease-consent';
import { getCase } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { SendingCaseAbandoned } from '@/lib/contracts/send-content';
import { jsonError, jsonOk } from '@/lib/http';
import { LayoutDiagramUnreadableError } from '@/lib/lease-premises/layout-diagram';
import { inOrgTxAs } from '@/lib/org-route';
import { signingErrorResponse } from '@/lib/signing-module';
import { dbNow } from '@/lib/pg/clock';

/**
 * 單獨重送附件二。平常附件二和包租契約書同一個動作送出（POST /api/contracts/[id]/send）。
 * 契約書已送簽或已完成，而附件二被拒簽、撤回或當時沒有送出去時，用這裡重送。內容由契約書帶出，不收本文。
 * 409 `consent_not_sendable`：契約書還沒送簽、附件二已完成，或還在簽署中。
 * 409 `layout_diagram_unreadable`：要附的位置格局示意圖讀不到或內容不符，附件二沒有送出（#1492）。
 * 409 `case_abandoned`：重送的途中案件被放棄，附件二沒有送出（#1667）。
 */
export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  let prepared: Awaited<ReturnType<typeof prepareConsentOfCase>> | null = null;
  const response = await inOrgTxAs(async (tx) => {
    const record = await getCase(tx, caseId);
    if (!record?.currentContractId) return caseNotFound();
    await authorize(tx, 'contract.draft_send', { type: 'contract', id: record.currentContractId });
    prepared = await prepareConsentOfCase(tx, caseId, await dbNow(tx));
    return prepared.ok ? jsonOk({ data: { id: prepared.documentId } }) : jsonError(409, prepared.message, 'consent_not_sendable');
  });
  const ready = prepared as Awaited<ReturnType<typeof prepareConsentOfCase>> | null;
  if (!response.ok || !ready?.ok) return response;
  try {
    await sendSubleaseConsent(ready);
    return response;
  } catch (e) {
    if (e instanceof LayoutDiagramUnreadableError) return jsonError(409, e.message, 'layout_diagram_unreadable');
    if (e instanceof SendingCaseAbandoned) return jsonError(e.status, e.message, e.code);
    return signingErrorResponse(e, '附件二送簽失敗');
  }
}
