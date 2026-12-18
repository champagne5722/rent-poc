import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { jsonError, jsonOk } from '@/lib/http';
import { PRACTICE_ORG_REQUIRED_MESSAGE, REQUEST_LINK_NOT_OPEN_MESSAGE, REQUEST_NOT_FOUND_MESSAGE } from '@/lib/mandate-requests/messages';
import { reissueRequestLink } from '@/lib/mandate-requests/repository';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { requestNow } from '@/lib/pg/request-now';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 業者重新產生一般申請的連結（GitHub #253）。舊碼立刻無效，新碼 7 天有效。
 * 201 回 { id, link_path, link_expires_at }，新碼只在這次回應出現，資料庫只存雜湊。
 * 申請已送出、已收回、已結束、已失效，或對應的業別已不是通過驗證時回 409（not_open）。
 * 「已送出」才算被屋主使用。屋主有沒有開過連結、有沒有綁定，業者看不出來，回應也不因此不同。
 * 別的組織的申請、代辦申請（走 /api/proxy-requests/[id]/link）與不存在的申請都回同一個 404。
 * 稽核事件 request.link_reissue 不含碼。這個 route 不寄 email。
 */
export async function POST(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
  const now = await requestNow();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'request.reissue_link', { type: 'org' });
    if (!rc.hasPracticeEntity) return jsonError(403, PRACTICE_ORG_REQUIRED_MESSAGE);
    const result = await reissueRequestLink(tx, id, now);
    if (result.outcome === 'not_found') return jsonError(404, REQUEST_NOT_FOUND_MESSAGE);
    if (result.outcome === 'not_open') return jsonError(409, REQUEST_LINK_NOT_OPEN_MESSAGE, 'not_open');
    return jsonOk({ data: { id, link_path: result.link_path, link_expires_at: result.link_expires_at } }, { status: 201 });
  });
}
