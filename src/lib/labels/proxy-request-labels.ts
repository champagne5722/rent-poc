// 代辦申請業者端畫面的固定文字（MIL-258 畫面段甲）。畫面與測試都從這裡取字，改一處全站一致。
// 用詞照 GLOSSARY.md：代辦申請、屋主。確認連結由業者在系統外交給屋主，平台不寄信。
// 階段的名稱與核對未通過的下一步在 src/lib/proxy-requests/stage.ts，這裡不重寫。
// 畫面不得顯示或暗示屋主有沒有開過連結、有沒有否認、核對未通過的原因（ADR-0033）。每句 40 字以內。

import { NAV_LABEL, backTo } from '@/lib/nav/labels';

export const PROXY_REQUEST_TEXT = {
  // 申請列表
  listCreateButton: '替屋主建立代辦申請',
  proxyTag: '代辦申請',
  ownerNameInList: (name: string) => `屋主：${name}`,
  viewButton: '查看',
  viewProxyAria: (name: string) => `查看${name}的代辦申請`,

  // 建立頁
  newTitle: '替屋主建立代辦申請',
  backToList: backTo(NAV_LABEL.requests),
  newIntro: '屋主不上線時，由你代填物件資料、代傳謄本。完成後，把確認連結交給屋主。屋主確認一次，申請才往下走。',
  noKindsDescription: '貴公司還沒有通過驗證的代管業或包租業，不能建立代辦申請。請先完成業別的核對。',
  noKindsAction: '前往執業主體',
  kindSectionTitle: '申請的種類',
  ownerSectionTitle: '屋主',
  ownerSectionDescription: '只收屋主的姓名。不收屋主的 email 與電話。',
  ownerNameLabel: '屋主姓名',
  ownerNamePlaceholder: '例：王小明',
  ownerNameRequired: '請輸入屋主姓名',
  ownerNameTooLong: '屋主姓名不得超過 100 字。請縮短後再送出',
  propertySectionTitle: '物件資料',
  propertySectionDescription: '屋主確認後，這些資料才算登錄。確認前不佔建號。',
  transcriptSectionTitle: '代傳謄本',
  transcriptSectionDescription: '謄本必須傳完，才會產生確認連結。業者代傳不代表屋主同意個資告知。屋主確認後，平台才把謄本轉成屋主的謄本送核對。',
  submitButton: '建立代辦申請',
  fieldsInvalid: '欄位有誤，請修正後再按一次',
  createFailed: '建立代辦申請失敗',
  retryHint: '請檢查欄位後再按一次。',
  networkError: '網路發生問題。請檢查連線後再按一次。',

  // 謄本沒有傳成
  transcriptFailedTitle: '代辦申請已建立，謄本沒有傳成',
  transcriptFailedDescription: (reason: string) => `${reason.replace(/[。.]+$/, '')}。謄本傳完才會產生確認連結。請在下方重傳。`,
  transcriptRetryTitle: '重傳謄本',
  transcriptRetryButton: '傳送謄本',
  transcriptUploadFailed: '謄本上傳失敗',
  transcriptMissingFile: '沒有選擇謄本檔案',

  // 確認連結（只顯示這一次）
  linkSectionTitle: '給屋主的確認連結',
  linkSectionDescription: '屋主用手機打開連結，讀完個資告知後確認一次。',
  linkOnceTitle: '這個連結只顯示這一次',
  linkOnceDescription: '離開這一頁後看不到舊連結，只能重發。平台不寄信，請自己把連結交給屋主。',
  linkInputLabel: '確認連結',
  copyButton: '複製連結',
  copied: '已複製連結',
  copyFailed: '這個瀏覽器不能自動複製。請選取連結文字後自己複製。',
  linkValidUntil: (formatted: string) => `連結有效到 ${formatted}，之後失效。`,
  createdDone: '代辦申請已建立',
  viewProgress: '查看進度',
  createAnother: '再建立一個',

  // 進度頁
  detailTitle: '代辦申請',
  detailTitleOf: (ownerName: string) => `代辦申請：${ownerName}`,
  infoSectionTitle: '申請資訊',
  infoKind: '申請的種類',
  infoOwner: '屋主姓名',
  infoCreated: '建立時間',
  infoLinkUntil: '連結有效到',
  infoTranscript: '代傳的謄本',
  transcriptDone: '已代傳',
  transcriptNone: '還沒代傳',
  linkRevokedNote: '連結已作廢',
  transcriptSectionTitleDetail: '代傳謄本',
  transcriptUploaded: '謄本已傳完。請重發確認連結，取得給屋主的連結。',
  linkActionsTitle: '確認連結',
  linkActionsDescription: '平台沒有保存連結本身，看不到舊連結。手上沒有連結時，請重發。',
  reissueButton: '重發連結',
  revokeButton: '作廢連結',
  openRequestButton: '前往申請詳情',
  recreateButton: '重新建立代辦申請',

  // 作廢與重發的確認視窗
  revokeDialogTitle: '作廢這個確認連結？',
  revokeDialogBody: '作廢後，已交給屋主的連結立刻失效。要讓屋主確認，必須重發連結。',
  revokeDialogSubmit: '作廢連結',
  reissueDialogTitle: '重發確認連結？',
  reissueDialogBody: '重發後，舊連結立刻失效。新連結只顯示一次。',
  reissueDialogSubmit: '重發連結',
  dialogCancel: '先不要',

  // 請屋主補填戶籍地址、通訊地址與聯絡電話（MIL-265）。屋主確認時沒填的舊申請用這個出口。
  infoOwnerContact: '屋主聯絡資料',
  ownerContactFilled: '屋主已填寫',
  ownerContactMissing: '屋主還沒填寫',
  ownerContactClosed: '屋主沒有填寫，申請已結束或合約已送出',
  contactSectionDescription: '委託管理合約必須記載屋主的戶籍地址、通訊地址與聯絡電話。這三項只由屋主自己填，業者不能代填。',
  contactButton: '請屋主補填',
  contactDialogTitle: '請屋主補填聯絡資料？',
  contactDialogBody: '產生補填連結後，自己把連結交給屋主。屋主只填三項，不用重新確認。再產生一次，舊的補填連結立刻失效。新連結只顯示一次。',
  contactDialogSubmit: '產生補填連結',
  contactLinkSectionTitle: '補填連結',
  contactLinkSectionDescription: '屋主打開連結，只填戶籍地址、通訊地址與聯絡電話。填完後連結立刻失效。平台不寄信，請自己把連結交給屋主。',
  contactListLink: '屋主聯絡資料',
  contactListLinkAria: (ownerName: string) => `查看代辦申請「${ownerName}」的屋主聯絡資料`,
  revoked: '連結已作廢',
  actionFailed: '操作失敗，請稍後再試',

  // 下一步
  ownerPractice: '業者',
  ownerPlatform: '平台',
  nextAwaitingHeadline: '把確認連結交給屋主',
  nextAwaitingDetail: '屋主確認後，申請才往下走。',
  nextNoTranscriptHeadline: '代傳謄本',
  nextNoTranscriptDetail: '謄本傳完，才會產生有效的確認連結。',
  nextRevokedHeadline: '重發確認連結',
  nextRevokedDetail: '連結已作廢。要讓屋主確認，請重發連結。',
  nextCheckingHeadline: '等平台核對',
  nextCheckingDetail: '屋主已確認。核對通過後，系統會替屋主送出申請。不需要你處理。',
  nextCheckFailedHeadline: '重新建立代辦申請',
  nextSubmittedHeadline: '到申請詳情處理',
  nextSubmittedDetail: '申請已送出。接受或不接受，請在申請詳情操作。',
  nextExpiredHeadline: '重新建立代辦申請',
  nextExpiredDetail: '連結已失效，代填的資料與謄本已清除。',
} as const;
