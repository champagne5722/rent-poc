import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { requestKindsFor } from '../mandate-requests/view';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { getMyRegistration } from '../practice-entities/applicant';
import { toDbContext } from '../request-context';
import type { MandateRequestKind } from '../types';
import { getProxyRequest, type ProxyRequestView } from './repository';

// 代辦申請業者端畫面的資料載入（MIL-258 畫面段甲）。頁面在 server component 呼叫它，client component 只管互動。
// 讀的資料與 route 相同（GET /api/proxy-requests/[id]），權限檢查也相同（proxy_request.read、proxy_request.create）。
// 沒登入時 requestContext 丟 Unauthenticated，由頁面導向登入。只給 server component 用；route handler 走 inOrgTxAs。
// 這個檔案沒有任何寫入。別的組織的、一般申請、不存在與格式錯誤的 ID，結果相同（not_found）。

export type ProxyCreatableKindsLoad = { kind: 'ok'; creatableKinds: MandateRequestKind[] } | { kind: 'forbidden' };

/** 建立頁用：目前業者組織已驗證的業別能建立哪些種類。只有業者組織的 admin 與 staff 能建立。 */
export async function loadProxyCreatableKinds(): Promise<ProxyCreatableKindsLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org' || rc.orgKind !== 'practice') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<ProxyCreatableKindsLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'proxy_request.create', { type: 'org' });
      const registration = await getMyRegistration(tx);
      const verified = (registration?.licenses ?? []).filter((l) => l.state === 'verified').map((l) => l.kind);
      return { kind: 'ok', creatableKinds: requestKindsFor(verified) };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}

export type ProxyRequestDetailLoad = { kind: 'ok'; request: ProxyRequestView } | { kind: 'not_found' } | { kind: 'forbidden' };

/** 進度頁用：業者讀自己的一份代辦申請。 */
export async function loadProxyRequestDetail(id: string): Promise<ProxyRequestDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org' || rc.orgKind !== 'practice') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  const now = new Date();
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<ProxyRequestDetailLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'proxy_request.read', { type: 'org' });
      const request = await getProxyRequest(tx, id, now);
      return request ? { kind: 'ok', request } : { kind: 'not_found' };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
