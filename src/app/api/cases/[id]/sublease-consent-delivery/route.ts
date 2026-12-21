import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { dispatchNotificationEmail } from '@/lib/notifications';
import { inOrgTxAs } from '@/lib/org-route';
import { resendConsent } from '@/lib/sublease-consent-delivery/deliver';
import { getConsentDeliveryStatus } from '@/lib/sublease-consent-delivery/reads';
import { deliveryRefused } from '@/lib/sublease-consent-delivery/route';

// 轉租生效時把附件二交給次承租人（#1053，條例第 29 條第 2 項）。只有轉租案件的主辦組織讀得到、操作得到。
//
// GET：交付狀態（ConsentDeliveryStatus）。不回連結的明碼。
// POST：重寄交付信。沒有請求本文：收件人由伺服器端取案件現在的次承租人。同一件案件 24 小時內最多 3 次（429）。
//   交易提交後才派送。派送失敗的列留在 outbox，由排程重試。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'sublease_consent_delivery.read', { type: 'case', id });
    return jsonOk({ data: await getConsentDeliveryStatus(tx, id) });
  });
}

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  const queued: { outboxId: string | null; orgId: string } = { outboxId: null, orgId: '' };
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'sublease_consent_delivery.send', { type: 'case', id });
    const result = await resendConsent(tx, id, rc.partyId);
    if (!result.ok) return deliveryRefused(result.reason);
    queued.outboxId = result.outboxId;
    queued.orgId = rc.orgId;
    return jsonOk({ data: { id: result.deliveryId } }, { status: 201 });
  });
  if (queued.outboxId !== null) {
    try {
      await dispatchNotificationEmail(queued.orgId, queued.outboxId);
    } catch (error) {
      console.error('[sublease-consent-delivery] 交付信派送失敗', error);
    }
  }
  return response;
}
