import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { issueConsentLink } from '@/lib/sublease-consent-delivery/deliver';
import { deliveryRefused } from '@/lib/sublease-consent-delivery/route';

/**
 * 業者取得附件二的連結，自己轉交次承租人（#1053，ADR-0100 決議 4）。次承租人沒有 email，或平台不寄信時用。
 * 201 回 { id, link_path, link_expires_at }，與其他連結的 route 相同。新碼只在這次回應出現，7 天有效，先前的連結立刻失效。
 */
export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'sublease_consent_delivery.send', { type: 'case', id });
    const result = await issueConsentLink(tx, id, rc.partyId);
    if (!result.ok) return deliveryRefused(result.reason);
    return jsonOk({ data: { id: result.deliveryId, link_path: result.linkPath, link_expires_at: result.linkExpiresAt } }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  });
}
