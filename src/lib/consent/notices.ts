import { createHash } from 'node:crypto';
import { NOTICE_REGION, NOTICE_RESPONSE_DEADLINE, PLATFORM_OPERATOR_NAME } from './notice-constants';

// 告知文字（PRD P0-24，MIL-84）。程式內的常數，帶類型與版本，是唯一的來源。
//
// 規則：
// - 文字改版時新增一個版本，不得修改已發佈版本的文字。舊紀錄存的是當時的版本號與文字雜湊，
//   所以舊版要留在清單裡，才能還原當時顯示的文字。
// - 第一版的文字依 PRD 的保守假設撰寫，舊版都標示「待法務確認」，清單在 Linear MIL-62（第 8 題）。
//   MIL-262 起，使用者看得到的四份告知（謄本、證書、共有人同意書、申請送出者）升新版，新版全文不含任何草稿標示。
//   法務還沒有確認，所以新版的 legalReview 仍是 pending，這個欄位只給內部看，使用者看不到。
//   沒有人使用的兩份（esign、case_data_sharing）沒有升版，仍留著標示。
// - 蒐集者名稱、利用地區與答覆期限在 notice-constants.ts。改任何一個值，用到它的告知必須升版。
// - 同意紀錄存文字的 SHA-256，不存文字本身（recordConsent 在寫入時由這裡的文字算出）。

export const NOTICE_TYPES = ['esign', 'transcript_id_pii', 'certificate_pii', 'case_data_sharing', 'co_owner_consent_pii', 'request_principal_sharing'] as const;

/**
 * esign：電子簽署告知，對象是每位簽署人，送簽前。
 * transcript_id_pii：謄本個資告知（第三版起改名，舊版標題是「謄本與身分證件個資告知」），對象是上傳者，第一次上傳前。
 * certificate_pii：證書資料個資告知，對象是執業人員，登錄證書前。
 * case_data_sharing：案件資料共享告知，對象是委託人，委託管理合約送簽前。
 * co_owner_consent_pii：共有人同意書個資告知，對象是上傳者，第一次上傳同意書前（MIL-227）。
 * request_principal_sharing：申請送出者資料告知，對象是屋主，送出委託管理申請或住宅包租申請前（MIL-239）。
 */
export type NoticeType = (typeof NOTICE_TYPES)[number];

export type LegalReviewStatus = 'pending' | 'approved';

export interface NoticeVersion {
  /** 從 1 起連續遞增的整數。 */
  version: number;
  title: string;
  text: string;
  legalReview: LegalReviewStatus;
}

export type NoticeCatalog = Readonly<Record<NoticeType, readonly NoticeVersion[]>>;

const PENDING_MARK = '【待法務確認】本文為第一版草稿，內容待法務確認後才會定稿。\n\n';
/** 第二版以後的標示。不再寫「第一版」。 */
const PENDING_MARK_V2 = '【待法務確認】本文為草稿，內容待法務確認後才會定稿。\n\n';

// 以下四份新版（MIL-262）共用的句子。契約語境：義務用「應」，許可用「得」。每句 40 字以內。
// 這一版沒有對外信箱，所以行使方式寫「向業者提出，由業者轉知」。有信箱後，改寫這幾句並升版。
const OPERATOR_LINE = `蒐集機關：${PLATFORM_OPERATOR_NAME}。\n`;
const REGION_LINE = `利用地區：${NOTICE_REGION}。\n`;
const RIGHTS_LINE = '你得請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料。\n';
const NO_PRACTICE_METHOD = '沒有業者時，你得經由本平台的帳號登入後，向本平台營運者提出。\n';
const DEADLINE_LINE = `${NOTICE_RESPONSE_DEADLINE}\n`;

// 謄本與身分證件個資告知的段落。第一版與第二版共用，第二版只多一段 CO_OWNER_DISCLOSURE_LINE。每個段落自己帶換行。
const TRANSCRIPT_LINES_BEFORE_DISCLOSURE = [
  '你要上傳土地或建物謄本，或身分證件資料。上傳前，請先閱讀以下告知。\n',
  '蒐集機關：本平台營運者。\n',
  '蒐集目的：確認出租人對租賃標的有權出租，並辦理合約簽署與風險控管。\n',
  '蒐集項目：謄本上的登記名義人、建號、地號與權利範圍。身分證件上的姓名與證件字號。\n',
  '利用方式：只供本平台人員與你授權的案件成員，在上述目的範圍內查閱。\n',
] as const;

const TRANSCRIPT_LINES_AFTER_DISCLOSURE = [
  '利用期間：保存期限待法務確認。\n',
  '你可以請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料。\n',
  '你可以不提供這些資料，但本平台可能無法驗證出租權源，也無法繼續送簽。\n',
  '你同意後才能上傳。你反對時，本平台不會接受這些資料。',
] as const;

// 謄本個資告知第三版（MIL-262）：標題改「謄本個資告知」，刪「身分證件」（系統沒有身分證件上傳流程），補六款。
const TRANSCRIPT_V3_LINES_BEFORE_DISCLOSURE = [
  '你要上傳土地或建物謄本。上傳前，請先閱讀以下告知。\n',
  OPERATOR_LINE,
  '蒐集目的：確認出租人對租賃標的有權出租，並辦理合約簽署與風險控管。\n',
  '蒐集項目：謄本上的登記名義人、建號、地號與權利範圍。\n',
  '利用對象與方式：只供本平台人員與你授權的案件成員查閱。\n',
  '查閱只在蒐集目的範圍內，以電子方式進行。\n',
] as const;

const TRANSCRIPT_V3_LINES_AFTER_DISCLOSURE = [
  REGION_LINE,
  '利用期間：你撤回登錄申請時，本平台應立即刪除謄本檔。\n',
  '核對沒有通過時，本平台應在三十日內刪除謄本檔。\n',
  '核對通過後，謄本與所有權部資料保存到物件最後一份合約或案件結束後五年。\n',
  '期間屆滿後，本平台應在三十日內刪除這些資料。\n',
  RIGHTS_LINE,
  '行使方式：你得向與你的物件有關的業者提出，由業者轉知本平台。\n',
  NO_PRACTICE_METHOD,
  DEADLINE_LINE,
  '你得不提供這份謄本。不提供時，本平台無法核對出租權源。\n',
  '你的物件不能登錄，也不能送簽。\n',
  '你同意後才能上傳。你反對時，本平台不接受這份謄本。',
] as const;

/** 其他登記所有權人會看到的資料（個資法第 8 條第 1 項第 4 款）。文字由使用者在派工單指定。 */
export const CO_OWNER_DISCLOSURE_LINE =
  '這間房屋有其他登記所有權人使用平台時，對方會看到謄本所有權部的遮罩姓名與應有部分。對方看不到你的聯絡方式、你上傳的謄本檔、你建立的租賃單位、設備與租金。\n';

export const NOTICE_CATALOG: NoticeCatalog = {
  esign: [
    {
      version: 1,
      title: '電子簽署告知',
      legalReview: 'pending',
      text:
        PENDING_MARK +
        '本合約將以電子方式簽署，不使用紙本。\n' +
        '依電子簽章法，使用電子文件與電子簽章，必須取得你的同意。\n' +
        '簽署時，系統會透過第三方電子簽署服務寄送簽署連結到你的電子郵件信箱。\n' +
        '簽署服務會蒐集你的姓名、電子郵件、簽署時間與簽署紀錄，用來完成簽署與日後舉證。\n' +
        '你可以選擇反對以電子方式簽署。選擇反對後，本平台不會送出電子簽署，請改用紙本簽約。\n' +
        '你同意後，仍可在簽署前改變決定。改變決定時，請通知寄送本告知的一方。\n' +
        '你的同意或反對、告知版本與時間，都會被保存。',
    },
  ],
  transcript_id_pii: [
    {
      version: 1,
      title: '謄本與身分證件個資告知',
      legalReview: 'pending',
      text: PENDING_MARK + TRANSCRIPT_LINES_BEFORE_DISCLOSURE.join('') + TRANSCRIPT_LINES_AFTER_DISCLOSURE.join(''),
    },
    {
      // 第二版（MIL-225 畫面段二）：在「利用方式」之後加一段，寫明同物件的其他登記所有權人會看到哪些資料。
      // 依據：個資法第 8 條第 1 項第 4 款（利用之對象與方式）。調研 rent-poc-notes/research/co-ownership-disclosure-law.md 的 A1。
      // 第一版的文字不改。
      version: 2,
      title: '謄本與身分證件個資告知',
      legalReview: 'pending',
      text: PENDING_MARK_V2 + TRANSCRIPT_LINES_BEFORE_DISCLOSURE.join('') + CO_OWNER_DISCLOSURE_LINE + TRANSCRIPT_LINES_AFTER_DISCLOSURE.join(''),
    },
    {
      // 第三版（MIL-262 資料段二）：標題改「謄本個資告知」，刪「身分證件」，補利用地區、確定的保存期間與行使方式，拿掉草稿標示。
      // 依據：個資法第 8 條第 1 項、第 11 條第 3 項、第 13 條。第一版與第二版的文字不改。
      version: 3,
      title: '謄本個資告知',
      legalReview: 'pending',
      text: TRANSCRIPT_V3_LINES_BEFORE_DISCLOSURE.join('') + CO_OWNER_DISCLOSURE_LINE + TRANSCRIPT_V3_LINES_AFTER_DISCLOSURE.join(''),
    },
  ],
  certificate_pii: [
    {
      version: 1,
      title: '證書資料個資告知',
      legalReview: 'pending',
      text:
        PENDING_MARK +
        '你要登錄不動產經紀營業員、經紀人或管理人員的證書資料。登錄前，請先閱讀以下告知。\n' +
        '蒐集機關：本平台營運者。\n' +
        '蒐集目的：確認你具備執業資格，並指派你擔任合約簽章人員。\n' +
        '蒐集項目：姓名、證書類別與字號、有效期限、任職的執業主體，以及證明文件。\n' +
        '利用方式：供本平台審核人員核對，並在合約與簽章欄顯示你的姓名與資格。\n' +
        '利用期間：證書影本的保存期限與遮罩方式待法務確認。\n' +
        '你可以請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料。\n' +
        '你可以不提供這些資料，但本平台無法確認你的資格，你將不能擔任簽章人員。\n' +
        '你同意後才能登錄。你反對時，本平台不會接受這些資料。',
    },
    {
      // 第二版（MIL-262 資料段二）：補利用地區、確定的保存期間與行使方式，拿掉草稿標示。第一版的文字不改。
      version: 2,
      title: '證書資料個資告知',
      legalReview: 'pending',
      text:
        '你要登錄不動產經紀營業員、經紀人或管理人員的證書資料。登錄前，請先閱讀以下告知。\n' +
        OPERATOR_LINE +
        '蒐集目的：確認你具備執業資格，並指派你擔任合約簽章人員。\n' +
        '蒐集項目：姓名、證書類別與字號、有效期限、任職的執業主體。\n' +
        '蒐集項目也包含證書影本與所屬業者的同意書。\n' +
        '利用對象與方式：本平台審核人員以電子方式核對。\n' +
        '合約與簽章欄會顯示你的姓名與資格，合約的當事人看得到。\n' +
        REGION_LINE +
        '利用期間：證書影本核對相符後，本平台應立即刪除。核對不符時，應在三十日內刪除。\n' +
        '所屬業者的同意書，在任職有效期間保存。任職結束或同意書到期後，本平台應在三十日內刪除。\n' +
        '你的姓名、證書字號與任職紀錄，保存到任職結束後五年。期間屆滿後，本平台應在三十日內刪除。\n' +
        RIGHTS_LINE +
        '行使方式：你得向你任職的業者提出，由業者轉知本平台。\n' +
        NO_PRACTICE_METHOD +
        DEADLINE_LINE +
        '你得不提供這些資料。不提供時，本平台無法確認你的資格，你不能擔任簽章人員。\n' +
        '你同意後才能登錄。你反對時，本平台不接受這些資料。',
    },
  ],
  case_data_sharing: [
    {
      version: 1,
      title: '案件資料共享告知',
      legalReview: 'pending',
      text:
        PENDING_MARK +
        '你要委託代管業者處理你的租賃案件。送出委託管理合約前，請先閱讀以下告知。\n' +
        '受託的代管業者在委託範圍內，可以查看該案件的合約、帳務、押金、修繕與點交紀錄。\n' +
        '受託的代管業者也可以查看承租人的姓名與聯絡方式，用來履行委託事項。\n' +
        '代管業者不能查看你名下其他租賃單位的資料，除非你另外委託。\n' +
        '你終止委託後，代管業者不能再查看該案件的新資料。\n' +
        '共享範圍與保存期限待法務確認。\n' +
        '你同意後才能送出委託管理合約。你反對時，請改用自管或其他方式處理。',
    },
  ],
  co_owner_consent_pii: [
    {
      // MIL-227：同意書含其他共有人的姓名與簽名，上傳者不是本人（間接蒐集）。
      // 依據：個資法第 8 條（直接蒐集的告知）、第 9 條（間接蒐集）、第 19 條（蒐集的特定目的）。
      // 調研 rent-poc-notes/research/co-ownership-disclosure-law.md。
      version: 1,
      title: '共有人同意書個資告知',
      legalReview: 'pending',
      text:
        PENDING_MARK +
        '你要上傳其他共有人簽名的同意書。上傳前，請先閱讀以下告知。\n' +
        '同意書含其他共有人的姓名與簽名。平台只用來核對出租的同意，不提供給承租人與業者。\n' +
        '蒐集機關：本平台營運者。\n' +
        '蒐集目的：核對共有人對出租的同意，讓你能依民法第 820 條第 1 項送簽。\n' +
        '蒐集項目：同意書上的姓名、簽名，以及你選擇的涵蓋的共有人。平台不蒐集其他共有人的聯絡方式。\n' +
        '利用方式：只供本平台營運者核對，與你的組織成員查閱。\n' +
        '利用期間：保存期限待法務確認。你撤下尚未核對的同意書時，平台會刪除檔案。\n' +
        '請勿上傳身分證影本。\n' +
        '同意書上的其他共有人也可以請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料。\n' +
        '你同意後才能上傳。你反對時，本平台不會接受同意書。',
    },
    {
      // 第二版（MIL-262 資料段二）：補資料來源、利用地區、確定的保存期間、行使方式與不上傳的影響，拿掉草稿標示。第一版的文字不改。
      // 依據：個資法第 8 條第 1 項、第 9 條、第 11 條第 3 項、第 13 條。
      version: 2,
      title: '共有人同意書個資告知',
      legalReview: 'pending',
      text:
        '你要上傳其他共有人簽名的同意書。上傳前，請先閱讀以下告知。\n' +
        '同意書含其他共有人的姓名與簽名。本平台只用來核對出租的同意，不提供給承租人與業者。\n' +
        OPERATOR_LINE +
        '資料來源：你上傳的同意書。\n' +
        '蒐集目的：核對共有人對出租的同意，讓你能依民法第 820 條第 1 項送簽。\n' +
        '蒐集項目：同意書上的姓名、簽名，以及你選擇的涵蓋的共有人。\n' +
        '本平台不蒐集其他共有人的聯絡方式。\n' +
        '利用對象與方式：只供本平台營運者以電子方式核對，與你的組織成員查閱。\n' +
        REGION_LINE +
        '利用期間：你撤下尚未核對的同意書時，本平台應立即刪除檔案。核對沒有通過時，應在三十日內刪除。\n' +
        '核對通過的同意書，自合約屆滿或終止之日起保存五年。期間屆滿後，本平台應在三十日內刪除檔案。\n' +
        '請勿上傳身分證影本。\n' +
        '同意書上的其他共有人得請求查詢、閱覽、複製、補充或更正這些資料。\n' +
        '其他共有人也得請求停止蒐集處理利用，或刪除這些資料。\n' +
        '行使方式：其他共有人得向與這份合約有關的業者提出，由業者轉知本平台。\n' +
        '沒有業者時，其他共有人得請你經由本平台的帳號登入後，向本平台營運者提出。\n' +
        DEADLINE_LINE +
        '你得不上傳同意書。不上傳時，本平台無法核對共有人的同意。\n' +
        '這份合約不能送簽。\n' +
        '你同意後才能上傳。你反對時，本平台不接受同意書。',
    },
  ],
  request_principal_sharing: [
    {
      // MIL-239：業者接受申請之後，能讀到送出申請的人的姓名與 email（spec「業者看得到的內容」）。
      // 依據：個資法第 8 條第 1 項（蒐集時的告知，含利用之對象與方式）。
      version: 1,
      title: '申請送出者資料告知',
      legalReview: 'pending',
      text:
        PENDING_MARK +
        '你要把房子交給業者處理。送出申請前，請先閱讀以下告知。\n' +
        '業者接受你的申請後，業者可以看到你的姓名與電子郵件。\n' +
        '蒐集機關：本平台營運者。\n' +
        '蒐集目的：讓業者擬定契約時知道委託人或出租人是誰，並寄送契約與通知。\n' +
        '蒐集項目：你的姓名與電子郵件。\n' +
        '利用方式：只提供給你送出申請的那一家業者。業者看不到你所屬組織的其他成員，也看不到你的其他申請與其他物件。\n' +
        '利用期間：業者接受申請之後，到申請結束、失效或你賣掉房子為止。已經寫進合約與案件的資料，會留在合約與案件裡。保存期限待法務確認。\n' +
        '你可以請求查詢、閱覽、複製、補充、更正、停止蒐集處理利用，或刪除這些資料。\n' +
        '你可以不同意。你不同意時，本平台不會送出你的申請。',
    },
    {
      // 第二版（MIL-262 資料段二）：補利用地區、確定的保存期間、行使方式與不同意的影響，拿掉草稿標示。第一版的文字不改。
      // 依據：個資法第 8 條第 1 項、第 11 條第 3 項、第 13 條。
      version: 2,
      title: '申請送出者資料告知',
      legalReview: 'pending',
      text:
        '你要把房子交給業者處理。送出申請前，請先閱讀以下告知。\n' +
        '業者接受你的申請後，業者得看到你的姓名與電子郵件。\n' +
        OPERATOR_LINE +
        '蒐集目的：讓業者擬定契約時知道委託人或出租人是誰，並寄送契約與通知。\n' +
        '蒐集項目：你的姓名與電子郵件。\n' +
        '利用對象與方式：只提供給你送出申請的那一家業者。\n' +
        '業者看不到你所屬組織的其他成員，也看不到你的其他申請與其他物件。\n' +
        REGION_LINE +
        '利用期間：業者接受申請之後，到申請結束、失效或你賣掉房子為止。\n' +
        '已寫進合約與案件、由本平台保存的資料，保存到合約或案件結束後五年。\n' +
        '期間屆滿後，本平台應在三十日內刪除。\n' +
        RIGHTS_LINE +
        '行使方式：你得向你送出申請的那一家業者提出，由業者轉知本平台。\n' +
        NO_PRACTICE_METHOD +
        DEADLINE_LINE +
        '你得不同意。你不同意時，本平台不會送出你的申請，業者也看不到你的姓名與電子郵件。',
    },
  ],
};

/** 文字的 SHA-256：對 UTF-8 位元組計算，小寫十六進位。 */
export function textSha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 目前版本：清單內最高的版本。 */
export function currentNotice(catalog: NoticeCatalog, type: NoticeType): NoticeVersion {
  const versions = catalog[type];
  return versions.reduce((a, b) => (b.version > a.version ? b : a));
}

/** 找指定版本，包含舊版。找不到回傳 undefined。 */
export function findNotice(catalog: NoticeCatalog, type: NoticeType, version: number): NoticeVersion | undefined {
  return catalog[type].find((v) => v.version === version);
}
