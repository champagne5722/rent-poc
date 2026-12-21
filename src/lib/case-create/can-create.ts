import { bindAccessContext, checkAccess } from '../authorize';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { toDbContext } from '../request-context';

// 目前身分能不能建立案件（伺服端建立案件的授權是 contract.draft_send，管理員與業務人員可以，唯讀不行）。
// 給畫面決定要不要顯示建立入口，或建立對話框要不要寫出權限不足（#1249）。伺服端建立時仍會再檢查一次。

/** 不是組織身分時是 false。沒登入時丟 Unauthenticated。只給 server component 用。 */
export async function loadCanCreateCase(): Promise<boolean> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return false;
  return withTx(toDbContext(rc), async (tx) => {
    bindAccessContext(tx, rc);
    return (await checkAccess(tx, 'contract.draft_send', { type: 'org' })).allowed;
  });
}
