import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { PRACTICE_ORG_REQUIRED_MESSAGE } from '@/lib/mandate-requests/messages';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { getProxyRequest } from '@/lib/proxy-requests/repository';
import { PROXY_REQUEST_NOT_FOUND_MESSAGE } from '@/lib/proxy-requests/texts';
import { requestNow } from '@/lib/pg/request-now';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 業者讀自己的一份代辦申請與階段。別的組織的申請、一般申請、不存在的申請與格式錯誤的 ID，回應逐位元相同：404 與固定訊息。
 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
  const now = await requestNow();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'proxy_request.read', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    const view = await getProxyRequest(tx, id, now);
    return view ? jsonOk({ data: view }) : jsonError(404, PROXY_REQUEST_NOT_FOUND_MESSAGE);
  });
}
