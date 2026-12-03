import type { SigningSubscriber } from '../signing-module/subscriber';

// 共有人同意書的簽署訂閱者（#536，規格 #505 決議 17）。這張票只登記一個空的訂閱者，
// 讓簽署事件對 co_owner_consent 找得到訂閱者。實際行為（同意書狀態、完成與拒簽的處理）由 #545 實作並取代這一份。
//
// 空訂閱者的行為：
//   - exists 回 false。同意簽署要求的表還不存在，所以現在沒有任何標的可以送簽。
//     對應的簽署任務沒有業務實體，簽署事件會被記為「對不到簽署任務」而忽略，不丟例外。
//   - 其他方法都是空操作，不丟例外。
//   - 沒有 beforeSend、prepareOutcome、afterOutcome。共有人不是執業人員，不寫簽章紀錄與簽署失效紀錄。
export function createCoOwnerConsentSubscriber(): SigningSubscriber {
  return {
    label: '共有人同意書',
    exists: async () => false,
    currentStatus: async () => 'draft',
    isCompleted: async () => false,
    onSent: async () => {},
    onOutcome: async () => {},
    voidWithoutTask: async () => {},
    afterCompleted: async () => {},
  };
}
