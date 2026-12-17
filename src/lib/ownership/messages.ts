import type { OwnershipConflictOpenReason } from '../types';
import type { OwnershipCheckResult } from './status';

// 所有權核對給使用者看的固定文字（MIL-201，ADR-0028 決議 3）。畫面與通知直接用這裡的常數。
// 規則：訊息不提到任何別人，也不因為別的組織是否登錄過同一個鍵而不同。
// 每句 40 字以內。法律用語與通知文字待法務確認（MIL-62）。

/** 建號不符。ADR-0028 決議 3 固定的字樣。 */
export const KEY_MISMATCH_MESSAGE = '建號與你的謄本不符，請修正';

/** 登記名義人不符。說明要補的文件。 */
export const HOLDER_MISMATCH_MESSAGE =
  '謄本的登記名義人與你主張的所有權人不符。請更換成登記名義人相符的謄本，或補上說明兩者關係的文件。';

/** 「已核對」的說明文字。固定字樣，不寫成保證（ADR-0026 決議 7）。 */
export const VERIFIED_NOTE = '平台已比對出租權源文件';

/** 已送出、等待核對時顯示。 */
export const AWAITING_REVIEW_MESSAGE = '文件已送出，等待平台核對';

/** 還沒上傳謄本時顯示。 */
export const NOT_SUBMITTED_MESSAGE = '請上傳第二類謄本，平台會核對所有權';

/** 通過核對後修正建號，改送平台審核。 */
export const REKEY_REVIEW_MESSAGE = '物件已核對，修正建號需要平台審核。已送出申請';

/** 核對中不能修正建號。 */
export const REKEY_LOCKED_WHILE_PENDING_MESSAGE = '文件正在核對，核對完成後才能修正建號';

/**
 * 站內通知：核對通過，物件成立（MIL-221，ADR-0031）。
 * 一般判定通過與營運者決定「後來的成立」「並存」寄同一則，文字不得透露成立之前有沒有衝突。
 */
export const VERIFIED_NOTIFICATION = {
  kind: 'property.verification_passed',
  title: '物件已成立',
  body: `${VERIFIED_NOTE}，物件已成立。現在可以建立案件。`,
} as const;

/** 站內通知：核對未通過。 */
export const FAILED_NOTIFICATION_KIND = 'property.verification_failed';
export const FAILED_NOTIFICATION_TITLE = '物件的文件核對未通過';

/**
 * 站內通知：所有權登記已變更。節點失效的一方收到這一則（MIL-208 營運者決定後來的一方成立，MIL-225 所有權變更）。
 * 文字不得提到任何人，也不得提到「有人取得」「另一方」「新的所有權人」。已建立的案件與合約不會自動取消，所以要說明。
 * 失效之後物件頁不能上傳謄本，所以不叫使用者重送謄本（MIL-225 之前的文字與畫面矛盾）。
 * 物件頁上失效的說明文字用同一個常數（OwnershipPanel）。只寄站內通知，不寄 email。待法務確認（MIL-62）。
 */
export const LAPSED_NOTIFICATION = {
  kind: 'property.verification_lapsed',
  title: '物件的所有權登記已變更',
  body: '平台已將這個物件的所有權登記標為已變更。物件改為唯讀。已建立的案件與合約不會自動取消。',
} as const;

/** 不符項目對應的訊息，依序列出。兩項都相符回空陣列。 */
export function mismatchMessages(result: OwnershipCheckResult): string[] {
  const messages: string[] = [];
  if (!result.keyMatch) messages.push(KEY_MISMATCH_MESSAGE);
  if (!result.holderMatch) messages.push(HOLDER_MISMATCH_MESSAGE);
  return messages;
}

/** 核對未通過的站內通知本文。 */
export function failedNotificationBody(result: OwnershipCheckResult): string {
  return `${mismatchMessages(result).join('\n')}\n請到物件頁修正後重新送出。`;
}

/** 營運者看到的說明：規則 3（所有權變更）還沒有第二道確認。判定什麼都沒寫。 */
export const OWNERSHIP_CHANGE_UNCONFIRMED_MESSAGE = '這次判定會換成新的所有權部，並讓部分組織失效。請看過預覽的數字，再確認一次';

/** 營運者看到的說明：兩項都相符，但別的組織對同一個鍵已有已驗證的節點。登錄的一方看不到這句。文字待法務確認。 */
export const HELD_MESSAGE = '兩項都相符，但這個鍵已有其他已核對的登錄。項目停在待處理，請個別聯絡雙方後處理';

/**
 * 營運者聯絡衝突雙方的文字初稿（MIL-208，ADR-0028 決議 4）。兩方用同一份，不得透露另一方是誰，也不得說明衝突的原因。
 * 這份文字只給營運者在電話或 email 使用，系統不會自動寄出。每句 40 字以內。待法務確認（MIL-62）。
 */
export const CONFLICT_CONTACT_DRAFT =
  '平台在核對你登錄的物件時，需要再確認你提供的謄本。請問你能否補充說明所有權的取得情形？我們會在確認後通知你結果。';

// 營運者決定矛盾個案時，決定不能做的說明（MIL-225 資料段三）。只回給平台營運者，錯誤碼與 src/lib/ownership/conflict-decision.ts 的 CONFLICT_BLOCK_CODES 相同。

/** 後來的成立沒有第二道確認。什麼都沒寫。 */
export const CONFLICT_UNCONFIRMED_MESSAGE = '後來的成立會讓先前的一方失效，並可能換成新的所有權部。請看過預覽的數字，再確認一次';

export const CONFLICT_BLOCK_MESSAGES = {
  draft_older_than_roster:
    '申請人的謄本列印日期不比平台已有的新。用舊的謄本取代新的會讓平台的資料不正確，所以不能讓後來的成立，也不能加入為共有人。請改選後來的不成立',
  coexist_roster_mismatch: '申請人的謄本與平台已有的所有權部對不起來，或那一列已有人，所以不能加入為共有人。請改選其他決定',
  conflict_needs_reopen: '個案開啟之後情況已變，或這個鍵上有多個先前的所有權人，無法照原來的情況決定。請改選後來的不成立，請申請人重新送件',
} as const;

// 審核台的個案畫面（MIL-225 畫面段二）。這些文字只給平台營運者看，不得出現在屋主或業者的任何頁面。每句 40 字以內。

/** 個案開啟的原因，各用一句說明。舊個案（open_reason 是空值）顯示「未記錄」。 */
export const CONFLICT_OPEN_REASON_MESSAGES: Record<OwnershipConflictOpenReason, string> = {
  no_roster: '申請人的謄本沒有附所有權部，系統無法比對。',
  survivor_unclear: '這個建號在平台上有多筆既有登錄，系統無法判斷以哪一筆為準。',
  survivor_without_roster: '平台上既有的登錄還沒有所有權部，無法與申請人的謄本比對。',
  draft_not_newer: '申請人謄本的列印日期不比平台已記錄的新，而且內容不同。',
  change_ambiguous: '申請人的謄本比較新而且內容不同，但系統無法分辨誰仍在所有權部上。',
  row_contested: '所有權部內容相同，但申請人那一列對不到唯一一列，或那一列已有人。',
};

export const CONFLICT_OPEN_REASON_UNRECORDED = '未記錄';

/**
 * 決定現在不能做時，畫面顯示的說明（預覽的 block_code 與決定的 409 code 相同）。
 * 與 route 回的 error 文字不同：route 的文字給 API 呼叫端，這裡的文字給營運者看，並寫明下一步。
 */
export const CONFLICT_BLOCK_EXPLANATIONS = {
  draft_older_than_roster: '這份謄本的列印日期沒有比平台已記錄的新，只能判定不成立。',
  coexist_roster_mismatch: '這份謄本的內容與平台已記錄的所有權部不同，或申請人的那一列已有人，不能加入為共有人。',
  conflict_needs_reopen: '個案開啟後情況已改變。請判定不成立，並請申請人重新送件。',
  ownership_change_unconfirmed: CONFLICT_UNCONFIRMED_MESSAGE,
} as const;

export type ConflictBlockExplanationCode = keyof typeof CONFLICT_BLOCK_EXPLANATIONS;

/** 決定送出成功後的說明。 */
export const CONFLICT_DECIDED_MESSAGE = '已記下決定，項目回到已處理的狀態。';

/** 個案已經決定過（預覽回 decided，或決定回 409 且沒有錯誤碼）。 */
export const CONFLICT_ALREADY_DECIDED_MESSAGE = '這個個案已經決定過。畫面已更新為最新狀態。';

// 所有權部的登記日期、原因發生日期與登記原因（MIL-237 畫面段）。

/**
 * 所有權部區塊的固定提示。審核台與屋主的物件頁各顯示一次。
 * 平台存的是核對謄本時所記的值，不是地政機關的原始資料。這句也當作 MIL-225 要補的「所有權資料可能已有變動」那一句。
 * 登記日期與原因發生日期並列顯示，文字不得說明哪一個日期是所有權變動的日期。依據：docs/research/repair-inspection-registry-law.md 第 5 題。
 */
export const OWNERSHIP_ROSTER_NOTICE = '所有權資料依平台核對謄本時所記，可能已有變動，以地政機關最新謄本為準。';

/** 沒有記錄時顯示的字樣。 */
export const REGISTRATION_NOT_RECORDED = '未記錄';

/** 三項的標題。用謄本上的名稱。 */
export const REGISTRATION_LABELS = {
  registeredOn: '登記日期',
  causeOccurredOn: '原因發生日期',
  reason: '登記原因',
  reasonOther: '原因文字',
} as const;

/** 申請人那一列有項目沒填時顯示。不擋送出。 */
export const APPLICANT_REGISTRATION_HINT = '建議填寫，之後處理所有權移轉會用到';

/**
 * 修正建號的站內通知（MIL-219）。只通知申請組織。文字不提到任何別人，也不說明建號有沒有人用。
 * 駁回的原因是營運者寫的文字，資料庫函式已擋下證號與過長的文字。待法務確認（MIL-62）。
 */
export const REKEY_APPROVED_NOTIFICATION = {
  kind: 'property.rekey_approved',
  title: '修正建號已核准',
  body: '平台已核准你的修正建號申請，物件的建號已更新。',
} as const;

export const REKEY_REJECTED_NOTIFICATION_KIND = 'property.rekey_rejected';
export const REKEY_REJECTED_NOTIFICATION_TITLE = '修正建號未核准';

/** 修正建號被駁回的通知本文。原因照營運者寫的文字。 */
export function rekeyRejectedBody(reason: string): string {
  return `平台未核准你的修正建號申請。\n原因：${reason}\n你可以修正後重新送出。`;
}

/**
 * 營運者駁回時建議用的原因。新建號有人持有、謄本不符等情況共用這一句，申請人從原因看不出是哪一種。
 * 新建號已有人持有或物件有開啟中的衝突個案時，系統一定改用這一句，不採用營運者輸入的原因（資料庫函式強制，
 * 文字與 migration 0030_properties 的 decide_anchor_rekey 逐字相同，測試比對）。其他情況照營運者輸入的原因。
 */
export const REKEY_REJECT_DEFAULT_REASON = '新建號與新謄本的核對未通過，請確認建號與謄本後重新送出';

/** 申請人還沒補傳新謄本時顯示。 */
export const REKEY_NEEDS_TRANSCRIPT_MESSAGE = '修正建號需要新的第二類謄本，請補傳後等待平台審核';

/** 營運者看到的核准被擋下的原因。只給營運者，申請人看不到。 */
export const REKEY_BLOCKER_MESSAGES = {
  no_transcript: '申請人還沒補傳新謄本',
  merged_anchor: '這個物件是加入的共有人，修正建號會影響其他共有人，只能駁回',
  not_established: '物件不是已成立的物件，只能駁回',
  node_not_verified: '申請組織在這個物件沒有已核對的所有權，只能駁回',
  has_co_owner: '這個物件有其他共有人，修正建號會影響他們，只能駁回',
  roster_co_owned: '這個物件的所有權部有多位共有人，新謄本的名單無法在這裡更新，只能駁回',
  conflict_open: '這個物件有開啟中的衝突個案，處理完才能核准。駁回時系統會改用預設原因，你輸入的原因不會顯示給申請人',
  in_use: '這個物件有進行中的簽署或有效的申請，結束後才能核准',
  section_invalid: '新建號的段不存在或已註銷，只能駁回',
  key_in_use: '新建號已有其他已核對的物件，只能駁回。駁回時系統會改用預設原因，你輸入的原因不會顯示給申請人',
} as const;
