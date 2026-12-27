import { NextRequest } from 'next/server';
import { authorize, dataOrgId } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { dispatchConsentMails } from '@/lib/sublease-consent-delivery/dispatch';
import { resendConsent } from '@/lib/sublease-consent-delivery/deliver';
import { getConsentDeliveryStatus } from '@/lib/sublease-consent-delivery/reads';
import { deliveryRefused, readRecipient } from '@/lib/sublease-consent-delivery/route';

// 把附件二交給轉租案件的承租人與共同承租人（#1053，條例第 29 條第 2 項）。送簽時由系統交付，這裡是讀狀態與重寄。只有轉租案件的主辦組織讀得到、操作得到。
//
// GET：每位收件人的交付狀態（ConsentDeliveryStatus）。不回連結的明碼。
// POST：對一位收件人重寄交付信。請求本文 { recipient_party_id }，值取自 GET 的 recipients[].partyId。
//   寄到哪裡由伺服器端取，不收 email。同一位收件人 24 小時內最多 3 次（429）。
//   交易提交後才派送。派送失敗的列留在 outbox，由排程重試。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'sublease_consent_delivery.read', { type: 'case', id });
    return jsonOk({ data: await getConsentDeliveryStatus(tx, id) });
  });
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  const recipient = await readRecipient(request);
  let orgId: string | null = null;
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'sublease_consent_delivery.send', { type: 'case', id });
    if (recipient instanceof Response) return recipient;
    const result = await resendConsent(tx, id, recipient.partyId, rc.partyId);
    if (!result.ok) return deliveryRefused(result.reason);
    orgId = dataOrgId(tx);
    return jsonOk({ data: { id: result.deliveryId } }, { status: 201 });
  });
  if (orgId !== null) await dispatchConsentMails(orgId, id);
  return response;
}
