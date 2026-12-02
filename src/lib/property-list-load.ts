import { authorize, bindAccessContext, checkAccess, Forbidden } from './authorize';
import { requestContext } from './current-request-context';
import { withTx } from './pg/database';
import { listPropertyGroups, listRegistrations, listVocabulary } from './properties';
import { toDbContext } from './request-context';
import type { EquipmentVocabularyItem, PropertyGroup, Registration } from './types';

// 物件列表的資料載入（MIL-177）。列表頁在 server component 呼叫它，client component 只管篩選與表單。
// 讀的資料與列表頁打的 GET API 相同：依物件分組的列表（GET /api/properties?group=object）、登錄申請列表（GET /api/registrations）與設備詞彙庫。
// 物件分頁只列物件與所有權已變更，登錄申請在另一個分頁（MIL-221）。

export type PropertyListLoad =
  // canRegister：有登錄物件的權限（property.manage）。決定三個「登錄物件」入口要不要顯示（#288）
  | { kind: 'ok'; groups: PropertyGroup[]; registrations: Registration[]; vocabulary: EquipmentVocabularyItem[]; canRegister: boolean }
  // 不是組織身分，或身分沒有查看物件的權限
  | { kind: 'forbidden' };

/**
 * 載入目前組織的物件列表。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 inOrgTx，才能把拒絕轉成 401、403 的回應。
 */
export async function loadPropertyList(): Promise<PropertyListLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'property.read', { type: 'org' });
      const groups = await listPropertyGroups(tx);
      // 申請是另一個動作的資料。沒有查看申請的權限時，申請分頁顯示空狀態，物件分頁照常
      const registrations = (await checkAccess(tx, 'registration.read', { type: 'org' })).allowed ? await listRegistrations(tx) : [];
      const canRegister = (await checkAccess(tx, 'property.manage', { type: 'org' })).allowed;
      return { kind: 'ok' as const, groups, registrations, vocabulary: await listVocabulary(tx), canRegister };
    });
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
