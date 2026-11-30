// 紙本簽署確認頁的固定文字（MIL-248，spec MIL-207）。文字有版本號，確認時一併記錄。
// 改任何一句文字時，必須同時加一版本號：已記錄的版本號才對得回當時顯示的文字。
// 法律依據：調研 paper-signing-settlement-expiry-law.md（rent-poc-notes/research/）第 1.3 節（個資法第 8、9 條）與第 1.4 節（民法第 115、170 條）。
// 用詞：用「對方已確認」，不用「電子簽署」「已簽署」稱呼確認。不宣稱確認具電子簽章法效力（第 1.4 節）。
//
// 個資告知的文字必須與系統的行為相符，告知不能寫沒有做到的事（MIL-249）：
// - 確認紀錄只存時間與瀏覽器識別字串的 SHA-256，不存 IP（org.paper_confirmations 沒有 IP 欄位）。
//   但主機的存取紀錄（Cloud Run 的請求紀錄）會有 IP，所以不寫「本平台不記錄你的 IP 位址」，只寫「確認紀錄不含你的 IP 位址」。
// - 掃描檔保留，但系統沒有限制業者檢視的機制（業者端的 admin 與 staff 都能讀），所以告知不寫「限制檢視」。
//   調研第 1.5 節建議「限制檢視」，那是建議的做法，現況沒有做到，做到之前不寫進告知。
// 兩句改過的文字仍是 `paper-notice-v1`：改文字時還沒有任何確認紀錄，已記錄的版本號不會對到舊文字。
// 之後再改任何一句，必須新增版本號。
// MIL-262 資料段二：升到 `paper-notice-v2`。每一版的正文都留在 PAPER_NOTICE_TEXTS，已記錄的版本號查得到當時的文字。
// 版本號必須符合資料庫的檢查 `^[A-Za-z0-9._-]{1,40}$`。

import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from '@/lib/consent/notice-constants';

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

/** 第一版的個資告知全文。已發佈，不得修改。第 6 款（不提供的影響）當時沒有寫，第二版補上。 */
const PAPER_NOTICE_V1_PARAGRAPHS = [
  '這份契約由{業者}蒐集你的個人資料。本平台受{業者}委託，依{業者}的指示保存並顯示這份契約。',
  '蒐集的目的是履行{業者}與你之間的契約，以及保存契約的證據。',
  '資料的類別包含姓名、聯絡方式、證件字號、地址與簽名。這些資料都在你和{業者}簽署的契約內。',
  '你在這個頁面按下確認或否認時，本平台另外記錄時間與你的瀏覽器識別字串的雜湊值。確認紀錄不含你的 IP 位址。',
  '資料的保存期間至少五年。保存的對象是{業者}與本平台。本平台不為自己的目的使用契約內容。',
  '你可以向{業者}行使下列權利：查詢或請求閱覽、請求製給複製本、請求補充或更正、請求停止蒐集處理或利用、請求刪除。',
  '請直接向{業者}提出。如果你否認這份契約，檔案仍會保留，供{業者}作為爭議的證據。',
  '這個頁面不蒐集你的身分證字號。',
] as const;

/**
 * 個資告知的全文（第二版，MIL-262），每個元素是一段。{業者} 在顯示時換成業者名稱。每句 40 字以內。
 * 涵蓋個資法第 8 條第 1 項第 1 至 6 款（調研第 1.3 節）。契約語境：義務用「應」，許可用「得」。
 * 各段對應的條號（陣列的順序）：
 * 1. 蒐集者名稱與平台的受託角色。第 1 款；平台依業者指示處理：個資法第 4 條、施行細則第 8 條（調研第 1.3 節「角色判斷」）。
 * 2. 蒐集的目的。第 2 款；依據是與當事人有契約關係，第 19 條第 1 項第 2 款（調研第 1.3 節）。
 * 3. 資料的類別。第 3 款。
 * 4. 確認時平台另外記錄的資料。對方在確認頁向平台提供資料，平台以受託者身分代業者蒐集，所以在確認頁一併告知（調研第 1.3 節「告知時點」，第 9 條第 3 項）。
 *    只存時間與瀏覽器識別字串的雜湊，不存 IP。
 * 5. 利用地區。第 4 款。值在 consent/notice-constants.ts。
 * 6. 保存期間與對象。第 4 款；自契約屆滿或終止之日起五年，依施行細則第 28 條第 2 項（調研第 1.1 節）；
 *    期間屆滿後三十日內刪除，依個資法第 11 條第 3 項；平台不為自己的目的使用，見調研第 1.3 節「保守做法」。
 * 7. 當事人的五項權利。第 5 款，對應第 3 條各款：查詢或請求閱覽、製給複製本、補充或更正、停止蒐集處理利用、刪除。
 * 8. 行使方式與答覆期限。第 5 款與個資法第 13 條。平台沒有對外信箱，所以經業者轉知。
 * 9. 否認後的檔案處置。否認後檔案保留，供業者作為爭議的證據（調研第 1.5 節；違法蒐集時依當事人請求刪除：第 11 條第 4 項）。
 * 10. 不確認的影響。第 6 款。
 * 11. 頁面不蒐集身分證字號。依據是契約關係，不需要書面同意（調研第 1.3 節「施行細則第 16 條的更正」）。
 */
export const PAPER_NOTICE_V2_PARAGRAPHS = [
  `這份契約由{業者}蒐集你的個人資料。本平台由${PLATFORM_OPERATOR_NAME}營運。本平台受{業者}委託，依{業者}的指示保存並顯示這份契約。`,
  '蒐集的目的是履行{業者}與你之間的契約，以及保存契約的證據。',
  '資料的類別包含姓名、聯絡方式、證件字號、地址與簽名。這些資料都在你和{業者}簽署的契約內。',
  '你在這個頁面按下確認或否認時，本平台另外記錄時間與你的瀏覽器識別字串的雜湊值。確認紀錄不含你的 IP 位址。',
  `利用地區：${NOTICE_REGION}。`,
  '資料的保存期間，自契約屆滿或終止之日起五年。期間屆滿後，本平台應在三十日內刪除。保存的對象是{業者}與本平台。本平台不為自己的目的使用契約內容。',
  '你得向{業者}行使五項權利。一是查詢或請求閱覽。二是請求製給複製本。三是請求補充或更正。四是請求停止蒐集處理或利用。五是請求刪除。',
  `行使方式：你得向{業者}提出，由{業者}轉知本平台。${NOTICE_RESPONSE_DEADLINE}`,
  '如果你否認這份契約，檔案仍會保留，供{業者}作為爭議的證據。',
  '你得不確認這份契約。你不確認或否認時，本平台不會把這份契約標示為已確認。',
  '這個頁面不蒐集你的身分證字號。',
] as const;

/** 每一版個資告知的全文。新增一版時，舊版原樣保留，已記錄的版本號才查得到當時的文字。 */
export const PAPER_NOTICE_TEXTS = {
  'paper-notice-v1': PAPER_NOTICE_V1_PARAGRAPHS,
  'paper-notice-v2': PAPER_NOTICE_V2_PARAGRAPHS,
} as const;

/** 個資告知的版本。對方確認或否認前，必須帶上已讀的這個版本。 */
export const PAPER_NOTICE_VERSION = 'paper-notice-v2' as const satisfies keyof typeof PAPER_NOTICE_TEXTS;

/** 現行版的全文。 */
export const PAPER_NOTICE_PARAGRAPHS = PAPER_NOTICE_TEXTS[PAPER_NOTICE_VERSION];

/** 查指定版本的全文，包含舊版。找不到回傳 undefined。 */
export function findPaperNoticeParagraphs(version: string): readonly string[] | undefined {
  return Object.hasOwn(PAPER_NOTICE_TEXTS, version) ? PAPER_NOTICE_TEXTS[version as keyof typeof PAPER_NOTICE_TEXTS] : undefined;
}

/** 把業者名稱放進告知全文。 */
export function noticeParagraphsFor(practiceName: string, version: string = PAPER_NOTICE_VERSION): string[] {
  return (findPaperNoticeParagraphs(version) ?? PAPER_NOTICE_PARAGRAPHS).map((paragraph) => paragraph.replaceAll('{業者}', practiceName));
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
