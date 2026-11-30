import type { OrgTx } from '../../pg/with-tx';
import { listReadyProxyRequestIds, resubmitProxyRequest } from '../../proxy-requests/resubmit';
import type { OrgTimer, TimerFire } from './registry';

// 代辦申請的補送（MIL-258 資料段二，ADR-0033，MIL-100 計時器表）。組織層級：scan 與 fire 只看得到該組織的資料。
//
// 屋主確認代辦申請之後，代辦帳號沒有人能登入，也不會回來送出申請。物件經平台營運者核對成立後，
// 由這個計時器在代辦帳號的組織脈絡，替屋主呼叫既有的 submitMandateRequest。
//
// scan：只列出 registry.proxy_requests_ready_to_submit 回的申請。條件全部成立才列：屋主已確認、沒有否認、
//   還沒失效（確認起 30 日）、謄本沒有轉不成、物件已成立。其他組織與其他申請一律零列，所以沒確認的申請永遠不會被送出。
// fire：重新核對條件，再呼叫送出函式。條件已經不成立就什麼都不做。成功時寫稽核事件 request.proxy_submit。
//   業者收到的站內通知由送出函式寫。不寄信，不產生給屋主的通知。
//
// 冪等：主體是申請 ID，事件是 proxy_resubmit，日期是掃描當日。送出成功後申請不再是待屋主確認，之後的掃描不會再列它。
//   租賃單位被佔用時 fire 不丟例外（冪等紀錄留下），當日不再試，隔天自然重試，直到申請失效。
//   丟例外時整個交易回滾，包含冪等紀錄，同一天再掃描會重試。一筆失敗不影響其他筆。

export const PROXY_RESUBMIT_TIMER = 'proxy_resubmit';
export const PROXY_RESUBMIT_EVENT = 'proxy_resubmit';

export const proxyResubmitTimer: OrgTimer = {
  name: PROXY_RESUBMIT_TIMER,
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    const ids = await listReadyProxyRequestIds(tx, new Date());
    return ids.map((id): TimerFire => ({ subjectId: id, event: PROXY_RESUBMIT_EVENT, date: today }));
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void | (() => Promise<void>)> {
    // now 是處理當下的時間：送出函式用它對照失效時間，不用掃描時的日期
    const result = await resubmitProxyRequest(tx, fire.subjectId, new Date());
    // 刪除業者代傳謄本的原檔是外部 I/O，交由 scan-timers 在交易提交之後呼叫
    return result.kind === 'submitted' ? result.afterCommit : undefined;
  },
};
