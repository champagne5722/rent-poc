import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { PRACTICE_ORG_REQUIRED_MESSAGE } from '@/lib/mandate-requests/messages';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { issueProxyContactLink } from '@/lib/proxy-requests/repository';
import { PROXY_CONTACT_LINK_NOT_OPEN_MESSAGE, PROXY_REQUEST_NOT_FOUND_MESSAGE } from '@/lib/proxy-requests/texts';
import { requestNow } from '@/lib/pg/request-now';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 業者請屋主補填戶籍地址、通訊地址與聯絡電話（MIL-265）。用在屋主已確認、但缺這三項的委託管理申請。
 * 201 回 { link_path, link_expires_at }。補填連結 7 天有效，只能用一次，新碼只在這次回應出現。再呼叫一次，舊的補填連結立刻無效。
 * 屋主還沒確認（用確認連結）、不是委託管理申請、申請已結束或失效、合約已送出時回 409（not_open）。
 * 別的組織的申請、一般申請與不存在的申請回 404。不寄 email。業者不能在這裡填這三項。
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
  const now = await requestNow();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'proxy_request.link', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    const result = await issueProxyContactLink(tx, id, now);
    if (result.outcome === 'not_found') return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
    if (result.outcome === 'not_open') return jsonError(409, PROXY_CONTACT_LINK_NOT_OPEN_MESSAGE, 'not_open');
    return jsonOk({ data: { id, link_path: result.link_path, link_expires_at: result.link_expires_at } }, { status: 201 });
  });
}
