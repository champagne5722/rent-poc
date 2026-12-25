// 月租金與押金的檢查（#1492）：由雙方約定的範本版本才用（usesAgreedTerms：住宅租賃 v7、包租 v6、轉租 v5 起）。更早的版本照舊，不經過這裡。
//
// 三份公告都要記載租金與押金的金額。押金空白時條文印空格，看起來像還沒約定，所以列為缺漏；沒有押金時填 0。
// 押金上限（二個月租金）與租期下限不分版本，在 contract-types/lease-family.ts 的 noticeLimitIssues。
// 只有純函式，client 端也能引用。

import type { ContractType } from '../labels';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import type { LeaseTermsFields, TemplateBinding } from '../types';

const RENT = '月租金';
const DEPOSIT = '押金';

/**
 * 送簽前的缺漏：租金不是大於 0 的整數、押金空白或不是 0 以上的整數。租金空白由各合約既有的必填檢查列，這裡不重複。
 * 存檔的檢查（rentDepositInputError）只擋新存的值：草稿升版會留下舊版範本存的小數、負數與空字串，由這裡擋下。
 */
export function rentDepositIssues(type: ContractType, f: Pick<LeaseTermsFields, 'rent' | 'deposit'> & TemplateBinding): string[] {
  if (!usesAgreedTerms(type, f)) return [];
  const rent: unknown = f.rent;
  const deposit: unknown = f.deposit;
  const issues: string[] = [];
  if (rent != null && !(Number(rent) > 0)) issues.push(`${RENT}（必須大於 0）`);
  else if (rent != null && !Number.isInteger(rent)) issues.push(`${RENT}（必須是整數）`);
  if (deposit == null || deposit === '') issues.push(DEPOSIT);
  else if (!(Number.isInteger(deposit) && (deposit as number) >= 0)) issues.push(`${DEPOSIT}（必須是 0 以上的整數）`);
  return issues;
}

/** 存草稿（PUT /api/contracts/[id]）時的檢查：請求帶的租金與押金必須是空值或 0 以上的整數。回 null 是沒問題。 */
export function rentDepositInputError(sent: Record<string, unknown>): string | null {
  const wrong = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'number' && Number.isInteger(v) && v >= 0);
  if (wrong(sent.rent)) return `${RENT}必須是 0 以上的整數`;
  if (wrong(sent.deposit)) return `${DEPOSIT}必須是 0 以上的整數`;
  return null;
}
