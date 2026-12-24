import { upgradedTemplateBinding } from '../clause-library';
import { leaseTermDays } from '../lease-family-terms';
import { renewalSourceTermEnd } from '../case-store/renewal';
import type { OrgTx } from '../pg/with-tx';
import { REVIEW_DELIVERY_FIELD_KEYS, taipeiDateOf } from '../review-period';
import type { Contract, ContractFields, LeaseContractFields } from '../types';
import { fieldsForCopy } from './tenant-email';

// 續約草稿帶入上一份契約（#1474，規格 #1471）。以現行範本的新草稿為底，再蓋上上一份已簽完的租賃契約的值。
// 帶入用「不帶入的清單」，不逐欄列舉：契約新增欄位（例如 #1335）時，續約自動帶入，不會漏帶，也不會壞掉。
// 日期一律是 YYYY-MM-DD 字串（台灣日期），用 UTC 計算，不依賴執行環境的時區。

/**
 * 不從上一份契約帶入的欄位。它們由平台在建立草稿時重新帶入，或續約自己決定：
 * - 出租人的核對姓名與 Email、房子的標示（名稱、地址、類型、坪數）、權利範圍、設備附件、分流條件、範本版本：取新草稿的值。
 *   房子的標示記在不動產上，契約從不動產帶入，不取上一份契約的值（使用者 2026-12-24 16:08 UTC）。
 * - 選用條款的快照（clauses）：只帶入勾選了哪幾條，條文重新取平台最新的，見 carryOverRenewalFields。
 * - 租期起迄日：由 renewalDefaultTerm 算。
 * - 審閱交付日（四種寫法，同 review-period.ts）：新契約要重新交付審閱。簽署紀錄與已簽檔案不在 fields 裡。
 * - 現況確認附件：只有轉租案件的租賃契約用，續約的是屋主自租。
 */
export const RENEWAL_NOT_CARRIED_KEYS: readonly string[] = [
  'landlordName',
  'landlordEmail',
  'propertyName',
  'propertyAddress',
  'propertyType',
  'propertySize',
  'rightsScope',
  'equipmentAnnex',
  'routing',
  'statusAnnex',
  'templateId',
  'templateVersion',
  'clauses',
  'startDate',
  'endDate',
  ...REVIEW_DELIVERY_FIELD_KEYS,
];

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDate(date: string): { y: number; m: number; d: number } | null {
  const match = ISO_DATE.exec(date);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d ? { y, m, d } : null;
}

const formatDate = (date: Date): string => date.toISOString().slice(0, 10);

function addDays(date: string, days: number): string {
  const p = parseDate(date);
  if (!p) throw new RangeError(`日期格式必須是有效的 YYYY-MM-DD：${date}`);
  return formatDate(new Date(Date.UTC(p.y, p.m - 1, p.d + days)));
}

/** 加月份。目標月份沒有該日時取當月最後一天（8/31 加 6 個月是 2/28）。 */
function addMonths(date: string, months: number): string {
  const p = parseDate(date);
  if (!p) throw new RangeError(`日期格式必須是有效的 YYYY-MM-DD：${date}`);
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return formatDate(new Date(Date.UTC(y, m - 1, Math.min(p.d, new Date(Date.UTC(y, m, 0)).getUTCDate()))));
}

/**
 * 續約的預設租期：起日是上一份迄日的次日。上一份是整月數時，迄日取相同的月數；不是整月時取相同的天數（含起迄日）。
 * 整月的判斷：上一份起日加 N 個月，剛好是迄日的次日（1 月 1 日到 12 月 31 日是 12 個月；1 月 31 日到 2 月 27 日是 1 個月）。
 * 上一份的起迄日不是有效日期或迄日早於起日時回 null，草稿的租期留空，由屋主自己填。
 */
export function renewalDefaultTerm(previous: { startDate: string; endDate: string }): { startDate: string; endDate: string } | null {
  const start = parseDate(previous.startDate);
  const end = parseDate(previous.endDate);
  if (!start || !end || previous.endDate < previous.startDate) return null;
  const startDate = addDays(previous.endDate, 1);
  const months = parseDate(startDate)!.y * 12 + parseDate(startDate)!.m - (start.y * 12 + start.m);
  if (months > 0 && addMonths(previous.startDate, months) === startDate) return { startDate, endDate: addDays(addMonths(startDate, months), -1) };
  const days = leaseTermDays(previous.startDate, previous.endDate)!;
  return { startDate, endDate: addDays(startDate, days - 1) };
}

/**
 * 到期前建立的續約草稿，起日固定是來源案件迄日的次日，屋主不得改（#1471「定案：續約的起租日」）。
 * 回鎖定的起日；到期後才建立（建立日晚於迄日）或來源案件沒有迄日時回 null，起日得改。迄日當天建立算到期前。
 * 上限（到期後補簽的起租日可選到送簽後幾日）是 #1475 送簽前檢查的事，這裡不處理。
 */
export function renewalStartLocked(createdOn: string, sourceTermEnd: string | null): string | null {
  if (!sourceTermEnd || !parseDate(sourceTermEnd) || createdOn > sourceTermEnd) return null;
  return addDays(sourceTermEnd, 1);
}

/**
 * 續約草稿的欄位：`base` 是現行範本的新草稿（已帶入平台的欄位），`previous` 是上一份契約帶入承租人規則之後的欄位。
 * 上一份的值蓋上新草稿，不帶入的鍵（RENEWAL_NOT_CARRIED_KEYS）留新草稿的值。上一份沒有的新欄位，維持新草稿的預設值。
 * 選用條款：上一份勾了哪幾條就勾哪幾條，條文與範本版本取平台最新的（平台已下架的條款原樣保留）。
 * 租期：預設接在上一份之後，上一份的起迄日算不出來時留新草稿的值。
 */
export function carryOverRenewalFields(base: LeaseContractFields, previous: LeaseContractFields): LeaseContractFields {
  const carried = Object.fromEntries(Object.entries(previous).filter(([key]) => !RENEWAL_NOT_CARRIED_KEYS.includes(key)));
  const term = renewalDefaultTerm(previous);
  const clauses = previous.clauses === undefined ? {} : { clauses: upgradedTemplateBinding({ clauses: previous.clauses }).clauses };
  return { ...base, ...carried, ...clauses, ...(term ?? {}) };
}

/**
 * 讀來源案件目前的租賃契約，組出續約草稿的欄位。承租人取案件現在的承租人，Email 更正過時用更正後的：沿用複製草稿的規則（fieldsForCopy）。
 * 呼叫前必須已鎖住來源案件並確認它有已簽完的租賃契約（renewalBlock）。來源契約只讀，不改。
 */
export async function renewalFieldsFrom(tx: OrgTx, source: { caseId: string; contract: Contract }, base: LeaseContractFields): Promise<LeaseContractFields> {
  if (source.contract.contract_type !== 'lease') throw new Error(`續約的來源契約 ${source.contract.id} 不是租賃契約`);
  const previous = (await fieldsForCopy(tx, source.caseId, source.contract)) as ContractFields as LeaseContractFields;
  return carryOverRenewalFields(base, previous);
}

/**
 * 這份草稿所在的案件是續約案件，而且草稿是到期前建立的：回鎖定的起日，存檔時起日一律改回它。其他情形回 null（起日得改）。
 * 到期前或後以草稿的建立日（台灣日期）對來源案件的租期迄日判斷，不另存旗標。
 */
export async function lockedRenewalStart(tx: OrgTx, caseId: string, createdAt: Date | string): Promise<string | null> {
  const termEnd = await renewalSourceTermEnd(tx, caseId);
  return termEnd === undefined ? null : renewalStartLocked(taipeiDateOf(new Date(createdAt)), termEnd);
}
