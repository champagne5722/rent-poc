import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getConsentList, recordNoticeConsent } from '@/lib/co-owner-consent';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs, readJson } from '@/lib/org-route';

/**
 * 記錄共有人同意書個資告知的同意或反對（MIL-227，個資法第 8、9、19 條）。body：{ decision: 'agree' | 'object' }。
 * 以 recordConsent 記錄，對象是目前的使用者，同交易寫稽核事件。同意後 GET 的 notice.agreed 為 true，才能上傳。
 * 回應是更新後的清單（CoOwnerConsentList）。不是自己組織的合約與不存在的合約回同一個 404。
 */
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const body = (await readJson(request)) as { decision?: unknown } | null;
  const decision = body?.decision;
  if (decision !== 'agree' && decision !== 'object') return jsonError(400, 'decision 必須是 agree 或 object');
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'co_owner_consent.consent_notice', { type: 'contract', id });
    await recordNoticeConsent(tx, rc.partyId, decision);
    return jsonOk({ data: await getConsentList(tx, id, rc.partyId) });
  });
}
