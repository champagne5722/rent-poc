import { blocked, type SeedCtx } from './ctx';

// 正式的寫入函式現在還不能讓種子做完的項目。種子不繞過（不直接寫表），每一項記下做不到的原因，由主控決定補哪個缺口。
// 已經做到的（簽署、生效、到期、終止、共有人同意書、刊登、詢問、帳務台帳與應收期別的開帳、入住點交、押金與租金的入帳確認、主辦組織電話代建的報修）不在這裡。

const STEPS: ReadonlyArray<{ key: string; step: string; reason: string }> = [
  { key: 'proxy', step: '代辦申請：RQ-03、RQ-07，RE-14 與案件 M-01', reason: '代辦申請要業者代傳謄本，代傳只有 route（/api/mandate-requests/[id]/transcript），沒有 lib 函式；代辦帳號的組織由確認流程建立。' },
  { key: 'case_consents', step: '共有人同意：待核對的紙本同意書、法定代理、電子簽署卡住的案件', reason: '法定代理關係與關係人的寫入函式在資料模型的「第二步」，尚未實作；電子簽署的同意（黃○玲）走簽署模組的共有人同意，訂閱者還是空的（signing-module/index.ts 的 co_owner_consent）。已通過的紙本同意書（陳家的委託管理與委託租賃）已建立。' },
  { key: 'disclosure', step: '仲介成交的租約：L-05b、L-05c、L-05d 與不動產說明書', reason: '仲介成交的租約要先完成不動產說明書：上傳與送簽的流程在 route（/api/cases/[id]/documents/property-disclosure），送簽用網站的簽署模組實例（case-documents/property-disclosure.ts 的 sendDisclosure），沒有可由種子帶入時間的函式。L-05c 另外卡在代管與居間兩個前提案件的建立順序。' },
  { key: 'handovers', step: '點交：簽署的點交證明、退租點交的現場確認', reason: '入住點交已做到（seed/move-in.ts）：生效中、退租中、結算中與已結案的租賃與轉租案件，由承租人用點交確認連結確認，規格寫現場確認的（S-05）由業者記錄現場確認，每一步帶規格的回溯日期；仲介成交的 L-05b、L-05c、L-05d 要等不動產說明書（見仲介成交）。退租點交已做到結案或結算中（退租與結案：L-06a、L-06d、S-06a、S-06b），一律是承租人確認加業者記錄點交證明在系統外完成，每一步帶規格的回溯日期；點交證明走簽署的路沒有做，因為簽署服務商沒有承租人端能替他簽；退租點交的現場確認種子沒有走。稽核鏈的事件時間仍是執行種子的當下（稽核函式沒有時間參數）。' },
  { key: 'repairs', step: '修繕紀錄：承租人連結報修、已完成與轉知屋主（RP-01、RP-02、RP-04）', reason: '承租人用報修連結報修走案件成員的交易（承租人身分），轉知屋主要先有承租人的報修，完成要帶完成日與費用的處理過程；沒有可由種子帶入時間的函式。主辦組織電話代建的報修（RP-03、RP-05）由 seed/repairs.ts 用 createRepair 建立。' },
  { key: 'ledger', step: '帳務：代收交付、押金扣抵與退還、簽署的結算單', reason: '押金台帳與應收期別在合約生效時由 openCaseLedger 建立；收款帳戶與入帳確認已由種子呼叫正式函式（seed/receipts.ts）：押金在租期開始日入帳，到執行日為止到期的期別（以資料庫期別的到期日為準）逐期入帳並附證明檔，只留 L-05e 最後一個已到期的期別未入帳；代管案件的押金收進出租人的帳戶，租金收進代管業者的帳戶。入帳的登錄時間一律取資料庫的交易時間（ledger/README），入帳日在到期日前一天。沒有寫入函式的項目：代收交付（鏡像帳只有 funds_handed_over 的事件定義，沒有業務函式）、押金扣抵與退還（鏡像帳只有 deposit_deducted 與 deposit_returned 的事件定義，沒有業務函式）、簽署的結算單（走網站的簽署模組實例）。已結案的案件看得到系統外結算紀錄（退租與結案）；L-06c 由屋主結束此案件，沒有進結算中，所以沒有結算紀錄。' },
  { key: 'health', step: '資產健康度的訊號：逾期、確認當事人卡住；從沒出租也沒刊登的單位的空置', reason: '逾期：資料庫已有未入帳的應收期別（L-05e 最後一個已到期的期別），但資產健康度的推導（asset-list/live-health.ts）還沒有讀逾期的訊號（#1113）；確認當事人卡住，資料庫的健康度推導還沒有這個訊號。空置由結束的租約或公開中刊登的發布日算出（#937），從沒出租也沒刊登的單位（RE-17）在資料庫沒有空置起日的來源。將到期、修繕超過 14 天由資料算出，已有資料。' },
];

export function recordBlockedLayer(ctx: SeedCtx, key: string): void {
  for (const item of STEPS.filter((s) => s.key === key)) blocked(ctx, item.step, item.reason);
}
