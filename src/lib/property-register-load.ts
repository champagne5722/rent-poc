import { authorize, bindAccessContext, Forbidden } from './authorize';
import { requestContext } from './current-request-context';
import { withTx } from './pg/database';
import { toDbContext } from './request-context';

// 登錄物件頁（/properties/new，#273）的權限判斷。與物件列表頁首的「登錄物件」按鈕相同：
// 組織身分，而且有查看物件的權限（property.read），列表頁就會顯示那顆按鈕（loadPropertyList）。
// 這一頁不需要任何資料，所以不載入物件列表與設備詞彙庫。送出時的寫入權限仍由 POST /api/properties 檢查。

export type PropertyRegisterAccess = { kind: 'ok' } | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。只給 server component 用。 */
export async function loadPropertyRegisterAccess(): Promise<PropertyRegisterAccess> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.read', { type: 'org' });
      return { kind: 'ok' as const };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
