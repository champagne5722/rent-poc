import type { MandateRequestKind } from './status';

// 申請流程的固定文字（MIL-206）。同一類拒絕一律用同一句，不因原因不同而改字，
// 否則回應的差異會讓人推出不該知道的事（ADR-0028 決議 1，ADR-0029 決議 5、9）。

/** 申請的法定名稱。平台不另立統稱（ADR-0030）。 */
export const KIND_LABEL: Readonly<Record<MandateRequestKind, string>> = {
  management: '委託管理申請',
  master_lease: '住宅包租申請',
  letting_mandate: '委託租賃申請',
};

/**
 * 連結頁在登入前對所有無效連結的回應：查無此碼、格式錯誤、已過期、已收回、已被別的組織綁定、業別已失效。
 * 狀態碼與本文必須逐位元相同。
 */
export const LINK_INVALID_MESSAGE = '連結無效或已失效，請向業者索取新的連結';

/** 申請不存在、不屬於呼叫者的組織、或呼叫者不是這份申請的當事人。 */
export const REQUEST_NOT_FOUND_MESSAGE = '找不到這份申請';

/**
 * 業者重新產生連結被拒（409）。申請已送出、已收回、已結束、已失效，或對應的業別已不是通過驗證，都回這一句。
 * 屋主有沒有開過連結、有沒有綁定，這一句與判定都不提：業者讀到的內容不因這些而不同（MIL-206 驗收 13）。
 */
export const REQUEST_LINK_NOT_OPEN_MESSAGE = '這份申請不能重新產生連結。申請已送出、已結束或已失效，或對應的業別不再是通過驗證';

export const NOT_OWNER_ORG_MESSAGE = '這個帳號屬於業者或其他類型的組織，不能以屋主身分開啟申請連結。請改用屋主的帳號登入';
export const OWNER_NAME_REQUIRED_MESSAGE = '第一次使用請填屋主名稱';
export const IDENTITY_NOT_CHOSEN_MESSAGE = '這個帳號有多個身分，請先切換成屋主身分再開啟連結';

/** 租賃單位已被進行中的申請、有效的委託或有效的包租佔用。不提是哪一家業者，也不提是哪一種原因。 */
export const UNITS_UNAVAILABLE_MESSAGE = '這個租賃單位已有進行中的申請或有效的委託。如果是有效的委託，請先終止現有的委託，或等委託期間屆滿';
export const UNIT_NOT_FOUND_MESSAGE = '找不到這個租賃單位';
export const NO_UNITS_MESSAGE = '請至少選一個租賃單位';
/**
 * 租賃單位是自己的，但物件還沒成立（MIL-224）。還沒交謄本、核對中、核對沒通過、被個案擋住、節點已失效都回這一句，
 * 屋主分不出自己是不是被個案擋住（ADR-0028 決議 1）。
 */
export const PROPERTY_NOT_ESTABLISHED_MESSAGE = '物件尚未成立，請等平台核對完成再送出';

/**
 * 送出申請前，屋主必須已同意目前版本的「申請送出者資料告知」（MIL-212，個資法第 8 條第 1 項）。
 * 業者接受申請之後，會看到送出者的姓名與 email，用來擬委託管理契約。
 */
export const PRINCIPAL_NOTICE_REQUIRED_MESSAGE = '送出申請前，請先閱讀並同意「申請送出者資料告知」';
/** 補同意的對象不是送出這份申請的人。告知針對資料會被業者看到的那一位。 */
export const NOT_SUBMITTER_MESSAGE = '只有送出這份申請的人能對告知表態';

export const REQUEST_EXPIRED_MESSAGE = '這份申請已經失效，請向業者索取新的連結';
export const REQUEST_NOT_PENDING_OWNER_MESSAGE = '這份申請已經送出或已結束，不能再送出';
export const NOT_SUBMITTED_MESSAGE = '這份申請還沒有送出，不需要收回，離開頁面即可';
export const NOT_WITHDRAWABLE_MESSAGE = '這份申請已經不能收回';

export const NO_DRAFT_MESSAGE = '這份申請沒有業者代填的資料';

export const LICENSE_NOT_VERIFIED_MESSAGE = '貴公司的這個業別還沒通過驗證，不能產生這種申請連結';
export const PRACTICE_ORG_REQUIRED_MESSAGE = '只有代管業者或包租業者的組織能產生申請連結';

/** 站內通知文字。只寫申請的種類與租賃單位的數量，不帶屋主的 email 與名稱。待法務確認。 */
export const SUBMITTED_NOTICE_TITLE = (kind: MandateRequestKind) => `收到一份${KIND_LABEL[kind]}`;
export const SUBMITTED_NOTICE_BODY = (kind: MandateRequestKind, unitCount: number) =>
  `屋主送出了一份${KIND_LABEL[kind]}，含 ${unitCount} 個租賃單位。`;
export const WITHDRAWN_NOTICE_TITLE = '申請已收回';
export const WITHDRAWN_NOTICE_BODY = (kind: MandateRequestKind) => `屋主收回了一份${KIND_LABEL[kind]}。`;

// 業者接受、不接受與結束（MIL-210 前半）。同一類拒絕一律用同一句，不因原因不同而改字。

export const NOT_PRACTICE_ORG_MESSAGE = '只有業者的組織能處理這份申請';
/** 接受與不接受共用。已接受、未接受、已收回、已結束與已失效都回這一句，看不出是哪一種。 */
export const NOT_PENDING_PRACTICE_MESSAGE = '這份申請已經不是待業者接受的狀態，不能再處理';
export const NOT_ENDABLE_MESSAGE = '這份申請不是已接受的狀態，不能結束';
export const MANAGER_REQUIRED_MESSAGE = '接受申請必須指派一位租賃住宅管理人員';
export const NO_ELIGIBLE_MANAGER_MESSAGE = '貴公司目前沒有通過驗證的租賃住宅管理人員，請先完成人員驗證再接受申請';
export const MANAGER_NOT_ELIGIBLE_MESSAGE = '指派的人不是貴公司通過驗證、任職中的租賃住宅管理人員';
export const ACCEPT_LICENSE_NOT_VERIFIED_MESSAGE = '貴公司的這個業別已不是通過驗證的狀態，不能接受這份申請';

/** 站內通知文字。只寫申請的種類與租賃單位的數量，不帶對方的 email 與名稱。與 migration 0080_mandate_requests 的函式同文字。待法務確認。 */
export const ACCEPTED_NOTICE_TITLE = '申請已接受';
export const ACCEPTED_NOTICE_BODY = (kind: MandateRequestKind, unitCount: number) =>
  `業者接受了你送出的${KIND_LABEL[kind]}，含 ${unitCount} 個租賃單位。`;
/** 文字只寫「未接受」，沒有原因。 */
export const DECLINED_NOTICE_TITLE = '申請未接受';
export const DECLINED_NOTICE_BODY = (kind: MandateRequestKind) => `你送出的${KIND_LABEL[kind]}未接受。`;
export const ENDED_BY_PRACTICE_NOTICE_TITLE = '業者已結束申請';
export const ENDED_BY_PRACTICE_NOTICE_BODY = (kind: MandateRequestKind) => `業者結束了一份${KIND_LABEL[kind]}。`;
export const ENDED_BY_OWNER_NOTICE_TITLE = '屋主已結束申請';
export const ENDED_BY_OWNER_NOTICE_BODY = (kind: MandateRequestKind) => `屋主結束了一份${KIND_LABEL[kind]}。`;
