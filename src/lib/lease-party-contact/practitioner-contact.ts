// 契約上執業人員的聯絡資料跟著人走（#1317、#1492、#1665）。四種契約共用這一份規則，差別只在聯絡資料有哪幾項：
//   包租 v6、轉租 v5 起    `terms.manager`  通訊地址、電話、電子郵件信箱（lease-family.ts）
//   委託管理               `manager`        通訊地址、電話。Email 由平台帶入（management-notice-fields.ts）
//   委託租賃               `broker`         電話、通訊住址、地址（letting-mandate/draft.ts）
//
// 平台用證書字號判斷是不是同一位。姓名與證書字號只由平台依指派寫，請求改不動。
// 伺服器存檔、改派與草稿頁讀回（contract-draft/assignment-readback.ts）的規則都在這裡：兩邊規則不同時，畫面留著的舊值會在下一次存檔寫回去。
// 只有純函式與常數，client 端也能引用。

const filled = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const valueOf = (group: unknown, key: string): unknown => (typeof group === 'object' && group !== null ? (group as Record<string, unknown>)[key] : undefined);

export interface AssignedPractitioner {
  name: string;
  certificateNo: string;
}

/** 平台查到的執業人員，另帶帳號 Email（practitioner-assignment/seat-person.ts）。 */
export interface PlatformPractitioner extends AssignedPractitioner {
  email?: string;
}

/** 請求是改派之前的舊內容（例如另一個分頁）：帶的證書字號和存著的不同。請求沒有帶、或還沒指派（存著的是空的）時不算。 */
export function sentBeforeReassignment(stored: unknown, sent: unknown): boolean {
  const [now, then] = [valueOf(stored, 'certificateNo'), valueOf(sent, 'certificateNo')];
  return filled(now) && filled(then) && now !== then;
}

/** 請求帶的是前一位的聯絡資料，因此有東西沒採用。和存著的完全相同時沒有東西沒採用，回 false。 */
export function contactIgnored(stored: unknown, sent: unknown, items: readonly string[]): boolean {
  return sentBeforeReassignment(stored, sent) && items.some((key) => (valueOf(sent, key) ?? '') !== (valueOf(stored, key) ?? ''));
}

/**
 * 指派了和草稿記的不同的人（或第一次指派）之後的內容。只放有值的項目。
 * - 換成另一位（草稿已有別人的證書字號）：前一位的聯絡資料清掉，改用帶入的值。
 * - 第一次指派（草稿還沒有證書字號）：已經填的保留，空的帶入。
 */
export function newlyAssignedContact<K extends string>(stored: unknown, assigned: AssignedPractitioner, from: unknown, items: readonly K[]): AssignedPractitioner & Partial<Record<K, string>> {
  const kept = filled(valueOf(stored, 'certificateNo')) ? undefined : stored;
  const contact: Partial<Record<K, string>> = {};
  for (const key of items) {
    const value = [valueOf(kept, key), valueOf(from, key)].find(filled);
    if (value !== undefined) contact[key] = value;
  }
  return { name: assigned.name, certificateNo: assigned.certificateNo, ...contact };
}

/** 帶入指派的人：同一位時聯絡資料不動（使用者改過或清掉的值不再帶入），換了人或第一次指派時照 newlyAssignedContact。 */
export function contactAfterAssignment<T extends object, K extends string>(stored: T | undefined, assigned: AssignedPractitioner, from: unknown, items: readonly K[]): (T & AssignedPractitioner) | (AssignedPractitioner & Partial<Record<K, string>>) {
  if (stored && valueOf(stored, 'certificateNo') === assigned.certificateNo) return { ...stored, name: assigned.name, certificateNo: assigned.certificateNo };
  return newlyAssignedContact(stored, assigned, from, items);
}

/** 存草稿回應的 `manager_contact_ignored`：執業人員已經改派，請求帶的是前一位的聯絡資料，沒有採用（#1492）。經紀人也用這個鍵，用 `code` 分辨（#1665）。 */
export interface ManagerContactIgnored {
  code: 'manager_reassigned' | 'broker_reassigned';
  message: string;
}
const ignoredNotice = (code: ManagerContactIgnored['code'], person: string, items: string): ManagerContactIgnored => ({
  code,
  message: `${person}已經改派，這次帶的${person}${items}沒有採用。其他欄位已儲存`,
});
export const MANAGER_CONTACT_IGNORED = ignoredNotice('manager_reassigned', '管理人員', '通訊地址、電話與電子郵件信箱');
export const MANAGEMENT_MANAGER_CONTACT_IGNORED = ignoredNotice('manager_reassigned', '管理人員', '通訊地址與電話');
export const BROKER_CONTACT_IGNORED = ignoredNotice('broker_reassigned', '經紀人', '電話、通訊住址與地址');
