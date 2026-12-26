import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { DisclosureChanged, prepareDisclosure, sendDisclosure } from '@/lib/case-documents/property-disclosure';
import { getCase } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { signingErrorResponse } from '@/lib/signing-module';
import { dbNow } from '@/lib/pg/clock';

/**
 * 送簽不動產說明書（ADR-0112 決議 6）。檔案與經紀人由經紀業者提供，出租人與承租人取自租賃契約書的草稿。不收本文。
 * 409 `disclosure_not_sendable`：不是仲介成交、還沒上傳、還沒指派經紀人、契約的當事人還沒填，或已送簽。
 * 409 `disclosure_changed`：讀取之後檔案（#1641）、簽署人、案件或租約草稿變了（#1654），這次沒有送出。說明寫是哪一種。
 */
export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  let prepared: Awaited<ReturnType<typeof prepareDisclosure>> | null = null;
  const response = await inOrgTxAs(async (tx) => {
    const record = await getCase(tx, caseId);
    if (!record?.currentContractId) return caseNotFound();
    await authorize(tx, 'contract.draft_send', { type: 'contract', id: record.currentContractId });
    prepared = await prepareDisclosure(tx, caseId, await dbNow(tx));
    return prepared.ok ? jsonOk({ data: { id: prepared.document.id } }) : jsonError(409, prepared.message, 'disclosure_not_sendable');
  });
  const ready = prepared as Awaited<ReturnType<typeof prepareDisclosure>> | null;
  if (!response.ok || !ready?.ok) return response;
  try {
    await sendDisclosure(ready);
    return response;
  } catch (e) {
    if (e instanceof DisclosureChanged) return jsonError(e.status, e.message, e.code);
    return signingErrorResponse(e, '不動產說明書送簽失敗');
  }
}
