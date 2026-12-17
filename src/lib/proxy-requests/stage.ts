// 代辦申請的階段（MIL-258）。業者讀代辦申請時，只看得到這四個值。純函式，沒有 I/O。
// 判定在資料庫函式 registry.proxy_requests_for_practice（migration 0090_proxy_requests），這裡是型別與固定文字。
//
// 不回：屋主有沒有開過連結、有沒有否認、核對未通過的原因、個案的存在。個案處理中一律是 checking。
// 核對未通過時，業者的出口是重新建立一個代辦申請。這一段不做「業者替代辦帳號補件」。
// 舊的代辦申請怎麼收掉：照既有申請的失效。待屋主確認的申請到連結失效時間（7 天）後自動失效。
// 屋主確認後，期限改成確認時間起 30 天（核對與個案不能因連結期限而失效）。到期後代填資料與謄本由
// registry.expire_mandate_requests 清掉。屋主確認後謄本沒有轉成（proxy_forward_failed_at 有值）也算核對未通過，出口相同。

export const PROXY_STAGES = ['awaiting_owner', 'checking', 'check_failed', 'submitted'] as const;
export type ProxyStage = (typeof PROXY_STAGES)[number];

/** 階段的顯示文字。 */
export const PROXY_STAGE_LABEL: Readonly<Record<ProxyStage, string>> = {
  awaiting_owner: '待屋主確認',
  checking: '屋主已確認，平台核對中',
  check_failed: '核對未通過',
  submitted: '已送出',
};

/** 核對未通過時，給業者看的下一步。 */
export const PROXY_CHECK_FAILED_NEXT_STEP = '請重新建立一個代辦申請，並重新交給屋主確認連結';
