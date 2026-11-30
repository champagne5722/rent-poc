import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { checkNoticeVersion, currentNotice, latestConsent, NOTICE_CATALOG, recordConsent } from '@/lib/consent';
import { jsonError, jsonOk } from '@/lib/http';
import { NOT_OWNER_ORG_MESSAGE, NOT_SUBMITTER_MESSAGE, REQUEST_NOT_FOUND_MESSAGE } from '@/lib/mandate-requests/messages';
import { recordRequestPrincipalNotice } from '@/lib/mandate-requests/link-repository';
import { getOwnerRequest } from '@/lib/mandate-requests/owner-repository';
import { inOrgTxAs, readJson } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';

type Ctx = { params: Promise<{ id: string }> };

const NOTICE = 'request_principal_sharing' as const;

async function noticeState(tx: OrgTx, requestId: string, partyId: string) {
  const notice = currentNotice(NOTICE_CATALOG, NOTICE);
  const consent = await latestConsent(tx, { notice: NOTICE, subject: { partyId }, relatedTo: { type: 'mandate_request', id: requestId } });
  return {
    notice_type: NOTICE,
    version: notice.version,
    title: notice.title,
    text: notice.text,
    agreed: consent?.decision === 'agree' && consent.isCurrentVersion,
  };
}

/**
 * 讀「申請送出者資料告知」（MIL-212，個資法第 8 條第 1 項）。屋主組織的成員讀自己組織綁定的申請，
 * 回目前版本的文字與呼叫者有沒有同意目前版本。申請不是這個組織的（含不存在）回 404。
 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
  const now = new Date();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'request.submit', { type: 'org' });
    if (rc.orgKind !== 'owner') return jsonError(403, NOT_OWNER_ORG_MESSAGE);
    if (!(await getOwnerRequest(tx, id, now))) return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
    return jsonOk({ data: await noticeState(tx, id, rc.partyId) });
  });
}

/**
 * 屋主對「申請送出者資料告知」表態。body：{ decision: 'agree' | 'object', version: 整數 }。
 * version 是使用者讀到的告知版本（GET 的 version）。不帶或不是現行版回 409 notice_stale，不寫任何紀錄（MIL-262）。
 * - 送出申請之前：只記錄同意或反對。同意之後才能送出（submit route 檢查）。
 * - 送出之後（待業者接受、已接受、已完成）：同意時，寫入申請上的告知版本，業者才讀得到委託人。舊的申請靠它補。
 *   申請記錄的送出者必須是呼叫者，否則 403。申請沒有記錄送出者（舊的申請）時，呼叫者成為送出者。
 * 同交易寫同意紀錄與稽核事件。反對只記錄，不改申請，業者讀不到委託人。
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
  const body = (await readJson(request)) as { decision?: unknown; version?: unknown } | null;
  const decision = body?.decision;
  if (decision !== 'agree' && decision !== 'object') return jsonError(400, 'decision 必須是 agree 或 object');
  const now = new Date();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'request.submit', { type: 'org' });
    if (rc.orgKind !== 'owner') return jsonError(403, NOT_OWNER_ORG_MESSAGE);
    if (!(await getOwnerRequest(tx, id, now))) return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
    const checked = checkNoticeVersion(NOTICE, body?.version);
    if (!checked.ok) return checked.response;
    const version = checked.version;
    if (decision === 'agree') {
      // 不是送出者就在寫同意紀錄之前擋下。申請還沒送出時 not_submitted：只記錄同意，送出時才寫進申請
      const outcome = await recordRequestPrincipalNotice(tx, id, version, now);
      if (outcome === 'not_found') return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
      if (outcome === 'not_submitter') return jsonError(403, NOT_SUBMITTER_MESSAGE, 'not_submitter');
    }
    await recordConsent(tx, { notice: NOTICE, version, subject: { partyId: rc.partyId }, decision, source: 'in_app', relatedTo: { type: 'mandate_request', id } });
    return jsonOk({ data: await noticeState(tx, id, rc.partyId) });
  });
}
