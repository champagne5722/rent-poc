import { authorize, bindAccessContext, Forbidden } from './authorize';
import { requestContext } from './current-request-context';
import { getPropertyOwnership } from './ownership';
import { withTx } from './pg/database';
import { isUlid } from './pg/ulid';
import { getProperty, getRegistration } from './properties';
import { toDbContext } from './request-context';
import type { RegistrationDetail } from './types';

// 登錄申請詳情的資料載入（MIL-221，ADR-0031）。頁面在 server component 呼叫它，client component 只管畫面與操作。
// 讀的資料與 GET /api/registrations/[id] 相同：申請，加上謄本的狀態與下一步要用的資料。
// 格式錯誤的 ID、別的組織的 ID、不存在的 ID、沒有查看權限，對外同一個畫面（P0-02 AC1，ADR-0023 決議 6）。
// 例外：呼叫者自己的物件（階段不是申請）導到物件詳情，這一步只看呼叫者自己的資料。

export type RegistrationDetailLoad =
  | { kind: 'ok'; registration: RegistrationDetail }
  // 這一筆已成立為物件（或所有權已變更）：頁面導向 /properties/[id]
  | { kind: 'property' }
  | { kind: 'not_found' }
  // 不是組織身分
  | { kind: 'forbidden' };

/**
 * 載入一份登錄申請。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 inOrgTx，才能把拒絕轉成 401、403 的回應。
 */
export async function loadRegistrationDetail(id: string): Promise<RegistrationDetailLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    return await withTx(toDbContext(rc), async (tx): Promise<RegistrationDetailLoad> => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'registration.read', { type: 'property', id });
      const registration = await getRegistration(tx, id);
      if (!registration) {
        // 申請以外的階段：自己的物件導到物件詳情，其餘（別人的、不存在的）一律找不到
        return (await getProperty(tx, id)) ? { kind: 'property' } : { kind: 'not_found' };
      }
      const ownership = await getPropertyOwnership(tx, id, rc.partyId);
      if (!ownership) return { kind: 'not_found' };
      return { kind: 'ok', registration: { ...registration, ownership } };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
