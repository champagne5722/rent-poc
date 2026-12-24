import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { PRACTICE_ORG_REQUIRED_MESSAGE } from '@/lib/mandate-requests/messages';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { reissueProxyLink, revokeProxyLink } from '@/lib/proxy-requests/repository';
import {
  PROXY_LINK_ALREADY_REVOKED_MESSAGE,
  PROXY_LINK_NOT_OPEN_MESSAGE,
  PROXY_LINK_NO_TRANSCRIPT_MESSAGE,
  PROXY_REQUEST_NOT_FOUND_MESSAGE,
} from '@/lib/proxy-requests/texts';
import { requestNow } from '@/lib/pg/request-now';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 業者重發確認連結。舊碼立刻無效，新碼 7 天有效。201 回 { link_path, link_expires_at }，新碼只在這次回應出現。
 * 屋主已確認、申請已送出或已結束、已失效時回 409（not_open）。別的組織的申請、一般申請與不存在的申請回 404。
 * 還沒代傳謄本時回 409（no_transcript），什麼都不改（#1521）。
 * 不寄 email。
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
  const now = await requestNow();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'proxy_request.link', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    const result = await reissueProxyLink(tx, id, now);
    if (result.outcome === 'not_found') return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
    if (result.outcome === 'not_open') return jsonError(409, PROXY_LINK_NOT_OPEN_MESSAGE, 'not_open');
    if (result.outcome === 'no_transcript') return jsonError(409, PROXY_LINK_NO_TRANSCRIPT_MESSAGE, 'no_transcript');
    return jsonOk({ data: { id, link_path: result.link_path, link_expires_at: result.link_expires_at } }, { status: 201 });
  });
}

/**
 * 業者作廢確認連結。作廢後舊碼立刻無效。要再給屋主連結時，用 POST 重發。
 * 屋主已確認、申請已送出或已結束、已失效時回 409（not_open）。別的組織的申請、一般申請與不存在的申請回 404。
 * 還沒代傳謄本回 409（no_transcript）；已作廢回 409（link_already_revoked）。兩者都什麼都不改（#1521）。
 */
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
  const now = await requestNow();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'proxy_request.link', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    const outcome = await revokeProxyLink(tx, id, now);
    if (outcome === 'not_found') return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
    if (outcome === 'not_open') return jsonError(409, PROXY_LINK_NOT_OPEN_MESSAGE, 'not_open');
    if (outcome === 'no_transcript') return jsonError(409, PROXY_LINK_NO_TRANSCRIPT_MESSAGE, 'no_transcript');
    if (outcome === 'already_revoked') return jsonError(409, PROXY_LINK_ALREADY_REVOKED_MESSAGE, 'link_already_revoked');
    return jsonOk({ data: { id, link_revoked: true } });
  });
}
