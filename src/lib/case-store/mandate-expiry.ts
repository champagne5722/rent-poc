import type { OrgTx } from '../pg/with-tx';
import { dispatch, type DispatchOptions } from './dispatch';
import type { DispatchResult } from './types';

// 委託到期的轉移入口，由計時器呼叫（MIL-212 資料段二，ADR-0016 決議 18，票面第 21 條）。
// 計時器 `mandate_expiry`（src/lib/jobs/timers/mandate-expiry.ts）掃出到期的委託管理案件，對每一個呼叫這裡。
//
// 到期日的判斷在案件模組的純函式：期限最後一天含，隔天起屆滿。案件不在 active、期限未定或還沒到期時，
// 案件拒絕輸入，`dispatch()` 寫 `input_rejected` 事件並回 `{ ok: false }`，這裡不再多做事。
// 轉成 `expired` 時，`dispatch()` 在同一個交易處理收尾：關閉受託人在連結案件的成員有效期、通知屋主（`mandate-end.ts`）。
// 呼叫端用 `options.now` 傳處理當下的時間，函式內不讀時鐘。

export async function expireMandateCase(tx: OrgTx, caseId: string, options: DispatchOptions = {}): Promise<DispatchResult> {
  return dispatch(tx, caseId, { type: 'mandate_expired' }, options);
}
