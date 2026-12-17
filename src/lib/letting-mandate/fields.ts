// 房屋委託租賃契約書的欄位定義與檢核（#862）。畫面由 #855 第二步接上：標籤、條號與欄位旁的說明從這裡取。

import { depositWithinLimit } from '../lease-family-terms';
import { isCalendarDate, reviewPeriodGate } from '../review-period';
import type { LettingMandateFields } from './types';

/**
 * 服務報酬的上限（租金的月數）。依據：不動產經紀業管理條例第 19 條，
 * 不動產仲介經紀業報酬計收標準規定第一點（89 年 7 月 19 日台（89）內中地字第 8979517 號函）。
 * 同規定第四點要把一方或雙方的比率寫進租賃委託契約書或要約書：這份契約寫委託人的，承租人的寫在要約書。
 */
export const LETTING_FEE_CAP_MONTHS = 1.5;

/** 服務報酬欄位旁的說明。 */
export const LETTING_FEE_CAP_HINT =
  '經紀業者向雙方收取的合計不得超過一個半月租金。這裡只填委託人給付的部分。平台不檢查承租人給付的部分，請自行確認合計沒有超過。';

export interface LettingMandateFieldDef {
  /** `LettingMandateFields` 的鍵，巢狀欄位用點分隔。 */
  key: string;
  label: string;
  /** 範本的位置。 */
  source: string;
  /** 欄位旁的說明。 */
  hint?: string;
  /** 沒填時的訊息。沒有這個鍵的欄位是選填。 */
  required?: string;
  /** 必填只在某個條件下成立。沒有代表一律必填。 */
  when?: (f: LettingMandateFields) => boolean;
}

const feeCharged = (f: LettingMandateFields) => f.feeMonths !== 0;

export const LETTING_MANDATE_FIELDS: readonly LettingMandateFieldDef[] = [
  { key: 'mandatorName', label: '委託人姓名', source: '前言', required: '請填委託人姓名' },
  { key: 'mandatorEmail', label: '委託人 Email', source: '簽署用', required: '請填委託人 Email' },
  { key: 'mandatorContact.phone', label: '委託人電話', source: '立契約書人', required: '請填委託人電話' },
  { key: 'mandatorContact.mailingAddress', label: '委託人通訊住址', source: '立契約書人、第十四條', required: '請填委託人通訊住址' },
  { key: 'mandatorContact.registeredAddress', label: '委託人地址', source: '立契約書人', required: '請填委託人地址' },
  { key: 'mandataryName', label: '受託人名稱', source: '前言', required: '請填受託人名稱' },
  { key: 'mandataryEmail', label: '受託人 Email', source: '簽署用', required: '請填受託人 Email' },
  { key: 'mandatary.phone', label: '受託人電話', source: '立契約書人', required: '請填受託人電話' },
  { key: 'mandatary.mailingAddress', label: '受託人通訊住址', source: '立契約書人、第十四條', required: '請填受託人通訊住址' },
  { key: 'mandatary.registeredAddress', label: '受託人地址', source: '立契約書人', required: '請填受託人地址' },
  { key: 'mandatary.taxId', label: '受託人統一編號', source: '立契約書人', required: '請填受託人統一編號' },
  { key: 'mandatary.representative', label: '受託人負責人', source: '立契約書人', required: '請填受託人負責人' },
  { key: 'broker.name', label: '經紀人姓名', source: '立契約書人', required: '請填經紀人姓名' },
  { key: 'broker.certificateNo', label: '經紀人證書字號', source: '立契約書人', required: '請填經紀人證書字號' },
  { key: 'broker.phone', label: '經紀人電話', source: '立契約書人' },
  { key: 'broker.mailingAddress', label: '經紀人通訊住址', source: '立契約書人' },
  { key: 'broker.registeredAddress', label: '經紀人地址', source: '立契約書人' },
  { key: 'property.owners', label: '所有權人', source: '第一條第一款', required: '請填所有權人' },
  { key: 'property.address', label: '房屋地址', source: '第一條第一款', required: '請填房屋地址' },
  { key: 'property.completedOn', label: '建築物完成日期', source: '第一條第一款' },
  { key: 'property.mainArea', label: '主建物面積（平方公尺）', source: '第一條第一款', required: '請填主建物面積' },
  { key: 'property.annexArea', label: '附屬建物面積（平方公尺）', source: '第一條第一款' },
  { key: 'property.sharedArea', label: '共用部分面積（平方公尺）', source: '第一條第一款' },
  { key: 'property.buildingNo', label: '建號', source: '第一條第一款' },
  { key: 'property.rightsScope', label: '權利範圍', source: '第一條第一款' },
  { key: 'property.sharedBuildingNo', label: '共用部分之建號', source: '第一條第一款' },
  { key: 'property.sharedRightsScope', label: '共用部分之權利範圍', source: '第一條第一款' },
  { key: 'property.encumbrance', label: '有無設定他項權利、權利種類', source: '第一條第一款', hint: '沒有時填「無」。', required: '請填有無設定他項權利' },
  { key: 'property.occupancy', label: '有無租賃或占用之情形', source: '第一條第一款', hint: '沒有時填「無」。', required: '請填有無租賃或占用之情形' },
  { key: 'property.note', label: '備註', source: '第一條第一款' },
  { key: 'parking', label: '車位', source: '第一條第二款' },
  { key: 'use', label: '使用範圍', source: '第一條第三款' },
  { key: 'condition.kind', label: '房屋現況', source: '第一條第四款', required: '請選房屋現況' },
  { key: 'condition.tenantName', label: '現有承租人', source: '第一條第四款', required: '請填現有承租人的姓名', when: (f) => f.condition.kind === 'tenanted' },
  { key: 'condition.tenancyEnd', label: '現有租約的租期屆滿日', source: '第一條第四款', required: '請填現有租約的租期屆滿日', when: (f) => f.condition.kind === 'tenanted' },
  { key: 'condition.note', label: '其他房屋現況', source: '第一條第四款', required: '請填其他房屋現況的說明', when: (f) => f.condition.kind === 'other' },
  { key: 'equipment', label: '附屬設備', source: '第二條' },
  { key: 'termStart', label: '委託期間起日', source: '第三條', required: '請填委託期間起日' },
  { key: 'termEnd', label: '委託期間迄日', source: '第三條', required: '請填委託期間迄日' },
  { key: 'rent', label: '租金', source: '第四條第一款', required: '請填租金' },
  { key: 'collectEvery', label: '每期收款', source: '第四條第一款', required: '請選每期收幾年或幾個月的租金' },
  { key: 'paymentMethod', label: '收取租金的方式', source: '第四條第一款', required: '請選收取租金的方式' },
  { key: 'paymentNote', label: '其他收取方式', source: '第四條第一款', required: '請填其他收取租金的方式', when: (f) => f.paymentMethod === 'other' },
  { key: 'deposit', label: '擔保金', source: '第四條第二款', hint: '擔保金與押租金合計不得超過二個月租金。不收時留空。' },
  { key: 'keyMoney', label: '押租金', source: '第四條第三款', hint: '擔保金與押租金合計不得超過二個月租金。不收時留空。' },
  { key: 'keyMoney.amount', label: '押租金金額', source: '第四條第三款', required: '請填押租金金額', when: (f) => f.keyMoney !== null },
  { key: 'keyMoney.extraRent', label: '是否另收租金', source: '第四條第三款', required: '請選收押租金時是否另收租金', when: (f) => f.keyMoney !== null },
  { key: 'purpose', label: '出租用途', source: '第四條第四款', required: '請填出租用途' },
  { key: 'subletting', label: '得否轉租', source: '第四條第四款', required: '請選得否轉租' },
  { key: 'leaseTerm', label: '租賃期間', source: '第四條第五款', required: '請填租賃期間' },
  { key: 'otherTerms', label: '其他條件', source: '第四條第六款' },
  { key: 'feeMonths', label: '服務報酬（幾個月租金）', source: '第五條', hint: LETTING_FEE_CAP_HINT, required: '請填服務報酬的月數' },
  { key: 'feeOnSigningPercent', label: '簽訂租賃契約時支付的百分比', source: '第五條', required: '請填簽訂租賃契約時支付的百分比', when: feeCharged },
  { key: 'feeOnDeliveryPercent', label: '交付房屋時支付的百分比', source: '第五條', required: '請填交付房屋時支付的百分比', when: feeCharged },
  { key: 'exclusive', label: '專任委託', source: '第六條第四款', hint: '不勾選是一般委託。勾選後，委託人在委託期間內不得自行出租，也不得另行委託其他業者招租。' },
  { key: 'mandatorSubleasing', label: '委託人是否為轉租', source: '第六條第二款', required: '請選委託人是否把承租的房屋轉租' },
  { key: 'handoverItems', label: '另外交付的文件或物品', source: '第六條第三款' },
  { key: 'depositCollection', label: '是否授權代收定金', source: '第八條', required: '請選是否授權受託人代收租屋定金' },
  { key: 'forfeitedDepositPercent', label: '沒收定金支付受託人的百分比', source: '第九條', required: '請填沒收定金支付受託人的百分比' },
  { key: 'advertising', label: '是否同意張貼租賃廣告', source: '第十三條', required: '請選是否同意張貼租賃廣告' },
  { key: 'dispute', label: '爭議處理', source: '第十六條', required: '請選爭議處理的方式' },
];

export interface LettingMandateIssue {
  /** 對應 `LETTING_MANDATE_FIELDS` 的鍵。 */
  key: string;
  message: string;
}

function valueAt(fields: LettingMandateFields, key: string): unknown {
  return key.split('.').reduce<unknown>((value, part) => (value as Record<string, unknown> | null | undefined)?.[part], fields);
}

const isEmpty = (value: unknown) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
const isPercent = (value: number) => value >= 0 && value <= 100;

/** 缺漏與超出上限的欄位。沒有問題回空陣列。 */
export function lettingMandateIssues(f: LettingMandateFields): LettingMandateIssue[] {
  const issues: LettingMandateIssue[] = [];
  const add = (key: string, wrong: boolean, message: string) => {
    if (wrong) issues.push({ key, message });
  };

  for (const def of LETTING_MANDATE_FIELDS) {
    if (def.required && (def.when?.(f) ?? true)) add(def.key, isEmpty(valueAt(f, def.key)), def.required);
  }

  const { use } = f;
  add('use', !use.wholeHouse && [use.floor, use.rooms, use.roomNo].every((v) => v.trim() === ''), '請選房屋的使用範圍');
  add('use', f.parking !== null && use.parking === null, '請選車位的使用範圍');
  add('use', use.parking === 'part_time' && use.parkingTime.trim() === '', '請填車位的使用時間');

  for (const key of ['property.completedOn', 'condition.tenancyEnd', 'termStart', 'termEnd']) {
    const value = valueAt(f, key);
    const label = LETTING_MANDATE_FIELDS.find((def) => def.key === key)?.label;
    add(key, !isEmpty(value) && !isCalendarDate(value), `${label}不是正確的日期`);
  }
  add('termEnd', isCalendarDate(f.termStart) && isCalendarDate(f.termEnd) && f.termEnd < f.termStart, '委託期間迄日不得早於起日');

  add('rent', f.rent !== null && !(f.rent > 0), '租金必須大於 0');
  add('collectEvery', f.collectEvery !== null && !(f.collectEvery.count > 0), '每期收款的期數必須大於 0');
  add('leaseTerm', f.leaseTerm !== null && !(f.leaseTerm.count > 0), '租賃期間必須大於 0');
  add('deposit', f.deposit !== null && !(f.deposit >= 0), '擔保金不得小於 0');
  // 押金的上限：租賃住宅市場發展及管理條例第 7 條第 1 項「押金之金額，不得逾二個月之租金總額。」
  // 第 3 條第 13 款：押金是承租人為擔保損害賠償與遺留物處理責任而預付的錢。擔保金與押租金都是，所以合計。
  // 適用對象：出租供居住使用的建築物（第 3 條第 1 款）。第 4 條排除四種：供休閒或旅遊、政府或其專責法人經營、合作社經營、租期未達三十日。
  // 排除的情形而供居住使用時，土地法第 99 條第 1 項的上限同樣是二個月。
  // 營業用房屋不受這兩條限制（高雄地院 113 年度雄簡字第 2046 號判決，引最高法院 94 年度台簡上字第 8 號）。
  // 平台只處理租賃住宅，所以一律檢查。之後要收店面時，改成只檢查供居住使用的房屋。
  const keyMoney = f.keyMoney?.amount ?? null;
  add('keyMoney.amount', keyMoney !== null && !(keyMoney > 0), '押租金必須大於 0');
  if (f.keyMoney?.extraRent === false) {
    // 不另收租金時，租金只有押租金的利息（土地法第 98 條第 1 項）。押租金一定遠超過二個月的利息
    add('keyMoney.extraRent', true, '押租金不得超過二個月租金，只用押租金的利息當租金一定超過上限，請改選另收租金');
  } else if (!depositWithinLimit(f.rent, f.deposit)) {
    add('deposit', true, '擔保金不得超過二個月租金');
  } else if (!depositWithinLimit(f.rent, keyMoney)) {
    add('keyMoney.amount', true, '押租金不得超過二個月租金');
  } else {
    add('keyMoney.amount', !depositWithinLimit(f.rent, (f.deposit ?? 0) + (keyMoney ?? 0)), '擔保金與押租金合計不得超過二個月租金');
  }

  if (f.feeMonths !== null) {
    add('feeMonths', !(f.feeMonths >= 0), '服務報酬的月數不得小於 0');
    add('feeMonths', f.feeMonths > LETTING_FEE_CAP_MONTHS, '委託人的服務報酬不得超過一個半月租金');
  }
  if (f.feeOnSigningPercent !== null && f.feeOnDeliveryPercent !== null && feeCharged(f)) {
    const [signing, delivery] = [f.feeOnSigningPercent, f.feeOnDeliveryPercent];
    add('feeOnSigningPercent', !isPercent(signing) || !isPercent(delivery) || signing + delivery !== 100, '簽約時與交屋時支付的服務報酬百分比合計必須是 100');
  }
  add('forfeitedDepositPercent', f.forfeitedDepositPercent !== null && !isPercent(f.forfeitedDepositPercent), '沒收定金支付受託人的百分比必須在 0 到 100 之間');
  return issues;
}

/**
 * 送簽前的全部問題：欄位檢核加上契約審閱期（範本封面：至少為三日）。
 * @param reviewDeliveredOn 契約全文交付委託人的日期，也就是封面的「攜回審閱」日期。
 * @param now 現在。呼叫端傳入。
 */
export function lettingMandateSendIssues(f: LettingMandateFields, input: { reviewDeliveredOn: string | null; now: Date }): string[] {
  const gate = reviewPeriodGate({ deliveredOn: input.reviewDeliveredOn, now: input.now });
  return [...lettingMandateIssues(f).map((issue) => issue.message), ...(gate.ok ? [] : [gate.message])];
}
