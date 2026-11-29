// 紙本簽署確認頁的固定文字（MIL-248，spec MIL-207）。文字有版本號，確認時一併記錄。
// 改任何一句文字時，必須同時加一版本號：已記錄的版本號才對得回當時顯示的文字。
// 法律依據：調研 paper-signing-settlement-expiry-law.md 第 1.3 節（個資法第 8、9 條）與第 1.4 節（民法第 115、170 條）。
// 用詞：用「對方已確認」，不用「電子簽署」「已簽署」稱呼確認。不宣稱確認具電子簽章法效力（第 1.4 節）。

/** 個資告知的版本。對方確認或否認前，必須帶上已讀的這個版本。 */
export const PAPER_NOTICE_VERSION = 'paper-notice-v1';

/** 確認文字的版本。確認文字涵蓋「本人簽署」與「承認」兩種情況（民法第 170 條第 1 項）。 */
export const PAPER_STATEMENT_VERSION = 'paper-statement-v1';

/** 業者上傳掃描檔時，三項聲明的版本（MIL-249 使用）。 */
export const PAPER_DECLARATION_VERSION = 'paper-declaration-v1';

/**
 * 確認的文字。固定，不依契約變動。
 * 必須同時涵蓋：契約上的簽名是本人簽署，或本人承認並同意受契約拘束。
 */
export const PAPER_STATEMENT_TEXT = '契約上的簽名是我本人簽署，或我承認並同意受此契約拘束。';

/** 業者上傳掃描檔時必須勾選的三項聲明（MIL-249 使用）。 */
export const PAPER_DECLARATION_TEXTS = [
  '掃描檔含簽章欄與全部附件。',
  '我已向契約的對方告知個人資料的蒐集與使用。',
  '我有權上傳這份契約。',
] as const;

/**
 * 個資告知的全文，每個元素是一段。{業者} 在顯示時換成業者名稱。
 * 涵蓋個資法第 8 條第 1 項第 1 至 5 款：蒐集者名稱、目的、資料類別、利用的期間與對象、當事人的權利與行使方式。
 * 每句 40 字以內。
 */
export const PAPER_NOTICE_PARAGRAPHS = [
  '這份契約由{業者}蒐集你的個人資料。本平台受{業者}委託，依{業者}的指示保存並顯示這份契約。',
  '蒐集的目的是履行{業者}與你之間的契約，以及保存契約的證據。',
  '資料的類別包含姓名、聯絡方式、證件字號、地址與簽名。這些資料都在你和{業者}簽署的契約內。',
  '你在這個頁面按下確認或否認時，本平台另外記錄時間與你的瀏覽器識別字串的雜湊值。本平台不記錄你的 IP 位址。',
  '資料的保存期間至少五年。保存的對象是{業者}與本平台。本平台不為自己的目的使用契約內容。',
  '你可以向{業者}行使下列權利：查詢或請求閱覽、請求製給複製本、請求補充或更正、請求停止蒐集處理或利用、請求刪除。',
  '請直接向{業者}提出。如果你否認這份契約，檔案仍會保留，供{業者}作為爭議的證據，並限制檢視。',
  '這個頁面不蒐集你的身分證字號。',
] as const;

/** 把業者名稱放進告知全文。 */
export function noticeParagraphsFor(practiceName: string): string[] {
  return PAPER_NOTICE_PARAGRAPHS.map((paragraph) => paragraph.replaceAll('{業者}', practiceName));
}

/**
 * 公開入口對所有無效連結的回應：查無此碼、格式錯誤、已過期、已作廢、已有結果、任務已結束。
 * 狀態碼與本文必須逐位元相同，標頭也相同（ADR-0028 決議 1）。
 */
export const PAPER_LINK_INVALID_MESSAGE = '連結無效或已失效，請向業者索取新的連結';

export const PAPER_NOTICE_STALE_MESSAGE = '個資告知已更新，請重新整理頁面並閱讀後再回答';
export const PAPER_STATEMENT_STALE_MESSAGE = '確認文字已更新，請重新整理頁面後再確認';
export const PAPER_BAD_ANSWER_MESSAGE = '請求的內容不正確';
export const PAPER_PROCESSING_FAILED_MESSAGE = '處理時發生錯誤，請稍後再按一次';
