import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { demoDataEnabled } from '../demo-seed/enabled';
import type { SpecDate } from '../demo-seed/mock-data/dates';
import { withTx } from '../pg/database';
import { toDbContext } from '../request-context';
import { taipeiDateOf } from '../review-period';
import { loadCaseListRows } from './db-rows';
import { demoRowsForEmail, mergeDemoRows } from './merge';
import type { CaseListRow } from './row';

// 新版案件列表的資料載入（#911）。列表頁在 server component 呼叫它。
// 資料庫的案件由讀取政策決定看得到哪些；資料庫還沒有的示範案件（第二批）由示範資料補上，只補登入者是示範帳號的情況。

export type CaseListNextLoad =
  | { kind: 'ok'; rows: CaseListRow[]; /** 補進來的示範列數。0 是全部來自資料庫。 */ demoCount: number; email: string | null }
  // 不是組織身分，或身分沒有列出案件的權限
  | { kind: 'forbidden' };

/** 沒登入時丟 Unauthenticated，由頁面導向登入。 */
export async function loadCaseListNext(now: Date = new Date()): Promise<CaseListNextLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  try {
    const { rows, email } = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'case.list', { type: 'org' });
      const found = await tx.query<{ email: string | null }>('SELECT email FROM control.parties WHERE id = $1', [rc.partyId]);
      return { rows: await loadCaseListRows(tx, now), email: found.rows[0]?.email ?? null };
    });
    // 示範資料只在示範與測試環境補進來（#955）；其他環境列表只有資料庫的案件
    const merged = demoDataEnabled() ? mergeDemoRows(rows, demoRowsForEmail(email, taipeiDateOf(now) as SpecDate)) : { rows, demoCount: 0 };
    return { kind: 'ok', rows: merged.rows, demoCount: merged.demoCount, email };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'forbidden' };
    throw error;
  }
}
