import { authorize, bindAccessContext, checkAccess, Forbidden } from './authorize';
import { requestContext } from './current-request-context';
import { withTx } from './pg/database';
import { toDbContext } from './request-context';

// 登錄物件的權限判斷（#273、#288）。入口與頁面都用登錄物件的寫入權限（property.manage），與 POST /api/properties 相同。
// 只有 property.read 的唯讀成員看不到入口，也不能開 /properties/new。
// 這一頁不需要任何資料，所以不載入物件列表與設備詞彙庫。

export type PropertyRegisterAccess = { kind: 'ok' } | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。只給 server component 用。 */
export async function loadPropertyRegisterAccess(): Promise<PropertyRegisterAccess> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.manage', { type: 'org' });
      return { kind: 'ok' as const };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}

/**
 * 目前身分能不能登錄物件，給畫面決定要不要顯示「登錄物件」入口（資產總覽）。
 * 不是組織身分時是 false。沒登入時丟 Unauthenticated。只給 server component 用。
 */
export async function loadCanRegisterProperty(): Promise<boolean> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return false;
  return withTx(toDbContext(rc), async (tx) => {
    bindAccessContext(tx, rc);
    return (await checkAccess(tx, 'property.manage', { type: 'org' })).allowed;
  });
}
