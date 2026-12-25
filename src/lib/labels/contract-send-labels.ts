import { SIGNING_METHOD_TEXT } from './paper-signing-labels';

// 送簽按鈕、確認視窗與「還差哪幾項」的文字（#945）。文件頁、案件詳情與展示站的案件詳情原型用同一份（#1541 從 SendActions.tsx 搬來）。

export const SEND_TEXT = {
  button: '送簽',
  busy: '送簽中…',
  title: (documentName: string) => `送簽「${documentName}」？`,
  warning: '送簽後合約內容不能再修改。要改內容，只能撤回後複製為新草稿，重新送簽。',
  orderHeading: '簽署順序',
  assignedAtSend: '送簽時指派',
  confirm: '確認送簽',
  cancel: '取消',
  blockersHeading: '送簽前還差',
  continueEdit: '繼續編輯',
  methodHeading: SIGNING_METHOD_TEXT.title,
  methodOnline: `${SIGNING_METHOD_TEXT.online}：${SIGNING_METHOD_TEXT.onlineHint}`,
  methodPaper: `${SIGNING_METHOD_TEXT.paper}：${SIGNING_METHOD_TEXT.paperHint}`,
  paperAfter: '送出後，請列印合約，雙方簽章後上傳掃描檔。平台不寄信，確認連結由你交給對方。',
} as const;
