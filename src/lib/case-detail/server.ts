import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import { toDbContext } from '../request-context';
import { readCaseDetail } from './load';
import type { CaseDetailView } from './view';

// 新版案件詳情在 server component 的載入入口（#913）。登入與授權和舊版詳情（case-detail-load.ts）相同：
// 沒登入時丟 Unauthenticated，由頁面導向登入；格式錯誤的編號、不存在的案件、沒有權限，對外同一個「找不到」。

export type CaseDetailNextLoad = { kind: 'ok'; detail: CaseDetailView } | { kind: 'not_found' } | { kind: 'forbidden' };

export async function loadCaseDetailNext(id: string, now: Date = new Date()): Promise<CaseDetailNextLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  try {
    const detail = await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      await authorize(tx, 'case.read_summary', { type: 'case', id });
      return readCaseDetail(tx, { caseId: id, now });
    });
    return detail ? { kind: 'ok', detail } : { kind: 'not_found' };
  } catch (error) {
    if (error instanceof Forbidden) return { kind: 'not_found' };
    throw error;
  }
}
