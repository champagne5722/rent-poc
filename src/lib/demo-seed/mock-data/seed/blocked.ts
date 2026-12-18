import { blocked, type SeedCtx } from './ctx';

// 建立順序裡，正式的寫入函式現在還不能讓種子走完的步驟。種子不繞過（不直接寫表），每一步記下做不到的原因，由主控決定補哪個缺口。

const SIGNING =
  '合約送簽的流程在 route 內（src/app/api/contracts/[id]/send/route.ts）：送簽前檢查、PDF、簽署任務都在 route 裡，用 new Date()，沒有可由種子呼叫、能注入時間的函式；簽署服務商的模擬事件也沒有「以指定時間推進」的入口。';

const STEPS: ReadonlyArray<{ key: string; step: string; reason: string }> = [
  { key: 'proxy', step: '代辦申請：RQ-03、RQ-07，RE-14 與案件 M-01', reason: '代辦申請要業者代傳謄本，代傳只有 route（/api/mandate-requests/[id]/transcript），沒有 lib 函式；代辦帳號的組織由確認流程建立。' },
  { key: 'case_links', step: '前提關係：managed_under、sublet_under、brokered_under', reason: '前提關係在建立案件時由平台依「生效中」的委託管理、包租與委託租賃案件帶入；那些案件還沒簽完。' },
  { key: 'case_consents', step: '共有人同意：電子簽署、紙本副流程、法定代理', reason: '法定代理關係與關係人的寫入函式在資料模型的「第二步」，尚未實作；共有人同意的簽署要求走簽署模組。' },
  { key: 'contracts_content', step: '合約內容：租金、押金、租期、委託標的清單、設備附件', reason: `${SIGNING} 內容欄位本身可由 saveDraft 寫入，但各合約類型的必填欄位與送簽前檢查要和送簽一起走。` },
  { key: 'contracts_state', step: '合約狀態：送簽、簽署中、完成、拒簽後複製', reason: SIGNING },
  { key: 'listing_auto_delist', step: '自動下架：租賃案件送簽、委託租賃到期', reason: '要案件走到送簽與到期。' },
  { key: 'handovers', step: '點交：入住與退租、點交確認連結', reason: '點交掛在進行中的案件下；案件還停在草稿。' },
  { key: 'repairs', step: '修繕紀錄：RP-01 到 RP-05', reason: '修繕掛在進行中的租賃案件下；案件還停在草稿。' },
  { key: 'ledger', step: '帳務：應收期別、押金台帳、押金結算與退還證明', reason: '帳務掛在進行中與已結案的租賃案件下；案件還停在草稿。' },
  { key: 'health', step: '資產健康度的訊號：逾期、空置、將到期', reason: '訊號由進行中的租約與應收期別算出，這些資料現在寫不進去。' },
];

export function recordBlockedLayer(ctx: SeedCtx, key: string): void {
  for (const item of STEPS.filter((s) => s.key === key)) blocked(ctx, item.step, item.reason);
}
