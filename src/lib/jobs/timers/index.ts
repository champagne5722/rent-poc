import { inquiryContactPurgeTimer } from './inquiry-contact-purge';
import { inspectionRemindersTimer } from './inspection-reminders';
import { mandateExpiryTimer } from './mandate-expiry';
import { masterLeaseExpiryTimer } from './master-lease-expiry';
import { proxyResubmitTimer } from './proxy-resubmit';
import { createTimerRegistry } from './registry';
import { renewalSettlementTimer } from './renewal-settlement';
import { subleaseOwnerNoticeRemindersTimer } from './sublease-owner-notice-reminders';
import { terminationNoticeAdvanceTimer } from './termination-notice-advance';

// 正式環境的計時器註冊處。scan-timers 只執行這裡註冊的計時器。
//
// 各線在自己的票裡，把計時器寫成一個檔案（實作 OrgTimer 或 GlobalTimer，介面與規則見 ./registry.ts），
// 然後在下面加一行 timerRegistry.register(...)。名稱全系統唯一，重複會在載入時丟錯。
//
//   C 線 MIL-112：6 條計時器（計時器表在 Linear MIL-100 的 Further Notes）。
//                 純函式決策已在 src/lib/registry-rules/timers.ts，scan 載入事實後呼叫它，把決策轉成 TimerFire。
//   E 線 MIL-129、130、136；F 線 MIL-107。
//
// A 線（MIL-86）不註冊任何計時器，只用測試用的計時器驗證機制（scan-timers.test.ts）。
export const timerRegistry = createTimerRegistry();

// E 線 MIL-136：點交提醒。承租人沒確認、催告的所定期限已到，提醒主辦組織。
timerRegistry.register(inspectionRemindersTimer);

// C 線 MIL-212 資料段二：委託到期。
timerRegistry.register(mandateExpiryTimer);

// MIL-211 資料段二甲：包租到期與退租通知主辦組織，轉租簽完後 20 日與 30 日還沒成功通知屋主就提醒主辦組織。
timerRegistry.register(masterLeaseExpiryTimer);
timerRegistry.register(subleaseOwnerNoticeRemindersTimer);

// #1603：終止通知已送達，續約案件的起租日到了就進退租中。
timerRegistry.register(terminationNoticeAdvanceTimer);

// MIL-258 資料段二：代辦申請補送。屋主確認後物件成立，替屋主送出申請。
timerRegistry.register(proxyResubmitTimer);

// #765：未擬約詢問的聯絡資料，刊登下架後 90 天刪除（個資法第 11 條第 3 項）。
timerRegistry.register(inquiryContactPurgeTimer);

// #1557：續約案件的新約起租日到了，結束上一件案件並轉入押金。
timerRegistry.register(renewalSettlementTimer);
