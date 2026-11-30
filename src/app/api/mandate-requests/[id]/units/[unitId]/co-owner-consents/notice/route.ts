import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { getRequestConsentList, recordNoticeConsent } from '@/lib/co-owner-consent';
import { requestConsentNotFound, requestConsentTargetExists, validRequestConsentIds, type RequestConsentCtx } from '@/lib/co-owner-consent/request-route';
import { checkNoticeVersion } from '@/lib/consent';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs, readJson } from '@/lib/org-route';

/**
 * 記錄共有人同意書個資告知的同意或反對（MIL-227 資料段二丙，個資法第 8、9、19 條）。body：{ decision: 'agree' | 'object', version: 整數 }。
 * version 是使用者讀到的告知版本（GET 的 notice.version）。不帶或不是現行版回 409 notice_stale，不寫任何紀錄（MIL-262）。
 * 告知沿用合約版本的 co_owner_consent_pii，不升版，同意紀錄對象是目前的使用者，所以在合約版本同意過就不必再同意。
 * 同交易寫稽核事件。同意後 GET 的 notice.agreed 為 true，才能上傳。回應是更新後的清單（RequestCoOwnerConsentList）。
 * 別人的申請、不存在的申請與業者的呼叫回同一個 404。
 */
export async function POST(request: NextRequest, { params }: RequestConsentCtx) {
  const ids = await params;
  if (!validRequestConsentIds(ids)) return requestConsentNotFound();
  const body = (await readJson(request)) as { decision?: unknown; version?: unknown } | null;
  const decision = body?.decision;
  if (decision !== 'agree' && decision !== 'object') return jsonError(400, 'decision 必須是 agree 或 object');
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'co_owner_consent.consent_notice', { type: 'org' });
    if (!(await requestConsentTargetExists(tx, rc.orgKind, { requestId: ids.id, unitId: ids.unitId }))) return requestConsentNotFound();
    const checked = checkNoticeVersion('co_owner_consent_pii', body?.version);
    if (!checked.ok) return checked.response;
    await recordNoticeConsent(tx, rc.partyId, decision, checked.version);
    return jsonOk({ data: await getRequestConsentList(tx, ids.id, ids.unitId, rc.partyId) });
  });
}
