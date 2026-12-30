import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { readSessionToken } from '@/lib/auth/cookie';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { prepareClaim } from '@/lib/mandate-requests/claim';
import { isWellFormedRequestCode } from '@/lib/mandate-requests/code';
import {
  IDENTITY_NOT_CHOSEN_MESSAGE,
  LINK_INVALID_MESSAGE,
  NOT_OWNER_ORG_MESSAGE,
  OWNER_NAME_REQUIRED_MESSAGE,
} from '@/lib/mandate-requests/messages';
import { claimMandateRequest, getOwnerRequest } from '@/lib/mandate-requests/owner-repository';
import { inOrgTxFor } from '@/lib/mandate-requests/route-support';
import { createPlannedOwnerOrg, IdentityTaken } from '@/lib/orgs/onboarding';
import { requestNow } from '@/lib/pg/request-now';

type Ctx = { params: Promise<{ code: string }> };

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * 屋主登入後綁定連結（MIL-206 驗收 7）。需要 session cookie（用 email 驗證碼登入後取得）。
 * body：{ owner_name?: string }。帳號還沒有任何身分時，owner_name 必填，系統用它建立屋主的組織並切換過去。
 * 200 回 { data: { request: OwnerMandateRequest, created_owner_org: boolean } }。
 * 已經綁定過的屋主組織再呼叫，同樣回 200。
 * 錯誤：401 未登入。404 連結無效（格式錯誤、查無此碼、已過期、已送出、已收回、已被別的組織綁定、業者開自己發出的連結，回應逐位元相同）。
 * 403 僅限平台組織或非組織身分，以及唯讀成員。409 帳號有多個身分，要先切換成屋主身分。400 沒填屋主名稱或名稱格式不合。
 * 這個 route 不寄任何 email，也不改變業者讀得到的任何資料：業者看不出屋主打開或綁定過連結。
 * 建屋主組織與綁定在同一個交易（#1720）：綁定失敗（例如連結剛被別的屋主組織綁定）時不建組織，工作階段的身分也不變。
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  const { code } = await params;
  const body = ((await readJson(request)) ?? {}) as Record<string, unknown>;
  if (!isWellFormedRequestCode(code)) return jsonError(404, LINK_INVALID_MESSAGE, { headers: NO_STORE });
  const now = await requestNow();

  let prepared = await prepareClaim(readSessionToken(request.headers.get('cookie')), code, body.owner_name, now);
  for (let attempt = 0; ; attempt += 1) {
    switch (prepared.status) {
      case 'unauthenticated':
        return jsonError(401, '尚未登入或沒有存取權');
      case 'unavailable':
        return jsonError(404, LINK_INVALID_MESSAGE, { headers: NO_STORE });
      case 'identity_not_chosen':
        return jsonError(409, IDENTITY_NOT_CHOSEN_MESSAGE, 'identity_not_chosen');
      case 'not_owner':
        return jsonError(403, NOT_OWNER_ORG_MESSAGE, 'not_owner');
      case 'name_required':
        return jsonError(400, OWNER_NAME_REQUIRED_MESSAGE, { extra: { field: 'owner_name', code: 'owner_name_required' } });
      case 'invalid_name':
        return jsonError(400, prepared.message, { extra: { field: 'owner_name' } });
      case 'ready':
      case 'create_org':
        break;
    }
    const ready = prepared;
    try {
      // 建組織（帳號還沒有身分時）與綁定在同一個交易（#1720）：綁定失敗時回 4xx，交易整個回滾，不留下空的組織
      return await inOrgTxFor(ready.rc, async (tx) => {
        if (ready.status === 'create_org') await createPlannedOwnerOrg(tx, ready.plan, now);
        await authorize(tx, 'request.claim', { type: 'org' });
        const claimed = await claimMandateRequest(tx, code, now);
        if (claimed.outcome === 'not_owner') return jsonError(403, NOT_OWNER_ORG_MESSAGE, 'not_owner');
        if (claimed.outcome === 'unavailable' || !claimed.requestId) return jsonError(404, LINK_INVALID_MESSAGE, { headers: NO_STORE });
        const view = await getOwnerRequest(tx, claimed.requestId, now);
        return jsonOk({ data: { request: view, created_owner_org: ready.status === 'create_org' } }, { headers: NO_STORE });
      });
    } catch (error) {
      // 兩個請求同時替同一個工作階段建組織：這一個回滾，改用另一個建好的組織再綁定一次
      if (!(error instanceof IdentityTaken) || attempt > 0) throw error;
      prepared = await prepareClaim(readSessionToken(request.headers.get('cookie')), code, body.owner_name, now);
    }
  }
}
