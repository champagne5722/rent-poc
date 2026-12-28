import { lessorSignIn } from '../case-ledger/cancel-authority';
import { hasValidMandate } from '../case-store';
import type { CaseRecord } from '../case-store';
import { releasePanelView } from '../mandate-end-view';
import type { OrgTx } from '../pg/with-tx';

// 新版案件詳情的「結束此案件」（#1784）：退租中的代管租賃案件，委託已失效。
// 委託失效後業者不能再做點交，案件走不到結算中，「結束此案件」是退租中唯一的出口；舊版案件頁有，新版漏了。
// 條件和舊版案件頁共用 mandate-end-view 的 releasePanelView，授權與狀態在 POST /api/cases/[id]/release 再判定一次。
// 生效中而委託已失效的案件這裡不放：屋主接手由 #1718 處理。

export interface CaseDetailRelease {
  /** 有 `case.release` 的權限（管理員）。沒有的人只看到說明。 */
  canRelease: boolean;
  /** 出租人全部使用代辦帳號、不能登入。說明要寫由管理員結束，不能請屋主按。 */
  ownerCannotSignIn: boolean;
}

export async function readRelease(tx: OrgTx, record: Pick<CaseRecord, 'id' | 'caseKind' | 'businessType' | 'state'>, canRelease: boolean): Promise<CaseDetailRelease | null> {
  if (record.state !== 'move_out' || record.caseKind !== 'lease' || record.businessType !== 'managed') return null;
  const view = releasePanelView({ caseKind: record.caseKind, businessType: record.businessType, state: record.state, isHost: true, canTerminate: false, canRelease, mandateEnded: !(await hasValidMandate(tx, record.id)) });
  if (view?.mode !== 'host') return null;
  return { canRelease: view.canRelease, ownerCannotSignIn: (await lessorSignIn(tx, record.id)) === 'proxy_only' };
}
