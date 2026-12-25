import { findCoveringMasterLeaseCase } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import type { MasterLeaseContractFields } from '../types';

// 建立轉租草稿時，涵蓋這個租賃單位的那份包租契約（#1317）。轉租的出租人是包租業自己，權利範圍、包租業與管理人員的資料都在他簽完的包租契約上。
//
// 只認同時符合下列條件的那一份（和 managed-lessor-contact.ts 同一套條件）：
// 1. 目前組織自己的案件：`findCoveringMasterLeaseCase` 與下面的查詢都限定目前組織。包租契約的出租人（屋主）因成員關係讀得到那份契約，但在他自己的組織裡問不到。
// 2. 涵蓋這個租賃單位，而且案件目前有效（`active`）。還沒生效、已結束的案件不帶。
// 3. 案件目前的契約是包租契約，而且已經簽完（`completed`）。
//
// 哪些欄位帶得進轉租由呼叫端逐項決定：他項權利、查封、租賃範圍與位置格局示意圖不帶，每份契約自己確認。

/** 涵蓋這個租賃單位的包租案件：租期，與它已簽完的包租契約。 */
export interface CoveringMasterLease {
  /** 案件的租期起迄（YYYY-MM-DD）。還沒送簽時是 null。 */
  leaseStart: string | null;
  leaseEnd: string | null;
  /** 已簽完的包租契約的欄位。案件不是生效中，或契約還沒簽完時沒有。 */
  fields: MasterLeaseContractFields | undefined;
}

/**
 * 涵蓋這個租賃單位的包租案件。沒有時回 null。
 * 建立轉租草稿時租期、權利範圍、包租業的資料與附件三都從這一次的結果取（#1492），不各自再查，條件才不會不一樣。
 */
export async function coveringMasterLeaseCaseOf(tx: OrgTx, rentalUnitId: string): Promise<CoveringMasterLease | null> {
  const covering = await findCoveringMasterLeaseCase(tx, rentalUnitId);
  if (!covering) return null;
  const { leaseStart, leaseEnd } = covering;
  if (covering.state !== 'active') return { leaseStart, leaseEnd, fields: undefined };
  const { rows } = await tx.query<{ fields: MasterLeaseContractFields }>(
    `SELECT fields FROM org.contracts
      WHERE org_id = current_setting('app.org_id', true) AND id = org.case_contract_id(org_id, $1) AND contract_type = 'master_lease' AND status = 'completed'`,
    [covering.id],
  );
  return { leaseStart, leaseEnd, fields: rows[0]?.fields };
}

/** 涵蓋這個租賃單位、已簽完的包租契約的欄位。沒有時回 undefined。 */
export async function coveringMasterLeaseOf(tx: OrgTx, rentalUnitId: string): Promise<MasterLeaseContractFields | undefined> {
  return (await coveringMasterLeaseCaseOf(tx, rentalUnitId))?.fields;
}
