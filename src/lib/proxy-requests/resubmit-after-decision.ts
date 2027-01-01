import { withTx } from '../pg/database';
import { unattendedOrg } from '../pg/with-tx';
import { listReadyProxyRequestIds, resubmitProxyRequest } from './resubmit';

// 核對讓物件成立之後，立刻補送代辦申請（MIL-261）。
//
// 背景：補送排程（jobs/timers/proxy-resubmit.ts）每日 00:10 才掃描，業者最晚要等一天才看到「已送出」。
// 平台營運者的決定讓物件成立時，route 在決定的交易提交之後呼叫這個函式，對屋主組織補送一次。排程保留，作為保底。
//
// 規則：
// 1. 沿用 listReadyProxyRequestIds 與 resubmitProxyRequest，不重寫條件。交易脈絡與排程相同：{ kind: 'org', orgId }，沒有成員身分。
//    資料庫函式 registry.proxy_requests_ready_to_submit 限定這種脈絡，這裡不放寬它。
// 2. 屋主組織不是代辦帳號時，掃描回空陣列，什麼都不做。
// 3. 永遠不丟例外。任何失敗只記 log（申請 ID 與錯誤文字，不含個資），決定的回應不受影響，隔天的排程會再試。
// 4. 冪等靠送出函式：它先對申請取 FOR UPDATE，送出後申請不再是待屋主確認。立刻補送與排程補送同時或先後執行，
//    第二個一律回 not_ready，什麼都不寫。立刻補送不寫 control.timer_fires，所以不會讓當日的排程鍵被佔用。
// 5. 送出成功回 afterCommit（刪業者代傳的謄本原檔），在補送的交易提交之後呼叫，與排程相同。

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 對這個組織補送一次。呼叫端在決定的交易提交之後呼叫。不丟例外。 */
export async function resubmitProxyRequestsAfterDecision(orgId: string): Promise<void> {
  try {
    const ids = await withTx(unattendedOrg(orgId), (tx) => listReadyProxyRequestIds(tx, new Date()));
    for (const id of ids) {
      try {
        // 每份申請一個交易：一份失敗不影響其他份，與排程相同
        const result = await withTx(unattendedOrg(orgId), (tx) => resubmitProxyRequest(tx, id, new Date()));
        if (result.kind !== 'submitted') continue;
        try {
          await result.afterCommit();
        } catch (e) {
          console.error(`[proxy-resubmit] 立刻補送 ${id} 的提交後收尾失敗：${errorMessage(e)}`);
        }
      } catch (e) {
        console.error(`[proxy-resubmit] 立刻補送 ${id} 失敗，等排程再試：${errorMessage(e)}`);
      }
    }
  } catch (e) {
    console.error(`[proxy-resubmit] 立刻補送的掃描失敗，等排程再試：${errorMessage(e)}`);
  }
}
