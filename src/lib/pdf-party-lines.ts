// 簽署欄裡一方當事人的兩行（#1287）。純函式，沒有 I/O。
//
// 第一行是稱謂與當事人名稱。業者那一方是公司的登記名稱，不是簽署人的名字（contract-types/signatory.ts）。
// 第二行是 Email。業者那一方有簽署人姓名時，Email 前面加「簽署人：姓名」：簽署欄維持兩行，簽署框的預設落點（pdf-layout.ts）不變。
// 還沒有簽署人姓名的舊資料（已送簽的合約）維持原本兩行的寫法。

import { blank } from './contract-clauses';
import { printedPartyName, signatoryNameOf } from './contract-types/signatory';
import { partyOf, type TypedFields } from './contract-types';
import type { ContractPartyRole } from './types';

export function partySignLines(contract: TypedFields, role: ContractPartyRole, title: string): [string, string] {
  const signatory = signatoryNameOf(contract, role)?.trim();
  const email = `Email：${blank(partyOf(contract, role).email)}`;
  return [`${title}：${blank(printedPartyName(contract, role))}`, signatory ? `簽署人：${signatory}　${email}` : email];
}
