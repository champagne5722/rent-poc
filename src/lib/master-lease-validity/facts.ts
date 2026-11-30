import { getContractCaseId } from '../contracts';
import type { OrgTx } from '../pg/with-tx';
import type { Contract } from '../types';
import { normalizeDate, type MasterLeaseValidityFacts, type SubleaseMasterLeaseFacts, type SubleaseTermFacts } from './rules';

// 讀轉租案件連到的包租案件的事實（MIL-211 資料段二甲）。送簽、送簽預覽與複製草稿共用，原因因此一致。
//
// 誰能呼叫：已在 `inOrgTx` 內的程式碼，由呼叫端先 authorize()。
// 一律由伺服器端依轉租案件的 `linked_master_lease_case_id` 查，呼叫端不能傳入結果，也不能指定別的包租案件。
// 查詢明確限定包租案件的 `org_id` 等於轉租案件的 `org_id`，而且等於目前組織：即使成員政策讓別的組織的案件讀得到，
// 這裡也不會回它們。找不到、別的組織、沒有連結、不是包租案件，一律是 `master: null`，呼叫端得到相同的原因。
// 租期的最後一天用案件的 `lease_end`（送簽時由合約欄位同步，之後凍結）。案件欄位沒有值時退回已簽完的包租合約的欄位。
// 包租合約必須屬於這個案件（`c.case_id = m.id`），不信任只靠 `current_contract_id` 指到的任意合約。

interface Row {
  state: string;
  contract_completed: boolean;
  lease_start: string | null;
  lease_end: string | null;
}

function termOf(fields: unknown): SubleaseTermFacts {
  const f = (typeof fields === 'object' && fields !== null ? fields : {}) as Record<string, unknown>;
  return {
    startDate: normalizeDate(typeof f.startDate === 'string' ? f.startDate : null),
    endDate: normalizeDate(typeof f.endDate === 'string' ? f.endDate : null),
  };
}

/** 包租案件的事實，由轉租案件 ID 讀。轉租案件不存在或不是目前組織的，回 null（呼叫端當作沒有包租案件）。 */
export async function loadMasterLeaseFactsOfSubleaseCase(tx: OrgTx, subleaseCaseId: string): Promise<MasterLeaseValidityFacts | null> {
  const { rows } = await tx.query<Row>(
    `SELECT m.state,
            coalesce(c.status = 'completed', false) AS contract_completed,
            coalesce(to_char(m.lease_start, 'YYYY-MM-DD'), CASE WHEN c.status = 'completed' THEN nullif(c.fields->>'startDate', '') END) AS lease_start,
            coalesce(to_char(m.lease_end, 'YYYY-MM-DD'), CASE WHEN c.status = 'completed' THEN nullif(c.fields->>'endDate', '') END) AS lease_end
       FROM org.cases s
       JOIN org.cases m ON m.id = s.linked_master_lease_case_id AND m.org_id = s.org_id AND m.case_kind = 'master_lease'
       LEFT JOIN org.contracts c ON c.id = m.current_contract_id AND c.org_id = m.org_id AND c.case_id = m.id
      WHERE s.id = $1 AND s.case_kind = 'sublease' AND s.org_id = current_setting('app.org_id', true)`,
    [subleaseCaseId],
  );
  const row = rows[0];
  return row ? { state: row.state, contractCompleted: row.contract_completed, leaseStart: row.lease_start, leaseEnd: row.lease_end } : null;
}

/**
 * 轉租合約送簽前的包租事實。不是轉租合約回 undefined（不檢查）。
 * 沒有案件的轉租合約（舊建約路徑建的，該路徑已在 MIL-211 資料段二乙關閉）也回 undefined：它從來沒有連到包租案件，沒有可以比對的對象。
 * 有案件但沒有連到有效的包租案件，回 `master: null`，送簽被擋下。
 */
export async function loadMasterLeaseSendFacts(
  tx: OrgTx,
  contract: Pick<Contract, 'id' | 'contract_type' | 'fields'>,
): Promise<SubleaseMasterLeaseFacts | undefined> {
  if (contract.contract_type !== 'sublease') return undefined;
  const caseId = await getContractCaseId(tx, contract.id);
  if (caseId === null) return undefined;
  return { master: await loadMasterLeaseFactsOfSubleaseCase(tx, caseId), sublease: termOf(contract.fields) };
}
