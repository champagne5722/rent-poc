// 屋主自租 9 件事、33 個例子的清單（#1767、PR 1779 審查必改 1–3）：
// 例子正本來源：範圍 9 件列在公開議題 #1767、33 例對照表在 PR #1779，各功能規格票見 docs/agents/feature-list.json（F01：#217/#198/#1478、F05：#201/#271/#216/#1554、F17：#561）；屋主第一版的結構化需求清單（capabilities.json）不在本倉庫內。
// 單一正本，寫明每個例子必須有哪些檢查都通過，才算「通過」。
// 缺任何一個檢查、中途停掉、畫面失敗改用 API 接續、用 API 代替或簽署是模擬的，都不能判通過。
// 沒有人掛上的檢查，或走查程式裡出現清單外的檢查／例子，都會讓靜態測試變紅（workflows-demo-walkthrough.test.mjs）。

/** @type {Array<{ id: string, item: string, checks: Array<{ id: string, label: string }> }>} */
export const SELF_RENTAL_EXAMPLES = [
  {
    id: 'F01-C01-E01',
    item: '登錄申請',
    checks: [
      { id: 'rules-reg-pending', label: '登錄申請清單有這間且狀態為待交謄本' },
      { id: 'rules-reg-not-in-assets', label: '還沒成立時不動產清單沒有這間' },
    ],
  },
  {
    id: 'F01-C01-E02',
    item: '登錄申請',
    checks: [
      { id: 'rules-reg-missing-bno', label: '沒填建號送不出去且寫明建號必填' },
    ],
  },
  {
    id: 'F01-C01-E03',
    item: '登錄申請',
    checks: [
      { id: 'rules-other-reg-shared-bno', label: '另一位屋主先填同一個建號' },
      { id: 'rules-established-shared-bno', label: '核對通過者成立、另一位仍是待交謄本' },
    ],
  },
  {
    id: 'F01-C01-E04',
    item: '登錄申請',
    checks: [
      { id: 'rules-reg-no-type-rent', label: '登錄頁不問型態與預設租金且登錄完問現在誰在用' },
    ],
  },
  {
    id: 'F01-C02-E01',
    item: '上傳謄本',
    checks: [
      { id: 'rules-transcript-submit', label: '送出謄本' },
      { id: 'rules-transcript-in-review', label: '送出後為平台核對中且不能再送或改建號' },
    ],
  },
  {
    id: 'F01-C02-E02',
    item: '上傳謄本',
    checks: [
      { id: 'rules-consent-required', label: '沒同意個資告知不能選檔也不能送出' },
    ],
  },
  {
    id: 'F01-C02-E03',
    item: '上傳謄本',
    checks: [
      { id: 'rules-trust-missing-field', label: '勾信託登記四項少填一項送不出去並指出缺項' },
    ],
  },
  {
    id: 'F01-C03-E01',
    item: '核對結果',
    checks: [
      { id: 'main-desk-approve', label: '營運者在審核台畫面判定通過' },
      { id: 'main-established-notice', label: '屋主收到物件已成立通知並移到不動產清單' },
      { id: 'rules-established-shared-bno', label: '核對通過後成立在交謄本屋主名下' },
    ],
  },
  {
    id: 'F01-C03-E02',
    item: '核對結果',
    checks: [
      { id: 'rules-mismatch-message', label: '建號不符顯示固定訊息' },
      { id: 'rules-resubmit-building-no', label: '屋主修正建號重送回到平台核對中' },
    ],
  },
  {
    id: 'F01-C03-E03',
    item: '核對結果',
    checks: [
      { id: 'rules-review-timeout', label: '收件 1 個工作日沒有結論的核對逾時' },
    ],
  },
  {
    id: 'F01-C04-E01',
    item: '加單位',
    checks: [
      { id: 'rules-add-units', label: '新增分租單位 301 得 0001、302 得 0002' },
    ],
  },
  {
    id: 'F01-C04-E02',
    item: '加單位',
    checks: [
      { id: 'rules-unit-blocked-unverified', label: '還沒核對通過不能新增分租單位' },
      { id: 'rules-unit-blocked-archived', label: '封存後不能新增分租單位' },
    ],
  },
  {
    id: 'F01-C04-E03',
    item: '加單位',
    checks: [
      { id: 'rules-unit-during-lease', label: '整戶租約未到期時先提醒、按仍要新增才建立' },
    ],
  },
  {
    id: 'F05-C01-E01',
    item: '開案件填草稿',
    checks: [
      { id: 'rules-movable-register', label: '登記房子裡的設備' },
      { id: 'rules-create-draft-from-asset', label: '從核對過的房子建立租賃案件進入草稿' },
      { id: 'rules-draft-prefilled', label: '草稿帶入地址、預設租金、押金與設備' },
    ],
  },
  {
    id: 'F05-C01-E02',
    item: '開案件填草稿',
    checks: [
      { id: 'main-draft-from-inquiry', label: '屋主從詢問詳情按擬約建立草稿' },
      { id: 'main-inquiry-already-drafted', label: '詢問變已擬約且不能再擬第二次' },
      { id: 'main-draft-prefill-name-email', label: '草稿帶入詢問人的姓名與 Email' },
      { id: 'main-draft-prefill-phone', label: '草稿帶入詢問人的手機' },
    ],
  },
  {
    id: 'F05-C01-E03',
    item: '開案件填草稿',
    checks: [
      { id: 'rules-legal-limits', label: '押金超二個月與租期少於 30 天同時列出缺項且不能送簽' },
    ],
  },
  {
    id: 'F05-C02-E01',
    item: '審閱期',
    checks: [
      { id: 'main-review-3days-blocked', label: '交付日 3 天前審閱期未滿不能送簽' },
      { id: 'main-review-4days-recorded', label: '記錄交付日 4 天前' },
      { id: 'main-review-4days-sendable', label: '滿 3 日無缺項且文件頁看得到送簽按鈕' },
    ],
  },
  {
    id: 'F05-C02-E02',
    item: '審閱期',
    checks: [
      { id: 'rules-no-delivery-blocked', label: '沒記交付日不能送簽且交付日填明天存不進去' },
    ],
  },
  {
    id: 'F05-C02-E03',
    item: '審閱期',
    checks: [
      { id: 'rules-delivery-cleared-on-edit', label: '記過交付日後改內容會清空且不能填改動日以前' },
    ],
  },
  {
    id: 'F05-C02-E04',
    item: '審閱期',
    checks: [
      { id: 'main-review-4days-recorded', label: '主線記錄交付日' },
      { id: 'main-review-4days-sendable', label: '主線儲存回到文件頁' },
      { id: 'rules-redelivery-record', label: '重新記錄交付日' },
      { id: 'rules-redelivery-earliest-date', label: '文件頁寫明照新交付日算出的最早可簽日' },
    ],
  },
  {
    id: 'F05-C03-E01',
    item: '送簽',
    checks: [
      { id: 'main-send-open', label: '文件頁按送簽開確認視窗' },
      { id: 'main-send-confirm', label: '按確認送簽進入簽署中' },
      { id: 'main-signing-order', label: '送出後等承租人先簽再輪屋主' },
      { id: 'main-sign-link-entry', label: '送簽後文件頁看得到取得簽署連結入口' },
      { id: 'main-sign-complete', label: '兩位簽署人完成簽署' },
      { id: 'main-case-active', label: '雙方簽完後案件頁顯示生效中' },
    ],
  },
  {
    id: 'F05-C03-E02',
    item: '送簽',
    checks: [
      { id: 'rules-paper-send', label: '草稿改選紙本簽署並送簽' },
      { id: 'rules-paper-upload', label: '三項聲明勾齊上傳掃描檔 PDF' },
      { id: 'rules-paper-confirm-link', label: '取得承租人 7 天確認連結' },
      { id: 'rules-paper-tenant-confirm', label: '承租人未登入開啟連結確認' },
      { id: 'rules-paper-completed', label: '屋主側合約顯示已完成' },
    ],
  },
  {
    id: 'F05-C03-E03',
    item: '送簽',
    checks: [
      { id: 'rules-all-blockers-listed', label: '缺租金與承租人姓名時一次列出全部缺項且無送簽按鈕' },
      { id: 'rules-unverified-blocker', label: '缺項同時列出房子沒核對' },
    ],
  },
  {
    id: 'F05-C03-E04',
    item: '送簽',
    checks: [
      { id: 'rules-paper-early-warning', label: '紙本簽署日早於可簽日仍可上傳且警示最早可簽日' },
    ],
  },
  {
    id: 'F17-C01-E01',
    item: '刊登與下架',
    checks: [
      { id: 'main-publish-listing', label: '屋主在畫面建立並發布刊登' },
      { id: 'main-public-listing', label: '前台搜得到且寫租金押金、地址只到路段' },
    ],
  },
  {
    id: 'F17-C01-E02',
    item: '刊登與下架',
    checks: [
      { id: 'rules-listing-guard', label: '押金超二個月與禁用詞存不進去且重整未存檔' },
    ],
  },
  {
    id: 'F17-C01-E03',
    item: '刊登與下架',
    checks: [
      { id: 'main-unlist-listing', label: '屋主在刊登區按下架並確認' },
      { id: 'main-unlisted-not-found', label: '下架後前台搜不到且舊網址與不存在網址一致' },
    ],
  },
  {
    id: 'F17-C01-E04',
    item: '刊登與下架',
    checks: [
      { id: 'rules-photo-limit-10', label: '刊登照片第 11 張傳不上去' },
      { id: 'rules-photo-privacy', label: '前台照片沒有拍攝地點、手機型號與原檔名' },
    ],
  },
  {
    id: 'F17-C01-E05',
    item: '刊登與下架',
    checks: [
      { id: 'rules-listing-four-specs', label: '租屋頁寫出面積、屋齡、樓層別、法定用途四項' },
    ],
  },
  {
    id: 'F17-C02-E01',
    item: '詢問與看屋時間',
    checks: [
      { id: 'main-inquiry-submit', label: '承租人在前台表單送出詢問' },
      { id: 'main-inquiry-arrived', label: '屋主收到通知、詢問清單與詳情有資料' },
      { id: 'main-inquiry-status-new', label: '剛收到的詢問狀態寫新詢問' },
    ],
  },
  {
    id: 'F17-C02-E02',
    item: '詢問與看屋時間',
    checks: [
      { id: 'main-viewing-record', label: '詢問詳情記看屋時間並送出' },
      { id: 'main-viewing-saved', label: '狀態變已聯絡且清單與詳情顯示看屋時間與地點' },
      { id: 'main-viewing-email', label: '承租人真的收到寫著看屋時間與地點的信' },
    ],
  },
  {
    id: 'F17-C02-E03',
    item: '詢問與看屋時間',
    checks: [
      { id: 'rules-viewing-guard', label: '過去時間、空白地點、超 200 字存不進去且狀態不變' },
    ],
  },
  {
    id: 'F17-C02-E04',
    item: '詢問與看屋時間',
    checks: [
      { id: 'rules-inquiry-90days-delete', label: '刊登下架 90 天後刪除詢問人聯絡資料' },
    ],
  },
];
