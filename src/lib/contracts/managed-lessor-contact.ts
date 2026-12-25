import { findCoveringMandateCase, getCase } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import type { LeasePartyContact } from '../types';

// 業者代管的租賃契約，出租人（屋主）的戶籍地址、通訊地址與聯絡電話（#1337 第二段）。
// 出租人就是委託人，三項在同一家業者的委託管理契約的 `mandatorContact`（委託人自己填，或由代辦申請帶入）。
// 建立草稿時帶入租賃契約的 `partyA`，草稿上得修改；沒有值的那一項留空，由送簽前檢查列缺漏。
//
// 來源只認同時符合下列條件的那一份委託管理契約：
// 1. 目前組織自己的案件：`findCoveringMandateCase` 與下面的查詢都限定目前組織，別家業者的委託管理契約讀不到。
// 2. 涵蓋這個租賃單位，而且案件目前有效（`active`）。還沒生效、已結束的案件不帶。
// 3. 案件目前的契約是委託管理契約，而且已經簽完（`completed`）。草稿與簽署中的不帶：欄位在簽完之前還會改。

const ITEMS = ['registeredAddress', 'mailingAddress', 'phone'] as const;

/** 回帶入的出租人聯絡資料；沒有符合的委託管理契約，或三項都沒有值時回 undefined。 */
export async function managedLessorContactOf(tx: OrgTx, rentalUnitId: string): Promise<LeasePartyContact | undefined> {
  const mandate = await findCoveringMandateCase(tx, rentalUnitId);
  if (!mandate || mandate.state !== 'active') return undefined;
  const contractId = (await getCase(tx, mandate.id))?.currentContractId;
  if (!contractId) return undefined;
  const { rows } = await tx.query<{ contact: Record<string, unknown> | null }>(
    `SELECT fields -> 'mandatorContact' AS contact FROM org.contracts
      WHERE id = $1 AND org_id = current_setting('app.org_id', true) AND contract_type = 'management' AND status = 'completed'`,
    [contractId],
  );
  const raw = rows[0]?.contact;
  if (!raw || typeof raw !== 'object') return undefined;
  const contact: LeasePartyContact = {};
  for (const item of ITEMS) {
    const value = raw[item];
    if (typeof value === 'string' && value.trim() !== '') contact[item] = value.trim();
  }
  return Object.keys(contact).length > 0 ? contact : undefined;
}
