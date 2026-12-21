import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { toDbContext } from '../request-context';
import { loadCaseListRows } from './db-rows';
import type { CaseListRow } from './row';

// 新版案件列表的資料載入（#911）。列表頁在 server component 呼叫它。
// 資料只來自資料庫，看得到哪些案件由讀取政策決定（#987）。示範站的案件也在資料庫裡，列表不併入示範列。

export type CaseListNextLoad =
  | { kind: 'ok'; rows: CaseListRow[] }
  // 不是組織身分，或身分沒有列出案件的權限
  | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。 */
export async function loadCaseListNext(now: Date = new Date()): Promise<CaseListNextLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    const rows = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'case.list', { type: 'org' });
      return loadCaseListRows(tx, now);
    });
    return { kind: 'ok', rows };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
