// 官方範本的表單文字共用的小工具（#862）：勾選框、填寫處、民國日期，與「和官方原文不同的地方」的紀錄。
// 沒填的欄位印成官方空白表單的樣子（□ 與底線），所以空白文件的文字能逐字對回官方原文。
// 只有純函式，沒有 fs，client 端也能引用。

import { isCalendarDate } from '../review-period';

/** 填寫處沒有值時的底線。 */
export const BLANK = '＿＿＿';

/** 一個勾選框。字型沒有 ☑，選中印實心方塊。 */
export function box(checked: boolean): string {
  return checked ? '■' : '□';
}

/** 填寫處：有值印值，沒有值印底線。 */
export function fill(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return BLANK;
  const text = String(value).trim();
  return text === '' ? BLANK : text;
}

/** 金額的數字，加千分位。單位由範本原文帶。 */
export function fillAmount(value: number | null | undefined): string {
  return value === null || value === undefined ? BLANK : value.toLocaleString('en-US');
}

/** 民國日期的「＿年＿月＿日」。沒有日期或日期不存在時印底線。「民國」二字由範本原文帶。 */
export function rocDate(date: string | null | undefined): string {
  if (!isCalendarDate(date)) return '＿年＿月＿日';
  const [y, m, d] = date.split('-').map(Number);
  return `${y - 1911}年${m}月${d}日`;
}

/**
 * 平台文字和官方原文不同的一處。測試把官方原文的 `official` 換成 `ours` 之後逐字比對，
 * 所以沒有登記在這裡的差異會讓測試失敗。
 */
export interface OfficialDeviation {
  /** 官方文件的位置，例如「簽約注意事項第四點」。 */
  where: string;
  official: string;
  ours: string;
  reason: string;
}
