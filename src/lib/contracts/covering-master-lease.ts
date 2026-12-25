import { findCoveringMasterLeaseCase, getCase } from '../case-store';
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

/** 涵蓋這個租賃單位、已簽完的包租契約的欄位。沒有時回 undefined。 */
export async function coveringMasterLeaseOf(tx: OrgTx, rentalUnitId: string): Promise<MasterLeaseContractFields | undefined> {
  const covering = await findCoveringMasterLeaseCase(tx, rentalUnitId);
  if (!covering || covering.state !== 'active') return undefined;
  const contractId = (await getCase(tx, covering.id))?.currentContractId;
  if (!contractId) return undefined;
  const { rows } = await tx.query<{ fields: MasterLeaseContractFields }>(
    `SELECT fields FROM org.contracts
      WHERE id = $1 AND org_id = current_setting('app.org_id', true) AND contract_type = 'master_lease' AND status = 'completed'`,
    [contractId],
  );
  return rows[0]?.fields;
}
