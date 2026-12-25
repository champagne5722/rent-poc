// 當事人的地址與電話（公告第二十三點）：租賃類契約共用的標籤、送簽前的缺漏與存草稿的形狀檢查（#1337）。
//
// 住宅租賃契約 v7 先用。包租與轉租（#1317）之後用同一份：哪些合約類型收，由 partyContactProfileOf 決定。
// 資料是 `LeasePartyContact`：租賃合約的出租人在 `fields.partyA`、承租人在 `fields.partyB`（最上層）；包租與轉租放在 `fields.terms.partyA`、`fields.terms.partyB`，
// #1317 把存取位置接上來，不另做一套規則。
// 公告每一方五項：姓名（名稱）、統一編號（身分證明文件編號）、戶籍地址（營業登記地址）、通訊地址、聯絡電話。
// 統一編號平台不蒐集：線上簽署不印這一格，紙本留空給當事人自己填（deviations.ts 登記）。姓名在 `landlordName`、`tenantName`，由既有的檢查管。
// 「個人或公司」只換標籤，不是契約的約定。通訊地址「同戶籍地址」是畫面的輔助：後端只存實際地址，兩格都要有值。
// 只有純函式與常數，client 端也能引用。

import { partyLabels, type ContractType } from '../labels';
import { ADDRESS_MAX, PHONE_PATTERN } from '../mandator-contact-rules';
import type { ContractPartyRole, LeasePartyContact } from '../types';

/** 一份公告的哪一點用到這一組欄位。條文的文字各照各的公告寫，不放這裡。 */
export interface PartyContactProfile {
  /** 當事人及其基本資料在公告的點次：租賃第二十三點、轉租第二十四點、包租第二十三點。 */
  point: number;
}

/** 住宅租賃公告第二十三點。 */
export const LEASE_PARTY_CONTACT_PROFILE: PartyContactProfile = { point: 23 };

/** 這種合約有沒有當事人地址與電話的欄位。#1317 在這裡加上包租與轉租。 */
export function partyContactProfileOf(type: ContractType): PartyContactProfile | null {
  return type === 'lease' ? LEASE_PARTY_CONTACT_PROFILE : null;
}

export const PARTY_KIND_OPTIONS = [
  { value: 'person', label: '個人' },
  { value: 'company', label: '公司' },
] as const;

const TITLES = partyLabels('lease');
const labelsOf = (title: string) => ({
  registeredAddress: { person: `${title}戶籍地址`, company: `${title}營業登記地址` },
  mailingAddress: `${title}通訊地址`,
  phone: `${title}聯絡電話`,
});

/** 缺漏的名稱，也是 `field` 值。稱謂用住宅租賃的出租人與承租人；包租與轉租接上時（#1317）依合約類型換稱謂。 */
export const PARTY_CONTACT_LABELS = { lessor: labelsOf(TITLES.partyA), lessee: labelsOf(TITLES.partyB) } as const;

const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

function issuesOf(contact: LeasePartyContact | undefined, labels: ReturnType<typeof labelsOf>): string[] {
  const missing: string[] = [];
  if (!filled(contact?.registeredAddress)) missing.push(labels.registeredAddress[contact?.kind === 'company' ? 'company' : 'person']);
  if (!filled(contact?.mailingAddress)) missing.push(labels.mailingAddress);
  if (!filled(contact?.phone)) missing.push(labels.phone);
  return missing;
}

/** 送簽前的缺漏：承租人在前、出租人在後（公告第二十三點（一）承租人、（二）出租人）。公司也要通訊地址。 */
export function partyContactIssues(input: { partyA?: LeasePartyContact; partyB?: LeasePartyContact }): string[] {
  return [...issuesOf(input.partyB, PARTY_CONTACT_LABELS.lessee), ...issuesOf(input.partyA, PARTY_CONTACT_LABELS.lessor)];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KEYS = ['kind', 'registeredAddress', 'mailingAddress', 'phone'] as const;

/**
 * 存草稿時一方的聯絡資料的形狀檢查：不認得的欄位、不認得的選項、過長的地址與格式不對的電話都回說明。
 * 只看形狀，填沒填完由送簽前的檢查擋。null 與空字串是清除。回 null 是沒問題。
 */
export function partyContactInputError(value: unknown, role: ContractPartyRole): string | null {
  if (value === undefined || value === null) return null;
  const title = role === 'party_a' ? TITLES.partyA : TITLES.partyB;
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

const emailKey = (email: string | undefined): string => (email ?? '').trim().toLowerCase();

const CONTACT_ITEMS = ['registeredAddress', 'mailingAddress', 'phone'] as const;
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * 草稿存檔時，承租人的 Email 換成另一個（換了一位承租人）：前一位的聯絡資料不留給新的承租人（#1337）。
 * 逐項和存著的比對：戶籍或營業登記地址、通訊地址、電話裡，和存著的相同的清掉，新填的留下。
 * 個人或公司的選擇：三項裡有任一項是新填的，用請求的值；沒有新填的，三項與選擇一起清掉。整理後沒有任何內容時拿掉 `partyB`。
 * 原本沒有 Email、後來才填，不算換人。Email 只有大小寫或前後空白不同也不算換人。
 * 這裡的 `stored` 必須是已帶入案件更正後 Email 的那一份（更正 Email 不算換人，聯絡資料保留，見 tenant-email.ts）。
 */
export function clearLesseeContactOnChange<F extends { tenantEmail: string; partyB?: LeasePartyContact }>(stored: F, next: F): F {
  if (emailKey(stored.tenantEmail) === '' || emailKey(stored.tenantEmail) === emailKey(next.tenantEmail) || next.partyB === undefined) return next;
  const previous = stored.partyB ?? {};
  const kept: Record<string, unknown> = {};
  for (const item of CONTACT_ITEMS) {
    if (trimmed(next.partyB[item]) !== '' && trimmed(next.partyB[item]) !== trimmed(previous[item])) kept[item] = next.partyB[item];
  }
  if (Object.keys(kept).length === 0) return withoutLesseeContact(next);
  // 和存著的相同的項目一項也沒有：全部是新填的，原樣
  if (CONTACT_ITEMS.every((item) => item in kept || trimmed(next.partyB?.[item]) === '')) return next;
  if (next.partyB.kind !== undefined) kept.kind = next.partyB.kind;
  return { ...next, partyB: kept as LeasePartyContact };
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
