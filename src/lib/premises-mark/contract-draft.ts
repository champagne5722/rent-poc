import type { ContractType } from '@/lib/labels';
import { premisesProfileOf } from '@/lib/lease-premises/terms';
import { inOwnOrg } from '@/lib/pg/acting-org';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { TemplateBinding } from '@/lib/types';
import { readPremisesMark } from './repository';
import type { PremisesMark } from './types';

// 契約草稿的登記標示從物件帶入（#1481，規格 #1478 第 6 點，ADR-0120 決議 6）。帶入的規則只寫在這裡：
// 建立租賃類草稿（src/lib/contracts/create-draft.ts）與重新帶入（POST /api/contracts/[id]/premises/reload）都呼叫 withPremisesMark。
// 續約（#1471）也直接呼叫它，不另寫一份。
// 規則：
// - 草稿的鍵是 `premises`，型別是 PremisesMark，值是物件當時的那一份，整份取代草稿原本的值。
// - 物件還沒有登記標示時，草稿沒有 `premises` 鍵。
// - 帶入之後與物件脫鉤：物件之後被修改，草稿不變；契約上改的值不寫回物件。
// - 草稿的 premises 是空物件與沒有這個鍵視為同一件事（#1337）：物件的標示是空物件時草稿不帶鍵；存檔與重新帶入用 settlePremisesKey，不因為兩種寫法互換而改動合約內容。
// - 這裡不看契約狀態：只對草稿呼叫，由呼叫端負責（重新帶入對草稿以外回 409）。

/** 這份契約的草稿有沒有 `premises` 鍵：住宅租賃契約，以及包租契約書 v6、轉租契約書 v5 起（#1317）。和其他租賃標的欄位同一個判斷。 */
export const carriesPremises = (contractType: ContractType, binding: TemplateBinding): boolean => premisesProfileOf(contractType, binding) !== null;

/**
 * 把租賃單位所屬物件當時的登記標示帶進草稿欄位，回傳新的欄位（不改傳入的物件）。
 * 契約類型不帶登記標示時原樣回傳。呼叫者組織（經手方切過來時是經手方自己的組織）讀不到這個物件的登記標示時回 null，由呼叫端決定怎麼回應。
 */
export async function withPremisesMark<F extends TemplateBinding>(tx: OrgTx, contractType: ContractType, rentalUnitId: string, fields: F): Promise<F | null> {
  if (!carriesPremises(contractType, fields)) return fields;
  // 登記標示是物件的事實，照「呼叫者的組織持有這個單位」讀。屋主處理接手的案件時交易切在前一手業者的組織，
  // 業者因為申請而讀得到的那一份在委託結束後讀不到，所以回屋主自己的組織讀（#1594）。交易沒有切換時 inOwnOrg 直接執行
  const view = await inOwnOrg(tx, () => readPremisesMark(tx, rentalUnitId));
  if (!view) return null;
  const { premises: _previous, ...rest } = fields as F & { premises?: PremisesMark }; // eslint-disable-line @typescript-eslint/no-unused-vars
  return (isEmptyPremises(view.mark) ? rest : { ...rest, premises: view.mark }) as F;
}

/** 登記標示沒有任何一項有值：沒有鍵、null、空物件都算。 */
export function isEmptyPremises(mark: PremisesMark | null | undefined): boolean {
  return mark === undefined || mark === null || Object.values(mark).every((v) => v === undefined);
}

/**
 * 存檔與重新帶入之後，整理草稿的 `premises` 鍵（#1337）：空物件與沒有鍵視為同一件事。
 * 新的是空的：草稿原本就有空物件時保持原樣，其他情形不寫這個鍵。兩種寫法互換不算內容改動，審閱期的交付日不會被清空。
 * 不改傳入的物件。
 */
export function settlePremisesKey<F extends object>(fields: F, stored: object): F {
  const next = (fields as { premises?: PremisesMark | null }).premises;
  if (!isEmptyPremises(next)) return fields;
  const { premises: _empty, ...rest } = fields as F & { premises?: PremisesMark | null }; // eslint-disable-line @typescript-eslint/no-unused-vars
  const was = (stored as { premises?: PremisesMark | null }).premises;
  return (was !== undefined && was !== null && isEmptyPremises(was) ? { ...rest, premises: was } : rest) as F;
}
