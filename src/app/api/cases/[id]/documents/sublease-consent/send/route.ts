import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { ConsentSendRefused, explainConsentFailure, prepareConsentOfCase, sendSubleaseConsent, type ReadyConsent } from '@/lib/case-documents/sublease-consent';
import { getCase } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { LayoutDiagramUnreadableError } from '@/lib/lease-premises/layout-diagram';
import { inOrgTxAs } from '@/lib/org-route';
import { signingErrorResponse } from '@/lib/signing-module';
import { dbNow } from '@/lib/pg/clock';

/**
 * 單獨重送附件二。平常附件二和包租契約書同一個動作送出（POST /api/contracts/[id]/send）。
 * 契約書已送簽或已完成，而附件二被拒簽、撤回或當時沒有送出去時，用這裡重送。內容由契約書帶出，不收本文。
 * 409 `consent_not_sendable`：契約書還沒送簽、附件二已完成，或較早的一份還在簽署中。
 * 409 `consent_already_sent`：附件二已經有人送出（#1673）。
 * 409 `consent_source_changed`：重送的途中契約書被撤回或換成新的一份，附件二沒有送出（#1672）。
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
    return prepared.ok ? jsonOk({ data: { id: prepared.documentId } }) : jsonError(409, prepared.message, prepared.code ?? 'consent_not_sendable');
  });
  const ready = prepared as Awaited<ReturnType<typeof prepareConsentOfCase>> | null;
  if (!response.ok || !ready?.ok) return response;
  try {
    await sendSubleaseConsent(ready);
    return response;
  } catch (e) {
    if (e instanceof LayoutDiagramUnreadableError) return jsonError(409, e.message, 'layout_diagram_unreadable');
    return (await refusalOf(e, ready)) ?? signingErrorResponse(e, '附件二送簽失敗');
  }
}

/** 案件的情況已經改變時的 409，說明現在的情況。沒有改變時是 null。 */
async function refusalOf(error: unknown, prepared: ReadyConsent): Promise<Response | null> {
  if (error instanceof ConsentSendRefused) return jsonError(error.status, error.message, error.code);
  // 讀不到現在的情況時回 null，由呼叫端說明原本的錯誤
  const response = await inOrgTxAs(async (tx) => {
    const refused = await explainConsentFailure(tx, prepared, error);
    return refused ? jsonError(refused.status, refused.message, refused.code) : jsonOk({ data: null });
  }).catch(() => null);
  return response?.status === 409 ? response : null;
}
