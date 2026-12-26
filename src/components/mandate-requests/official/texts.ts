// 屋主申請連結頁（/request/[code]）官方版畫面的固定文字（#1538）。不含元件或樣式。
// 文字與換畫面之前相同。含法律效果或隱私的文字在 src/lib/mandate-requests/owner-flow-texts.ts 與 principal-notice.ts，與舊的後台元件共用。

export const PRACTICE_LABELS = {
  name: '業者名稱',
  taxId: '統編',
  kinds: '已驗證的業別',
  kind: '申請的種類',
} as const;

export const REQUEST_LABELS = {
  practice: '業者',
  taxId: '統編',
  kinds: '已驗證的業別',
  kind: '申請的種類',
  submitted: '送出時間',
  withdrawn: '收回時間',
  accepted: '接受時間',
  declined: '未接受時間',
  ended: '結束時間',
  deadline: '業者回覆的期限',
  units: '租賃單位',
} as const;

export const LINK_TEXT = {
  loginIntro: '業者提供了這個連結。登入後，你能確認申請內容，並選擇要交出的租賃單位。',
  loginButton: '登入並繼續',
  loginHint: '用 email 收驗證碼登入。第一次使用的人，登入後會建立屋主帳號。',
  logoutOther: '登出，改用屋主帳號',
  needsNameIntro: '你已用 email 驗證登入。第一次使用，請先建立屋主帳號，再確認這份申請。',
  ownerNameLabel: '屋主名稱',
  ownerNameRequired: '請填屋主名稱',
  ownerNameHint: '填你的姓名，或持有物件的名稱。',
  createAccount: '建立屋主帳號並繼續',
  chooseIdentity: '前往選擇身分',
  opening: '正在開啟申請',
  detailLink: '查看申請詳情',
} as const;

export const SECTION_TEXT = {
  steps: '申請的步驟',
  content: '申請內容',
  draft: '業者代填的物件資料',
  units: '選擇要交出的租賃單位',
  unitGroup: '租賃單位',
  transcript: '謄本',
} as const;

export const STEP_STATE_TEXT = {
  finish: '已完成',
  process: '進行中',
  wait: '尚未開始',
  error: '需要處理',
} as const;

export const FLOW_TEXT = {
  draftConfirmed: '已確認，登錄申請已建立在你的帳號',
  draftExisting: '你已登錄過同一個建號，已使用既有的物件。',
  hasTranscript: '業者代傳了這個物件的謄本。你同意後，平台才把謄本轉成你的謄本送核對。你不同意時，仍能確認資料，核對時要自己上傳謄本。',
  noTranscript: '業者沒有代傳謄本。你仍能先決定是否同意，之後上傳謄本時會用到。你不同意時，仍能確認資料。',
  agreeDraft: '同意並確認資料',
  declineDraft: '不同意，仍確認資料',
  unitsLoading: '載入中',
  unitsWaitingDraft: '你還沒有登錄的租賃單位。確認上面的代填資料後，登錄申請會出現在這裡。',
  unitsNone: '你還沒有登錄的租賃單位。請先登錄物件，再回到這份申請。',
  toProperties: '前往物件列表',
  toRegistration: '前往登錄申請',
  waitingDraftWarning: '你還沒確認業者代填的資料。直接送出時，代填的資料會被刪除，不會登錄。',
  submit: '送出申請',
  withdrawHint: '業者接受前，你能收回申請。',
  withdraw: '收回申請',
  withdrawTitle: '收回這份申請？',
  withdrawBody: '收回後，業者會收到通知。這份申請不能恢復，需要時請向業者索取新的連結。',
  end: '結束申請',
  endTitle: '結束這份申請？',
  keepRequest: '先不要',
} as const;

export const TRANSCRIPT_TEXT = {
  loadFailed: '謄本的狀態讀取失敗。請重新整理頁面。',
  loading: '正在讀取謄本的狀態',
  panelTitle: '出租權源文件',
  consentTitle: '個資告知',
  uploadTitle: '上傳謄本',
  resubmitTitle: '修正後重新送出',
  agree: '同意並繼續',
  object: '不同意',
  objected: '你選了不同意，所以不能上傳謄本。想上傳時，請再按「同意並繼續」。',
  consentNeeded: '同意個資告知後，才能上傳謄本。',
  fileLabel: '謄本檔案',
  fileHintPrefix: '上傳第二類謄本。',
  claimedOwnerLabel: '你主張的所有權人',
  claimedOwnerHint: '填物件的所有權人姓名。平台會與謄本上的登記名義人比對。',
  acquiredAtLabel: '謄本取得時間',
  hasTrustLabel: '謄本顯示信託登記',
  trustIntro: '謄本顯示信託登記時，必須補上下列四項資料。',
  submit: '送出謄本',
  resubmit: '重新送出謄本',
  failedTitle: '文件核對未通過',
  failedHint: '請依訊息修正，再重新送出謄本。',
  verifiedTitle: '已核對',
  awaitingHint: '平台核對完成後，會用站內通知告訴你結果。',
  noKey: '這個物件還沒有建號。請先補建號，再上傳謄本。',
  noKeyRegistration: '這份登錄申請還沒有建號。請先補建號，再上傳謄本。',
  summaryOwner: '你主張的所有權人',
  summaryAcquired: '謄本取得時間',
  summaryFile: '謄本檔案',
  summarySubmitted: '送出時間',
  summaryChecked: '核對時間',
  summaryHolder: '謄本登記名義人（已遮罩）',
} as const;
