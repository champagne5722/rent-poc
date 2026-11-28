import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { toDbContext } from '../request-context';
import { listOwnerRequests } from './owner-repository';
import { ownerRequestReminders, type OwnerRequestReminder } from './owner-steps';

// 工作台的申請提示（MIL-224 畫面段，決定 7）。屋主有還沒送出而且連結有效的申請時，工作台顯示一張提示，連到 /requests/<id>。
// 只讀屋主自己綁定的申請，與 GET /api/mandate-requests 相同，權限檢查也相同（request.read）。
// 不是屋主組織、或身分沒有查看申請的權限時回空陣列。業者組織不讀這份資料。
// 沒登入時 requestContext 丟 Unauthenticated，由呼叫端（工作台的頁面）處理。只給 server component 用。

export async function loadOwnerRequestReminders(): Promise<OwnerRequestReminder[]> {
  const rc = await requestContext();
  if (rc.kind !== 'org' || rc.orgKind !== 'owner') return [];
  const now = new Date();
  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'request.read', { type: 'org' });
      return ownerRequestReminders(await listOwnerRequests(tx, now));
    });
  } catch (error) {
    if (error instanceof Forbidden) return [];
    throw error;
  }
}
