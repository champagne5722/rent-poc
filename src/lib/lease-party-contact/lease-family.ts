// 包租契約書 v6 與轉租契約書 v5 的當事人與管理人員的聯絡資料（#1317，包租公告第二十三點、轉租公告第二十四點）：
// 標籤（也是缺漏的 `field`）、送簽前的缺漏、存草稿的形狀檢查，與更換轉租承租人時的清除。
//
// 資料在 `fields.terms`：`partyA`、`partyB` 與 `manager`。個人那一方是包租的出租人（甲方）、轉租的承租人（乙方），包租業是另一方。
// 個人那一方的三項規則和住宅租賃契約共用（terms.ts）。包租業的公司名稱、統一編號、登記證字號與管理人員的姓名、證書字號由平台帶入（practice-platform-fields.ts），
// 由既有的檢查管，這裡不列。包租業的代表人姓名、轉租承租人的通訊地址也已經有檢查（contract-types/lease-family.ts、sublease.ts），這裡不重複列。
// 兩份公告的個人那一方都沒有列身分證統一編號，契約不印，平台也不蒐集。
// 只有純函式與常數，client 端也能引用。

import type { LeaseFamilyNewType } from '../contract-types/lease-family';
import { partyLabels, TERMS } from '../labels';
import { MANAGER_TITLE } from '../labels/management-wizard-labels';
import { SUBLEASE_MAILING_ADDRESS_LABEL } from '../labels/lease-family-labels';
import { ADDRESS_MAX, PHONE_PATTERN } from '../mandator-contact-rules';
import { normalizePartyEmail } from '../party-email';
import type { LeaseFamilyTerms, LeaseManagerContact, LeasePartyContact, SubleaseContractFields } from '../types';
import { normalizePartyContact, onePartyContactIssues, partyContactInputError, partyContactLabelsOf, settleLesseeContact, withoutLesseeBlankRecord, type LesseeContactFields } from './terms';

/** 個人那一方與包租業各在 `terms` 的哪一個鍵。 */
export const LEASE_FAMILY_SIDES = {
  master_lease: { person: 'partyA', operator: 'partyB' },
  sublease: { person: 'partyB', operator: 'partyA' },
} as const;

const OPERATOR = TERMS.masterLessor;

/** 缺漏的名稱，也是 `field` 值。轉租承租人的通訊地址沿用既有檢查的名稱（「次承租人通訊地址」）。 */
export const LEASE_FAMILY_CONTACT_LABELS = {
  person: {
    master_lease: partyContactLabelsOf(partyLabels('master_lease').partyA),
    sublease: { ...partyContactLabelsOf(partyLabels('sublease').partyB), mailingAddress: SUBLEASE_MAILING_ADDRESS_LABEL },
  },
  operator: { registeredAddress: `${OPERATOR}營業地址`, phone: `${OPERATOR}聯絡電話` },
  manager: { mailingAddress: `${MANAGER_TITLE}通訊地址`, phone: `${MANAGER_TITLE}聯絡電話`, email: `${MANAGER_TITLE}電子郵件信箱` },
} as const;

const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/** 送簽前的缺漏，順序照公告：個人那一方、包租業、管理人員。轉租承租人的通訊地址由既有的檢查列，這裡不列。 */
export function leaseFamilyContactIssues(type: LeaseFamilyNewType, terms: LeaseFamilyTerms | undefined): string[] {
  const { person, operator } = LEASE_FAMILY_SIDES[type];
  const L = LEASE_FAMILY_CONTACT_LABELS;
  const missing: string[] = onePartyContactIssues(terms?.[person], L.person[type]).filter((label) => label !== SUBLEASE_MAILING_ADDRESS_LABEL);
  if (!filled(terms?.[operator]?.registeredAddress)) missing.push(L.operator.registeredAddress);
  if (!filled(terms?.[operator]?.phone)) missing.push(L.operator.phone);
  for (const key of ['mailingAddress', 'phone', 'email'] as const) if (!filled(terms?.manager?.[key])) missing.push(L.manager[key]);
  return missing;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const EMAIL_MAX = 254;
/** 欄位的中文名稱。平台帶入的鍵（公司名稱、統一編號等）請求也會原樣帶回來，所以收，值之後由平台覆蓋。 */
const OPERATOR_KEYS: Readonly<Record<string, string>> = {
  registeredAddress: '營業地址', mailingAddress: '通訊地址', phone: '聯絡電話', representative: '代表人姓名',
  entityName: '公司名稱', taxId: '統一編號', licenseNo: '登記證字號', signatoryName: '簽署人姓名',
};
const MANAGER_KEYS: Readonly<Record<string, string>> = { mailingAddress: '通訊地址', phone: '聯絡電話', email: '電子郵件信箱', name: '姓名', certificateNo: '證書字號' };

function groupInputError(value: unknown, title: string, keys: Readonly<Record<string, string>>): string | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return `${title}的聯絡資料格式有誤`;
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(keys, key)) return `${title}的聯絡資料有不認得的欄位`;
    if (v === null || v === undefined) continue;
    if (typeof v !== 'string') return `${title}的${keys[key]}必須是文字`;
    const text = v.trim();
    if (key === 'phone' && text !== '' && !PHONE_PATTERN.test(text)) return `${title}的${keys[key]}格式有誤`;
    if (key === 'email' && text !== '' && (text.length > EMAIL_MAX || normalizePartyEmail(text) === null)) return `${title}的${keys[key]}格式有誤`;
    if ([...text].length > ADDRESS_MAX) return `${title}的${keys[key]}最多 ${ADDRESS_MAX} 字`;
  }
  return null;
}

/** 存草稿時 `terms` 裡三組聯絡資料的形狀檢查。只看形狀，填沒填完由送簽前的檢查擋。null 與空字串是清除。回 null 是沒問題。 */
export function leaseFamilyContactInputError(type: LeaseFamilyNewType, terms: unknown): string | null {
  if (terms === undefined || terms === null) return null;
  if (!isRecord(terms)) return '合約的約定事項格式有誤';
  const { person, operator } = LEASE_FAMILY_SIDES[type];
  return (
    partyContactInputError(terms[person], person === 'partyA' ? 'party_a' : 'party_b', partyLabels(type)) ??
    groupInputError(terms[operator], OPERATOR, OPERATOR_KEYS) ??
    groupInputError(terms.manager, MANAGER_TITLE, MANAGER_KEYS)
  );
}

/** 整理存檔的三組聯絡資料：去掉 null、空字串與前後空白，整理後是空的那一組拿掉。`terms` 的其他鍵不動。格式已先檢查過。 */
export function normalizeLeaseFamilyContacts(terms: LeaseFamilyTerms | null | undefined): LeaseFamilyTerms | undefined {
  if (!terms) return undefined;
  const next: Record<string, unknown> = { ...terms };
  for (const key of ['partyA', 'partyB', 'manager'] as const) {
    if (!(key in next)) continue;
    const group = isRecord(next[key]) ? normalizePartyContact(next[key]) : {};
    if (Object.keys(group).length > 0) next[key] = group;
    else delete next[key];
  }
  return next as LeaseFamilyTerms;
}

const MANAGER_CONTACT_ITEMS = ['mailingAddress', 'phone', 'email'] as const;

/** 存草稿回應的 `manager_contact_ignored`：管理人員已經改派，請求帶的是前一位的聯絡資料，沒有採用（#1492）。 */
export interface ManagerContactIgnored {
  code: 'manager_reassigned';
  message: string;
}
export const MANAGER_CONTACT_IGNORED: ManagerContactIgnored = {
  code: 'manager_reassigned',
  message: `管理人員已經改派，這次帶的管理人員通訊地址、電話與電子郵件信箱沒有採用。其他欄位已儲存`,
};

/**
 * 管理人員的姓名與證書字號只由平台依指派寫（practice-platform-fields.ts）：請求帶的值丟掉，保留存著的。
 * 平台拿存著的證書字號判斷有沒有換人，請求改得動的話，亂填一個值就會被當成換人而清掉聯絡資料。
 *
 * 請求帶的證書字號和存著的不同時，請求是改派之前的舊內容（例如另一個分頁）：地址、電話與信箱是前一位的，也丟掉，保留存著的。
 * 請求沒有帶證書字號、或還沒指派（存著的是空的）時，聯絡資料照請求的。
 * `ignored` 只在請求的地址、電話或信箱因此沒有採用時才有，由存檔的回應帶給前端，前端收到後重讀草稿（#1492）。
 */
export function keepManagerIdentity(stored: LeaseFamilyTerms | undefined, next: LeaseFamilyTerms | undefined): { terms: LeaseFamilyTerms | undefined; ignored: ManagerContactIgnored | null } {
  const sent = next?.manager?.certificateNo;
  const stale = filled(sent) && filled(stored?.manager?.certificateNo) && sent !== stored?.manager?.certificateNo;
  const { name: _name, certificateNo: _certificateNo, ...contact } = (stale ? stored : next)?.manager ?? {}; // eslint-disable-line @typescript-eslint/no-unused-vars
  const manager: LeaseManagerContact = { ...contact };
  for (const key of ['name', 'certificateNo'] as const) {
    const value = stored?.manager?.[key];
    if (value !== undefined) manager[key] = value;
  }
  const { manager: _manager, ...rest } = next ?? {}; // eslint-disable-line @typescript-eslint/no-unused-vars
  const terms: LeaseFamilyTerms = { ...rest, ...(Object.keys(manager).length > 0 ? { manager } : {}) };
  // 請求帶的和存著的相同時沒有東西沒採用，不回報
  const ignored = stale && MANAGER_CONTACT_ITEMS.some((key) => (next?.manager?.[key] ?? '') !== (stored?.manager?.[key] ?? ''));
  return { terms: next || Object.keys(terms).length > 0 ? terms : undefined, ignored: ignored ? MANAGER_CONTACT_IGNORED : null };
}

/**
 * 別份契約存的聯絡資料，帶入新草稿前只留合得上形狀的項目：舊版本存檔時不檢查形狀，格式不對的值帶進來會讓新草稿存不了檔。
 * 沒有任何一項時回 undefined。
 */
export function carriedContact<K extends string>(source: unknown, keys: readonly K[]): Partial<Record<K, string>> | undefined {
  if (!isRecord(source)) return undefined;
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const value = source[key];
    if (!filled(value) || groupInputError({ [key]: value }, '', { ...OPERATOR_KEYS, ...MANAGER_KEYS }) !== null) continue;
    out[key] = (value as string).trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 指派了和草稿記的不同的管理人員（或第一次指派）之後，`terms.manager` 的內容（#1317）。同一位時不用這個函式，使用者改過或清掉的值不再帶入。
 * - 換成另一位（草稿已有別人的證書字號）：前一位的地址、電話與信箱清掉，不留給新的管理人員，改用帶入的值。
 * - 第一次指派（草稿還沒有證書字號）：已經填的保留，空的帶入。
 */
export function assignedManagerContact(stored: LeaseManagerContact | undefined, assigned: { name: string; certificateNo: string }, from: Pick<LeaseManagerContact, 'mailingAddress' | 'phone' | 'email'>): LeaseManagerContact {
  const kept: LeaseManagerContact = stored && !filled(stored.certificateNo) ? stored : {};
  const next: LeaseManagerContact = { name: assigned.name, certificateNo: assigned.certificateNo };
  for (const key of ['mailingAddress', 'phone', 'email'] as const) {
    const value = filled(kept[key]) ? kept[key] : from[key];
    if (filled(value)) next[key] = value;
  }
  return next;
}

/**
 * 轉租草稿存檔時，承租人的聯絡資料（`terms.partyB`）跟著「是不是同一位承租人」處理，規則和住宅租賃契約相同（settleLesseeContact）。
 * 包租契約的出租人由申請決定，不會換，不用這個函式。
 */
export function settleSublesseeContact(stored: SubleaseContractFields, next: SubleaseContractFields): { fields: SubleaseContractFields; cleared: boolean } {
  const person = LEASE_FAMILY_SIDES.sublease.person;
  const lifted = ({ tenantEmail, terms, partyBEmail, partyBNewItems }: SubleaseContractFields): LesseeContactFields => ({ tenantEmail, ...(terms?.[person] ? { partyB: terms[person] } : {}), partyBEmail, partyBNewItems });
  const settled = settleLesseeContact(lifted(stored), lifted(next));
  const { partyB, partyBEmail, partyBNewItems } = settled.fields;
  const { [person]: _contact, ...terms } = next.terms ?? {}; // eslint-disable-line @typescript-eslint/no-unused-vars
  const merged: LeaseFamilyTerms = { ...terms, ...(partyB ? { [person]: partyB } : {}) };
  return {
    fields: {
      ...withoutLesseeBlankRecord(next),
      ...(next.terms || partyB ? { terms: merged } : {}),
      ...(partyBEmail === undefined ? {} : { partyBEmail }),
      ...(partyBNewItems === undefined ? {} : { partyBNewItems }),
    },
    cleared: settled.cleared,
  };
}
