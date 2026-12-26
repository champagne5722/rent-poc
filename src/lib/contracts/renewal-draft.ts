import { upgradedTemplateBinding } from '../clause-library';
import { leaseTermDays } from '../lease-family-terms';
import { renewalSourceTermEnd } from '../case-store/renewal';
import { dbNow } from '../pg/clock';
import type { OrgTx } from '../pg/with-tx';
import { isCalendarDate, REVIEW_DELIVERY_FIELD_KEYS, taipeiDateOf } from '../review-period';
import type { Contract, ContractFields, LeaseContractFields } from '../types';
import { fieldsForCopy } from './tenant-email';

// 續約草稿帶入上一份契約（#1474，規格 #1471）。以現行範本的新草稿為底，再蓋上上一份已簽完的租賃契約的值。
// 帶入用「不帶入的清單」，不逐欄列舉：契約新增欄位（例如 #1335）時，續約自動帶入，不會漏帶，也不會壞掉。
// 日期一律是 YYYY-MM-DD 字串（台灣日期），用 UTC 計算，不依賴執行環境的時區。

/**
 * 續約時每一個鍵取哪一份的值，這張表是唯一的正本（#1475 第 8 項）。new_draft：取新草稿的值；previous：取上一份契約的值。
 * 新草稿多了一個鍵時，必須在這裡分類：case-renewal-carry-over.route.test.ts 用正式的建立路徑取新草稿的全部鍵，沒有分類的鍵讓測試失敗。
 * 只存在於上一份契約、這張表沒有的鍵照帶（例如範本不認得的鍵）。
 * 限制：分類測試只涵蓋全新草稿一建立就有的鍵。之後才因屋主編輯出現的鍵（全新草稿沒有、上一份契約有）不在測試範圍內，照上一份帶入；
 * 這種鍵要改成取新草稿的值時，必須自己加進這張表。
 *
 * new_draft 的鍵由平台在建立草稿時重新帶入，或續約自己決定：
 * - 出租人的核對姓名與 Email、房子的標示（名稱、地址、類型、坪數）、權利範圍、設備附件、分流條件、範本版本：取新草稿的值。
 *   房子的標示記在不動產上，契約從不動產帶入，不取上一份契約的值（使用者 2026-12-24 16:08 UTC）。
 * - 登記標示（premises）：由 withPremisesMark 從物件帶入（#1481）。物件現在沒有登記標示時，新草稿沒有這個鍵，續約草稿也沒有，不帶上一份的舊值。
 * - 選用條款的快照（clauses）：只帶入勾選了哪幾條，條文重新取平台最新的，見 carryOverRenewalFields。
 * - 租期起迄日：由 renewalDefaultTerm 算。
 * - 審閱交付日（四種寫法，同 review-period.ts）：新契約要重新交付審閱。簽署紀錄與已簽檔案不在 fields 裡。
 * - 現況確認附件：只有轉租案件的租賃契約用，續約的是屋主自租。
 * - 專有部分建號（propertyBuildingNo，#1337）：和房子的地址一樣記在不動產上，契約從不動產帶入，取新草稿的值。
 * previous 的鍵是雙方約定的條件與承租人：承租人的姓名與 Email、聯絡資料、租金、押金、繳款日、特約、公告要雙方選的項目。
 * 位置格局示意圖（layoutDiagramId，#1337）跟著租賃範圍走，取上一份的值：續約沿用同一張圖（和上一份引用同一個資料列，還有契約引用時不刪）。
 * 租賃標的的契約項目（premisesTerms，#1337）取上一份的值，但有無他項權利與查封每次重新確認，不帶入（RENEWAL_RECONFIRM_PREMISES_TERMS_KEYS）：
 * 租賃範圍、車位使用時間與其他是雙方約定的條件，和租金同類；他項權利與查封是房子當時的狀態，隔了一期可能已經不同。
 * 出租人的聯絡資料（partyA，#1337）取上一份的值：續約案件的出租人成員和來源案件是同一位（createRenewalCaseDraft），屋主自管的租賃契約，平台沒有這位屋主地址與電話的來源，上一份是最新的資料（業者代管的租賃契約建立草稿時從委託管理契約帶入；續約只屋主自管，所以沒有這條路徑）。
 * 承租人的聯絡資料（partyB）本來就取上一份的值；承租人的 Email 被案件更正過時，只換 Email，聯絡資料保留（更正不算換人，#1337）。
 * partyBEmail 與 partyBNewItems 是承租人 Email 空白期間草稿存檔的暫存記錄，不帶入（取新草稿的，新草稿沒有這個鍵）。
 * 租金支付、費用與稅費（paymentTerms，#1336）是雙方約定的條件，和租金、繳款日同類，取上一份的值。其中的收款帳號不在合約欄位，只帶遮罩與版本號，
 * 完整帳號由建立續約草稿的路徑用 preparePayeeCopy 取得、草稿列建立之後由它的 commit 寫入（create-draft.ts、payee-account.ts）。
 * 附件一「租賃標的現況確認書」（conditionAnnex）與附件三「承租人負責修繕項目及範圍確認書」（tenantRepairAnnex）取上一份的內容，業者能改；
 * 填表日期（filledOn）不帶入，留空白由送簽前檢查列出：那是上一次填表的日子，帶過來會讓舊的屋況看起來是這次確認的（#1492，RENEWAL_BLANK_DATE_ANNEX_KEYS）。
 */
export const RENEWAL_KEY_SOURCE: Readonly<Record<string, 'new_draft' | 'previous'>> = {
  landlordName: 'new_draft',
  landlordEmail: 'new_draft',
  propertyName: 'new_draft',
  propertyAddress: 'new_draft',
  propertyType: 'new_draft',
  propertySize: 'new_draft',
  premises: 'new_draft',
  propertyBuildingNo: 'new_draft',
  rightsScope: 'new_draft',
  equipmentAnnex: 'new_draft',
  routing: 'new_draft',
  statusAnnex: 'new_draft',
  templateId: 'new_draft',
  templateVersion: 'new_draft',
  clauses: 'new_draft',
  startDate: 'new_draft',
  endDate: 'new_draft',
  ...Object.fromEntries(REVIEW_DELIVERY_FIELD_KEYS.map((key) => [key, 'new_draft' as const])),
  tenantName: 'previous',
  tenantEmail: 'previous',
  partyB: 'previous',
  partyBEmail: 'new_draft',
  partyBNewItems: 'new_draft',
  partyA: 'previous',
  premisesTerms: 'previous',
  layoutDiagramId: 'previous',
  rent: 'previous',
  deposit: 'previous',
  payDay: 'previous',
  extra: 'previous',
  leaseTerms: 'previous',
  paymentTerms: 'previous',
  conditionAnnex: 'previous',
  tenantRepairAnnex: 'previous',
};

/** 續約時每次重新確認、不從上一份帶入的租賃標的項目：有無他項權利與種類、有無查封登記（#1337）。 */
export const RENEWAL_RECONFIRM_PREMISES_TERMS_KEYS: readonly string[] = ['encumbrance', 'encumbranceKind', 'seizure'];

/** 內容取上一份、填表日期不帶入的附件（#1492）。 */
export const RENEWAL_BLANK_DATE_ANNEX_KEYS = ['conditionAnnex', 'tenantRepairAnnex'] as const;

/** 不從上一份契約帶入的鍵：RENEWAL_KEY_SOURCE 裡取新草稿的那些。 */
export const RENEWAL_NOT_CARRIED_KEYS: readonly string[] = Object.keys(RENEWAL_KEY_SOURCE).filter((key) => RENEWAL_KEY_SOURCE[key] === 'new_draft');

const formatDate = (date: Date): string => date.toISOString().slice(0, 10);

/** 拆 YYYY-MM-DD。日期的有效性判斷共用 review-period.ts 的 isCalendarDate，不另寫一份。 */
function parseDate(date: string): { y: number; m: number; d: number } | null {
  if (!isCalendarDate(date)) return null;
  const [y, m, d] = date.split('-').map(Number);
  return { y, m, d };
}

/** YYYY-MM-DD 加減天數（UTC 計算）。續約的日期都用這一個，不另寫一份。 */
export function addDays(date: string, days: number): string {
  const p = parseDate(date);
  if (!p) throw new RangeError(`日期格式必須是有效的 YYYY-MM-DD：${date}`);
  return formatDate(new Date(Date.UTC(p.y, p.m - 1, p.d + days)));
}

/**
 * 以月定期間的末日，民法第 121 條第 2 項：以最後之月與起算日相當日之前一日為末日；最後之月沒有相當日時，以該月的月底為末日。
 * 起日加 N 個月：該月有相當日時，末日是相當日的前一日（1 月 1 日起 12 個月，末日 12 月 31 日）；沒有相當日時，末日是該月月底
 * （8 月 31 日起 6 個月，末日是隔年 2 月 28 日；閏年是 2 月 29 日）。
 * 整月的判斷與新迄日的計算都用這個函式，兩邊不會不一致。
 */
function monthsTermEnd(startDate: string, months: number): string {
  const p = parseDate(startDate);
  if (!p) throw new RangeError(`日期格式必須是有效的 YYYY-MM-DD：${startDate}`);
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (p.d > lastDay) return formatDate(new Date(Date.UTC(y, m - 1, lastDay)));
  return addDays(formatDate(new Date(Date.UTC(y, m - 1, p.d))), -1);
}

/** 上一份的租期是整月數時回月數，否則回 null。末日隨月數嚴格遞增，所以最多一個月數符合。 */
function wholeMonthsOf(startDate: string, endDate: string): number | null {
  const start = parseDate(startDate)!;
  const end = parseDate(endDate)!;
  const diff = end.y * 12 + end.m - (start.y * 12 + start.m);
  for (const months of [diff, diff + 1]) {
    if (months > 0 && monthsTermEnd(startDate, months) === endDate) return months;
  }
  return null;
}

/**
 * 續約的預設租期：起日是上一份迄日的次日。上一份是整月數時，迄日取相同的月數；不是整月時取相同的天數（含起迄日）。
 * 整月的判斷與迄日的計算照民法第 121 條第 2 項，見 monthsTermEnd（8 月 31 日到隔年 2 月 28 日是 6 個月，新約是 3 月 1 日到 8 月 31 日）。
 * 上一份的起迄日不是有效日期或迄日早於起日時回 null，草稿的租期留空，由屋主自己填。
 */
export function renewalDefaultTerm(previous: { startDate: string; endDate: string }): { startDate: string; endDate: string } | null {
  if (!parseDate(previous.startDate) || !parseDate(previous.endDate) || previous.endDate < previous.startDate) return null;
  const startDate = addDays(previous.endDate, 1);
  const months = wholeMonthsOf(previous.startDate, previous.endDate);
  if (months !== null) return { startDate, endDate: monthsTermEnd(startDate, months) };
  const days = leaseTermDays(previous.startDate, previous.endDate)!;
  return { startDate, endDate: addDays(startDate, days - 1) };
}

/**
 * 續約的起日鎖：存檔當天（台灣日期）不晚於來源案件的租期迄日（到期前簽）時，起日固定是迄日的次日，屋主不得改（#1471「定案：續約的起租日」）。
 * 回鎖定的起日；存檔當天已經超過迄日（到期後才補簽），或來源案件沒有迄日時回 null，起日得改。迄日當天存檔算到期前。
 * 用存檔當天判斷，不用草稿的建立日：到期前建立、到期後才處理的草稿起日得改，被拒簽後複製的草稿也照存檔當天判斷。
 * 上限（到期後補簽的起租日可選到送簽後幾日）是 #1475 送簽前檢查的事，這裡不處理。
 */
export function renewalStartLocked(savedOn: string, sourceTermEnd: string | null): string | null {
  if (!sourceTermEnd || !parseDate(sourceTermEnd) || savedOn > sourceTermEnd) return null;
  return addDays(sourceTermEnd, 1);
}

/**
 * 續約起租日的兩條規則，只寫在這一處（#1475）。使用者 2026-12-25 定案，依據是 #1471 的【定案】留言 8055585459。程式庫其他地方不得另寫這兩條規則的值。
 */
export const RENEWAL_START_RULES = {
  /** 到期後補簽時，起租日最多選到送簽後幾日：送簽當天加這個日數是最後一天。 */
  lateStartMaxDaysAfterSend: 31,
  /**
   * 簽署中而起租日已經過了，只提醒，不擋簽署，不自動撤回。
   * 目前沒有程式讀這個值來分支：它記下現在的規則是哪一種，給人看。要改規則時改這兩處：
   * 提醒的判斷 renewalStartPassedWhileSigning（本檔）與「下一步」的提醒 renewalNextStep（src/lib/case-detail/renewal.ts）；
   * 改成擋簽署時，另在送簽前檢查（src/lib/contracts/send-check.ts 的 renewalBlocks）與簽署完成的訂閱者加判斷。
   */
  startPassedWhileSigning: 'remind_only',
} as const satisfies { lateStartMaxDaysAfterSend: number; startPassedWhileSigning: 'remind_only' };

export type RenewalStartIssueCode = 'renewal_term_overlaps' | 'renewal_term_gap' | 'renewal_start_too_late';

/** 起日不合規則時的原因碼，與允許的起日範圍（earliest 到 latest，都含當日）。 */
export interface RenewalStartIssue {
  code: RenewalStartIssueCode;
  earliest: string;
  latest: string;
}

/**
 * 送簽前檢查續約的起日（#1471「定案：續約的起租日」與補充留言）。sendDay 是送簽當天（台灣日期，資料庫的現在換算）。
 * - 起日不晚於來源案件的迄日：renewal_term_overlaps。
 * - 送簽當天不晚於迄日（到期前簽）：起日必須是迄日的次日，晚於時 renewal_term_gap。判斷用起日鎖的同一個函式 renewalStartLocked。
 * - 送簽當天已超過迄日（到期後補簽）：起日得在迄日的次日到送簽後 RENEWAL_START_RULES.lateStartMaxDaysAfterSend 日之間，超過時 renewal_start_too_late。
 * 起日沒填或格式不對、來源案件沒有迄日時回 null：缺漏由必填檢查擋下。rules 只給測試換設定值用，呼叫端不傳。
 */
export function renewalStartIssue(
  input: { startDate: string; sourceTermEnd: string | null; sendDay: string },
  rules: { lateStartMaxDaysAfterSend: number } = RENEWAL_START_RULES,
): RenewalStartIssue | null {
  const { startDate, sourceTermEnd, sendDay } = input;
  if (!sourceTermEnd || !parseDate(sourceTermEnd) || !parseDate(startDate)) return null;
  const earliest = addDays(sourceTermEnd, 1);
  const locked = renewalStartLocked(sendDay, sourceTermEnd);
  const latest = locked ?? addDays(sendDay, rules.lateStartMaxDaysAfterSend);
  if (startDate <= sourceTermEnd) return { code: 'renewal_term_overlaps', earliest, latest };
  if (startDate > latest) return { code: locked ? 'renewal_term_gap' : 'renewal_start_too_late', earliest, latest };
  return null;
}

/**
 * 來源契約照舊條件延續到哪一天：新契約起日的前一日（民法第 451 條）。到期前簽的續約就是來源案件的迄日。
 * 起日沒填、格式不對、不晚於來源案件的迄日，或來源案件沒有迄日時回 null。
 */
export function renewalSourceContinuesUntil(startDate: string, sourceTermEnd: string | null): string | null {
  if (!sourceTermEnd || !parseDate(sourceTermEnd) || !parseDate(startDate) || startDate <= sourceTermEnd) return null;
  return addDays(startDate, -1);
}

/**
 * 簽署中而起租日已經過了（今天晚於起日；起日當天不算過）。結果只用來提醒，處理方式見 RENEWAL_START_RULES.startPassedWhileSigning：
 * 不擋簽署，系統不自動撤回。
 */
export function renewalStartPassedWhileSigning(input: { signing: boolean; startDate: string; today: string }): boolean {
  return input.signing && parseDate(input.startDate) !== null && input.today > input.startDate;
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
  const next: Record<string, unknown> = { ...base, ...carried, ...clauses, ...(term ?? {}) };
  // 租賃標的的契約項目：他項權利與查封每次重新確認，不帶入；只剩要重新確認的項目時不留空物件
  const terms = Object.entries(previous.premisesTerms ?? {}).filter(([key]) => !RENEWAL_RECONFIRM_PREMISES_TERMS_KEYS.includes(key));
  if (terms.length > 0) next.premisesTerms = Object.fromEntries(terms);
  else delete next.premisesTerms;
  for (const key of RENEWAL_BLANK_DATE_ANNEX_KEYS) if (previous[key]) next[key] = { ...previous[key], filledOn: '' };
  return next as unknown as LeaseContractFields;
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
 * 這份草稿所在的案件是續約案件，而且存檔當天不晚於來源案件的租期迄日：回鎖定的起日，存檔時起日一律改回它。其他情形回 null（起日得改）。
 * 存檔當天是資料庫的現在（dbNow）換成台灣日期，不用草稿的建立日，也不另存旗標。
 */
export async function lockedRenewalStart(tx: OrgTx, caseId: string): Promise<string | null> {
  const termEnd = await renewalSourceTermEnd(tx, caseId);
  return termEnd === undefined ? null : renewalStartLocked(taipeiDateOf(await dbNow(tx)), termEnd);
}
