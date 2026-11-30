// 代辦申請確認頁的固定文字（MIL-258，ADR-0033）。文字有版本號，確認時一併記錄。
// 改任何一句文字時，必須同時加一版本號：已記錄的版本號才對得回當時顯示的文字。
// 法律依據：調研 manager-signs-for-owner-law.md（rent-poc-notes/research/）第三題，與 batch-owner-offline-facts.md 第 5.3、5.4 節。
//   個資法第 8 條第 1 項（蒐集時的告知，第 1 到 5 款）、第 9 條第 3 項（首次對當事人利用時告知）、
//   第 19 條第 1 項第 5 款（當事人同意）。第 7 條：同意不要求書面，點確認即可。民法第 170 條第 1 項：本人承認。
// 用詞：用「屋主已確認」，不用「電子簽署」「已簽署」。不宣稱確認具電子簽章法效力。
//
// 告知必須與系統的行為相符，告知不能寫沒有做到的事：
// - 確認紀錄只存時間與瀏覽器識別字串的 SHA-256，不存 IP（registry.mandate_requests 沒有 IP 欄位）。
//   主機的存取紀錄（Cloud Run 的請求紀錄）會有 IP，所以不寫「本平台不記錄你的 IP 位址」，只寫「確認紀錄不含你的 IP 位址」。
// - 平台不寄信，所以告知寫「本平台不寄信給你」。
// - 平台沒有提供屋主行使權利的直接管道（屋主沒有帳號），所以告知寫「請向業者提出，由業者轉知本平台」。
//   平台直接的聯絡方式待訪談驗證。
// 每句 40 字以內。
// MIL-262 資料段二：個資告知升到 `proxy-notice-v2`。每一版的正文都留在 PROXY_NOTICE_TEXTS，已記錄的版本號查得到當時的文字。
// 版本號必須符合資料庫的檢查 `^[A-Za-z0-9._-]{1,40}$`。

import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from '@/lib/consent/notice-constants';

/** 確認文字的版本。確認文字含一句獨立的同意句。 */
export const PROXY_STATEMENT_VERSION = 'proxy-statement-v1';

/** 第一版的代辦告知全文。已發佈，不得修改。 */
const PROXY_NOTICE_V1_PARAGRAPHS = [
  '{業者}替你向本平台提出申請，要管理或承租你的物件。請先讀完這份告知，再決定要確認或否認。',
  '你的個人資料由{業者}蒐集。本平台受{業者}委託保存。本平台另為核對物件的所有權處理你的資料。',
  '蒐集的目的有三項。一是登錄你的物件。二是核對你是不是物件的登記所有權人。三是讓{業者}依你與{業者}的契約處理這個物件。',
  '資料的類別有三類。一是{業者}代填的你的姓名。二是物件的地址與建號。三是{業者}代傳的謄本，內有登記名義人、建號、地號與權利範圍。',
  '{業者}接受申請後，能看到你的姓名。本平台不寄信給你，也不會通知你。',
  '你確認後，本平台會替你建立一個帳號。這個帳號沒有人能登入，只用來保存這個物件的資料。',
  '你按下確認或否認時，本平台另外記錄時間與你的瀏覽器識別字串的雜湊值。確認紀錄不含你的 IP 位址。',
  '資料的保存期間至少五年。利用的對象是{業者}、本平台與本平台的營運人員。',
  '你可以請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除你的資料。你沒有帳號，請向{業者}提出，由{業者}轉知本平台。',
  '你可以不同意。你按下否認時，這個連結立即失效，本平台不會建立你的帳號。',
] as const;

/**
 * 代辦告知的全文（第二版，MIL-262），每個元素是一段。{業者} 在顯示時換成業者名稱。
 * 確認頁另外原樣顯示兩份既有告知：謄本個資告知（transcript_id_pii，含其他登記所有權人會看到的資料）
 * 與申請送出者資料告知（request_principal_sharing）。屋主確認時帶上這兩份的版本，伺服端記錄的同意對得上屋主讀到的文字。
 * 所以這裡只寫代辦才有的事，不重複那兩份已寫的內容。
 * 契約語境：義務用「應」，許可用「得」。
 * 各段對應的條號（陣列的順序）：
 * 1. 這個頁面的目的。業者替屋主提出申請，屋主確認。
 * 2. 蒐集者、資料來源與平台的角色。個資法第 8 條第 1 項第 1 款與第 9 條（資料來源）。業者蒐集，平台受託保存（第 4 條，施行細則第 8 條）。
 *    平台核對所有權是平台自己的目的（調研 batch-owner-offline-facts.md 5.1 節最後一列），所以另外告知。
 * 3. 蒐集的目的。第 8 條第 1 項第 2 款。
 * 4. 資料的類別。第 8 條第 1 項第 3 款。
 * 5. 業者看到的資料與平台不寄信。第 8 條第 1 項第 4 款。
 * 6. 利用地區。第 4 款。值在 consent/notice-constants.ts。
 * 7. 平台替屋主建立的帳號。這個帳號沒有人能登入，只用來保存這個物件的資料。
 * 8. 確認時另外記錄的資料。第 8 條第 1 項第 3 款。
 * 9. 保存期間與利用的對象。第 4 款。自確認之日起五年，物件仍在平台使用時保存到物件結束使用後五年，
 *    依租賃住宅市場發展及管理條例施行細則第 28 條第 2 項（調研 paper-signing-settlement-expiry-law.md 第 65 行與第 300 行）。
 *    期間屆滿後三十日內刪除，依個資法第 11 條第 3 項。
 * 10. 當事人的權利、行使方式與答覆期限。第 5 款，對應第 3 條各款，期限依第 13 條。屋主沒有帳號，所以請業者轉知。
 * 11. 不提供的影響與否認。第 8 條第 1 項第 6 款。
 */
export const PROXY_NOTICE_V2_PARAGRAPHS = [
  '{業者}替你向本平台提出申請，要管理或承租你的物件。請先讀完這份告知，再決定要確認或否認。',
  `你的個人資料由{業者}蒐集。資料來源是{業者}代填與代傳。本平台由${PLATFORM_OPERATOR_NAME}營運。本平台受{業者}委託保存，也為核對物件的所有權處理你的資料。`,
  '蒐集的目的有三項。一是登錄你的物件。二是核對你是不是物件的登記所有權人。三是讓{業者}依你與{業者}的契約處理這個物件。',
  '資料的類別有三類。一是{業者}代填的你的姓名。二是物件的地址與建號。三是{業者}代傳的謄本，內有登記名義人、建號、地號與權利範圍。',
  '{業者}接受申請後，能看到你的姓名。本平台不寄信給你，也不會通知你。',
  `利用地區：${NOTICE_REGION}。`,
  '你確認後，本平台會替你建立一個帳號。這個帳號沒有人能登入，只用來保存這個物件的資料。',
  '你按下確認或否認時，本平台另外記錄時間與你的瀏覽器識別字串的雜湊值。確認紀錄不含你的 IP 位址。',
  '資料的保存期間，自你確認之日起五年。物件仍在本平台使用時，保存到物件結束使用後五年。期間屆滿後，本平台應在三十日內刪除。利用的對象是{業者}、本平台與本平台的營運人員。',
  `你得請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除你的資料。你沒有帳號。行使方式：你得向{業者}提出，由{業者}轉知本平台。${NOTICE_RESPONSE_DEADLINE}`,
  '你可以不同意。你按下否認時，這個連結立即失效，本平台不會建立你的帳號。',
] as const;

/** 每一版代辦告知的全文。新增一版時，舊版原樣保留，已記錄的版本號才查得到當時的文字。 */
export const PROXY_NOTICE_TEXTS = {
  'proxy-notice-v1': PROXY_NOTICE_V1_PARAGRAPHS,
  'proxy-notice-v2': PROXY_NOTICE_V2_PARAGRAPHS,
} as const;

/** 個資告知的版本。屋主確認或否認前，必須帶上已讀的這個版本。 */
export const PROXY_NOTICE_VERSION = 'proxy-notice-v2' as const satisfies keyof typeof PROXY_NOTICE_TEXTS;

/** 現行版的全文。 */
export const PROXY_NOTICE_PARAGRAPHS = PROXY_NOTICE_TEXTS[PROXY_NOTICE_VERSION];

/** 查指定版本的全文，包含舊版。找不到回傳 undefined。 */
export function findProxyNoticeParagraphs(version: string): readonly string[] | undefined {
  return Object.hasOwn(PROXY_NOTICE_TEXTS, version) ? PROXY_NOTICE_TEXTS[version as keyof typeof PROXY_NOTICE_TEXTS] : undefined;
}

/** 把業者名稱放進告知全文。 */
export function proxyNoticeParagraphsFor(practiceName: string, version: string = PROXY_NOTICE_VERSION): string[] {
  return (findProxyNoticeParagraphs(version) ?? PROXY_NOTICE_PARAGRAPHS).map((paragraph) => paragraph.replaceAll('{業者}', practiceName));
}

/**
 * 確認文字。固定，不依申請變動。{業者} 在顯示時換成業者名稱。
 * 涵蓋「這是我的物件」與「我把物件交給這家業者，契約是我簽的或我承認」兩件事（調研 L1 的保守做法）。不稱電子簽章。
 * 用「交給」而不用「委託」：委託管理申請是委任，住宅包租申請是租賃（ADR-0030 決議 8），兩種共用同一份確認文字。
 */
export const PROXY_STATEMENT_SENTENCES = [
  '這個物件是我的，或我有權處理這個物件。',
  '我把這個物件交給{業者}。我與{業者}的契約是我簽的，或我承認這份契約。',
] as const;

/**
 * 獨立的同意句（個資法第 19 條第 1 項第 5 款）。必須單獨成句，畫面單獨顯示。
 * 同意的範圍是上方告知所列的目的、類別與利用對象。
 */
export const PROXY_CONSENT_SENTENCE = '我已讀完上方的告知，同意本平台與{業者}依告知蒐集、處理與利用我的個人資料。';

export function proxyStatementSentencesFor(practiceName: string): string[] {
  return PROXY_STATEMENT_SENTENCES.map((sentence) => sentence.replaceAll('{業者}', practiceName));
}

export function proxyConsentSentenceFor(practiceName: string): string {
  return PROXY_CONSENT_SENTENCE.replaceAll('{業者}', practiceName);
}

/**
 * 公開入口對所有無效連結的回應：查無此碼、格式錯誤、已過期、已作廢、已確認、已否認、碼屬於一般申請。
 * 狀態碼、本文與標頭必須逐位元相同（ADR-0028 決議 1）。
 */
export const PROXY_LINK_INVALID_MESSAGE = '連結無效或已失效，請向業者索取新的連結';

export const PROXY_NOTICE_STALE_MESSAGE = '個資告知已更新，請重新整理頁面並閱讀後再回答';
export const PROXY_STATEMENT_STALE_MESSAGE = '確認文字已更新，請重新整理頁面後再確認';
export const PROXY_TRANSCRIPT_NOTICE_STALE_MESSAGE = '謄本個資告知已更新，請重新整理頁面並閱讀後再回答';
export const PROXY_PRINCIPAL_NOTICE_STALE_MESSAGE = '申請送出者資料告知已更新，請重新整理頁面並閱讀後再回答';
export const PROXY_BAD_ANSWER_MESSAGE = '請求的內容不正確';
/** 委託管理申請的確認沒有帶屋主的戶籍地址、通訊地址與聯絡電話（MIL-265）。確認沒有成立，連結仍然有效。 */
export const PROXY_CONTACT_REQUIRED_MESSAGE = '請填寫戶籍地址、通訊地址與聯絡電話';
/** 業者代填的資料不合格，確認沒有成立，連結仍然有效。只有持有連結的人看得到，內容固定，不帶原因。 */
export const PROXY_DRAFT_INVALID_MESSAGE = '業者代填的資料有誤，確認沒有成立。請向業者說明，由業者處理';
/** 確認之前讀不到業者代傳的謄本。什麼都沒有建立，連結仍然有效，屋主能再按一次。固定訊息，不帶原因。 */
export const PROXY_STORE_UNAVAILABLE_MESSAGE = '暫時無法完成確認，請稍後再按一次';

// 業者端的固定文字。同一類拒絕一律用同一句。
export const PROXY_REQUEST_NOT_FOUND_MESSAGE = '找不到這份代辦申請';
export const PROXY_LINK_NOT_OPEN_MESSAGE = '這份代辦申請的屋主已確認，或申請已送出、已結束、已失效，不能再改連結';
export const PROXY_CONTACT_LINK_NOT_OPEN_MESSAGE =
  '這份代辦申請不能請屋主補填：屋主還沒確認、不是委託管理申請、申請已結束或失效，或合約已送出';
export const PROXY_OWNER_NAME_REQUIRED_MESSAGE = '請填屋主姓名';
export const PROXY_DRAFT_REQUIRED_MESSAGE = '代辦申請必須代填物件的地址與建號';
