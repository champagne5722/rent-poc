// 當事人的地址與電話（公告第二十三點）：租賃類契約共用的標籤、送簽前的缺漏與存草稿的形狀檢查（#1337）。
//
// 住宅租賃契約、包租契約書 v6 與轉租契約書 v5（#1317）用同一份：哪些合約收、資料放哪裡，由 partyContactProfileOf 依合約類型與範本版本決定。
// 資料是 `LeasePartyContact`：租賃合約的出租人在 `fields.partyA`、承租人在 `fields.partyB`（最上層）；包租與轉租放在 `fields.terms.partyA`、`fields.terms.partyB`。
// 包租與轉租的契約另外要寫包租業的營業地址與電話、管理人員的通訊地址、電話與電子郵件信箱（`fields.terms.manager`），規則在 lease-family.ts。
// 公告每一方五項：姓名（名稱）、統一編號（身分證明文件編號）、戶籍地址（營業登記地址）、通訊地址、聯絡電話。
// 統一編號平台不蒐集：線上簽署不印這一格，紙本留空給當事人自己填（deviations.ts 登記）。姓名在 `landlordName`、`tenantName`，由既有的檢查管。
// 「個人或公司」只換標籤，不是契約的約定。通訊地址「同戶籍地址」是畫面的輔助：後端只存實際地址，兩格都要有值。
// 只有純函式與常數，client 端也能引用。

import { partyLabels, type ContractType } from '../labels';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { ADDRESS_MAX, PHONE_PATTERN } from '../mandator-contact-rules';
import { normalizePartyEmail } from '../party-email';
import type { ContractPartyRole, LeasePartyContact, TemplateBinding } from '../types';

/** 一份公告的哪一點用到這一組欄位。條文的文字各照各的公告寫，不放這裡。 */
export interface PartyContactProfile {
  /** 當事人及其基本資料在公告的點次：租賃第二十三點、轉租第二十四點、包租第二十三點。 */
  point: number;
  /** 資料放在合約欄位的最上層（`fields`），還是 `fields.terms`。 */
  at: 'fields' | 'terms';
}

/** 住宅租賃公告第二十三點。 */
export const LEASE_PARTY_CONTACT_PROFILE: PartyContactProfile = { point: 23, at: 'fields' };
/** 住宅包租公告第二十三點（#1317）。 */
export const MASTER_LEASE_PARTY_CONTACT_PROFILE: PartyContactProfile = { point: 23, at: 'terms' };
/** 住宅轉租公告第二十四點（#1317）。 */
export const SUBLEASE_PARTY_CONTACT_PROFILE: PartyContactProfile = { point: 24, at: 'terms' };

/**
 * 這份合約的當事人地址與電話照不照這裡的規則。住宅租賃契約的每個版本都照；包租從 v6 起、轉租從 v5 起才照（#1317）。
 * 包租 v5 以下與轉租 v4 以下的 `terms` 照舊存，不檢查形狀，也不列缺漏。
 */
export function partyContactProfileOf(type: ContractType, binding: TemplateBinding): PartyContactProfile | null {
  if (type === 'lease') return LEASE_PARTY_CONTACT_PROFILE;
  if (!usesAgreedTerms(type, binding)) return null;
  if (type === 'master_lease') return MASTER_LEASE_PARTY_CONTACT_PROFILE;
  return type === 'sublease' ? SUBLEASE_PARTY_CONTACT_PROFILE : null;
}

export const PARTY_KIND_OPTIONS = [
  { value: 'person', label: '個人' },
  { value: 'company', label: '公司' },
] as const;

const TITLES = partyLabels('lease');
/** 一方當事人三項的名稱。包租與轉租用自己的稱謂（lease-family.ts）。 */
export const partyContactLabelsOf = (title: string) => ({
  registeredAddress: { person: `${title}戶籍地址`, company: `${title}營業登記地址` },
  mailingAddress: `${title}通訊地址`,
  phone: `${title}聯絡電話`,
});

/** 缺漏的名稱，也是 `field` 值。這裡是住宅租賃的出租人與承租人；包租與轉租的在 lease-family.ts 的 LEASE_FAMILY_CONTACT_LABELS。 */
export const PARTY_CONTACT_LABELS = { lessor: partyContactLabelsOf(TITLES.partyA), lessee: partyContactLabelsOf(TITLES.partyB) } as const;

const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/** 一方當事人還沒填的項目。 */
export function onePartyContactIssues(contact: LeasePartyContact | undefined, labels: ReturnType<typeof partyContactLabelsOf>): string[] {
  const missing: string[] = [];
  if (!filled(contact?.registeredAddress)) missing.push(labels.registeredAddress[contact?.kind === 'company' ? 'company' : 'person']);
  if (!filled(contact?.mailingAddress)) missing.push(labels.mailingAddress);
  if (!filled(contact?.phone)) missing.push(labels.phone);
  return missing;
}

/** 送簽前的缺漏：承租人在前、出租人在後（公告第二十三點（一）承租人、（二）出租人）。公司也要通訊地址。 */
export function partyContactIssues(input: { partyA?: LeasePartyContact; partyB?: LeasePartyContact }): string[] {
  return [...onePartyContactIssues(input.partyB, PARTY_CONTACT_LABELS.lessee), ...onePartyContactIssues(input.partyA, PARTY_CONTACT_LABELS.lessor)];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KEYS = ['kind', 'registeredAddress', 'mailingAddress', 'phone'] as const;

/**
 * 存草稿時一方的聯絡資料的形狀檢查：不認得的欄位、不認得的選項、過長的地址與格式不對的電話都回說明。
 * 只看形狀，填沒填完由送簽前的檢查擋。null 與空字串是清除。回 null 是沒問題。
 * `titles` 是這份契約的稱謂，沒帶時是住宅租賃的出租人與承租人。
 */
export function partyContactInputError(value: unknown, role: ContractPartyRole, titles: { partyA: string; partyB: string } = TITLES): string | null {
  if (value === undefined || value === null) return null;
  const title = role === 'party_a' ? titles.partyA : titles.partyB;
  if (!isRecord(value)) return `${title}的聯絡資料格式有誤`;
  const company = value.kind === 'company';
  for (const [key, v] of Object.entries(value)) {
    if (!(KEYS as readonly string[]).includes(key)) return `${title}的聯絡資料有不認得的欄位`;
    if (v === null || v === undefined) continue;
    if (key === 'kind') {
      if (v !== 'person' && v !== 'company') return `${title}的個人或公司選項有誤`;
      continue;
    }
    const label = key === 'phone' ? '聯絡電話' : key === 'mailingAddress' ? '通訊地址' : company ? '營業登記地址' : '戶籍地址';
    if (typeof v !== 'string') return `${title}的${label}必須是文字`;
    if (key === 'phone') {
      if (v.trim() !== '' && !PHONE_PATTERN.test(v.trim())) return `${title}的${label}格式有誤`;
    } else if ([...v].length > ADDRESS_MAX) {
      return `${title}的${label}最多 ${ADDRESS_MAX} 字`;
    }
  }
  return null;
}

/**
 * 更換承租人時，前一位承租人的聯絡資料（戶籍或營業登記地址、通訊地址、電話、個人或公司）一起清掉，不留給新的承租人（#1337，同 #1268 的換人規則）。
 * 出租人的聯絡資料不動。沒有 `partyB` 時原樣回傳同一個物件。
 */
export function withoutLesseeContact<F extends object>(fields: F): F {
  if (!('partyB' in fields)) return fields;
  const { partyB: _previous, ...rest } = fields as F & { partyB?: LeasePartyContact }; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest as F;
}

/** 比對用的 Email：去掉前後空白、不分大小寫。空白與格式不對的（例如打到一半的 `abc@`）都是空字串，當成還沒填（#1492）。 */
const emailKey = (email: string | undefined): string => normalizePartyEmail(email ?? '') ?? '';

const CONTACT_ITEMS = ['registeredAddress', 'mailingAddress', 'phone'] as const;
/** 地址與電話三項的鍵。 */
export type LesseeContactItem = (typeof CONTACT_ITEMS)[number];
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 換人判斷用到的欄位。`partyBEmail` 與 `partyBNewItems` 只在 Email 空白的期間存在，由伺服器寫（見 settleLesseeContact）。 */
export interface LesseeContactFields {
  tenantEmail: string;
  partyB?: LeasePartyContact;
  partyBEmail?: string;
  partyBNewItems?: readonly LesseeContactItem[];
}

/** 只有伺服器能寫的兩個鍵。存檔請求帶的值丟掉，複製與續約不帶。 */
export const LESSEE_EMAIL_BLANK_KEYS = ['partyBEmail', 'partyBNewItems'] as const;

/** 拿掉 Email 空白期間的記錄。沒有記錄時回傳同一個物件。 */
export function withoutLesseeBlankRecord<F extends object>(fields: F): F {
  if (!LESSEE_EMAIL_BLANK_KEYS.some((key) => key in fields)) return fields;
  const { partyBEmail: _email, partyBNewItems: _items, ...rest } = fields as F & Partial<LesseeContactFields>; // eslint-disable-line @typescript-eslint/no-unused-vars
  return rest as F;
}

const hasContact = (contact: LeasePartyContact | undefined): boolean => contact !== undefined && Object.keys(contact).length > 0;

/**
 * 草稿存檔時，承租人聯絡資料跟著「是不是同一位承租人」處理（#1337）。回新的欄位，與這次有沒有因為換人清掉聯絡資料（給前端重讀草稿用）。
 * `stored` 必須是已帶入案件更正後 Email 的那一份（更正 Email 不算換人，聯絡資料保留，見 tenant-email.ts）。`next` 帶的記錄一律丟掉，只認 `stored` 的。
 * 格式不對的 Email 和空白同樣處理（#1492）。
 * - Email 變空白不算換人：資料留著，同時在 `partyBEmail` 記下原本的 Email。空白期間每次存檔都保留這個記錄，
 *   並在 `partyBNewItems` 記下空白期間新填了地址與電話的哪幾項（只記項目名稱，不多存一份前一位的資料）。
 * - 空白之後填回同一個 Email（大小寫與前後空白不同也一樣）：資料全部保留，拿掉記錄。
 * - 空白之後填另一個，或 Email 直接換成另一個：換人。戶籍或營業登記地址、通訊地址、電話三項各自判斷：這次新填的（和存著的不同）
 *   與空白期間新填的屬於新的人，留下；其餘是前一位的，清掉。個人或公司的選擇：三項裡有任一項留下，用請求的值，否則一起清掉。
 *   整理後沒有任何內容時拿掉 `partyB`。拿掉記錄。
 * - 從來沒有 Email（沒有記錄、存著的也是空白）的草稿第一次填：不算換人，資料保留。
 * 沒有聯絡資料要護的時候（`next.partyB` 沒有內容）不記，記著的也一併拿掉。
 */
export function settleLesseeContact<F extends LesseeContactFields>(stored: F, next: F): { fields: F; cleared: boolean } {
  const nextKey = emailKey(next.tenantEmail);
  const storedKey = emailKey(stored.tenantEmail);
  const base = withoutLesseeBlankRecord(next);
  const previous = stored.partyB ?? {};
  const newItems = CONTACT_ITEMS.filter((item) => {
    const value = trimmed(base.partyB?.[item]);
    return value !== '' && (value !== trimmed(previous[item]) || stored.partyBNewItems?.includes(item) === true);
  });
  const rememberedEmail = storedKey !== '' ? stored.tenantEmail.trim() : stored.partyBEmail;
  if (nextKey === '') {
    if (!hasContact(base.partyB) || rememberedEmail === undefined) return { fields: base, cleared: false };
    return { fields: { ...base, partyBEmail: rememberedEmail, ...(newItems.length > 0 ? { partyBNewItems: newItems } : {}) }, cleared: false };
  }
  const rememberedKey = emailKey(rememberedEmail);
  if (rememberedKey === '' || rememberedKey === nextKey || base.partyB === undefined) return { fields: base, cleared: false };
  // 只有「個人或公司」時，清掉的是那個選擇，也要回報（#1492）
  if (newItems.length === 0) return { fields: withoutLesseeContact(base), cleared: hasContact(base.partyB) || CONTACT_ITEMS.some((item) => trimmed(previous[item]) !== '') };
  const cleared = CONTACT_ITEMS.some((item) => trimmed(previous[item]) !== '' && !newItems.includes(item));
  // 三項裡沒有前一位的：全部是新填的，原樣
  if (CONTACT_ITEMS.every((item) => newItems.includes(item) || trimmed(base.partyB?.[item]) === '')) return { fields: base, cleared };
  const kept: Record<string, unknown> = Object.fromEntries(newItems.map((item) => [item, base.partyB?.[item]]));
  if (base.partyB.kind !== undefined) kept.kind = base.partyB.kind;
  return { fields: { ...base, partyB: kept as LeasePartyContact }, cleared };
}

/** 整理存檔的聯絡資料：去掉 null 與空字串、前後空白。格式已先經 partyContactInputError 檢查。 */
export function normalizePartyContact(value: Record<string, unknown>): LeasePartyContact {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (trimmed !== '') out[key] = trimmed;
  }
  return out as LeasePartyContact;
}
