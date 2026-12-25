import type { OrgTx } from '@/lib/pg/with-tx';
import { readPremisesMark } from './repository';
import type { PremisesMark } from './types';

// 契約草稿的登記標示從物件帶入（#1481，規格 #1478 第 6 點，ADR-0120 決議 6）。帶入的規則只寫在這裡：
// 建立住宅租賃草稿（src/lib/contracts/create-draft.ts）與重新帶入（POST /api/contracts/[id]/premises/reload）都呼叫 withPremisesMark。
// 續約（#1471）與包租、轉租（#1317）也直接呼叫它，不另寫一份。
// 規則：
// - 草稿的鍵是 `premises`，型別是 PremisesMark，值是物件當時的那一份，整份取代草稿原本的值。
// - 物件還沒有登記標示時，草稿沒有 `premises` 鍵。
// - 帶入之後與物件脫鉤：物件之後被修改，草稿不變；契約上改的值不寫回物件。
// - 這裡不看契約狀態：只對草稿呼叫，由呼叫端負責（重新帶入對草稿以外回 409）。

/** 會帶入登記標示的契約類型。目前只有住宅租賃契約（屋主自租與租賃代管）。 */
export const PREMISES_CONTRACT_TYPES: readonly string[] = ['lease'];

/** 這種契約的草稿有沒有 `premises` 鍵。 */
export const carriesPremises = (contractType: string) => PREMISES_CONTRACT_TYPES.includes(contractType);

/**
 * 把租賃單位所屬物件當時的登記標示帶進草稿欄位，回傳新的欄位（不改傳入的物件）。
 * 契約類型不帶登記標示時原樣回傳。呼叫者組織讀不到這個物件的登記標示時回 null，由呼叫端決定怎麼回應。
 */
export async function withPremisesMark<F extends object>(tx: OrgTx, contractType: string, rentalUnitId: string, fields: F): Promise<F | null> {
  if (!carriesPremises(contractType)) return fields;
  const view = await readPremisesMark(tx, rentalUnitId);
  if (!view) return null;
  const { premises: _previous, ...rest } = fields as F & { premises?: PremisesMark }; // eslint-disable-line @typescript-eslint/no-unused-vars
  return (view.mark ? { ...rest, premises: view.mark } : rest) as F;
}
