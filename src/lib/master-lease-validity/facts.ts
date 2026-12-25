import type { CaseState } from '../case-model';
import { getContractCaseId } from '../contracts';
import type { OrgTx } from '../pg/with-tx';
import type { Contract } from '../types';
import { normalizeDate, type MasterLeaseValidityFacts, type SubleaseMasterLeaseFacts, type SubleaseTermFacts } from './rules';

// 讀轉租案件連到的包租案件的事實（MIL-211 資料段二甲）。送簽、送簽預覽與複製草稿共用，原因因此一致。
//
// 誰能呼叫：已在 `inOrgTx` 內的程式碼，由呼叫端先 authorize()。
// 一律由伺服器端依轉租案件的前提關係（`org.case_links`）查，呼叫端不能傳入結果，也不能指定別的包租案件。
// 查詢明確限定包租案件的 `org_id` 等於轉租案件的 `org_id`，而且等於目前組織：即使成員政策讓別的組織的案件讀得到，
// 這裡也不會回它們。找不到、別的組織、沒有連結、不是包租案件，一律是 `master: null`，呼叫端得到相同的原因。
// 租期的最後一天用案件的 `term_end`（送簽時由合約欄位同步）。

interface Row {
  state: CaseState;
  term_start: string | null;
  term_end: string | null;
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
            to_char(m.term_start, 'YYYY-MM-DD') AS term_start, to_char(m.term_end, 'YYYY-MM-DD') AS term_end
       FROM org.cases s
       JOIN org.cases m ON m.id = org.case_prerequisite_id(s.org_id, s.id, 'sublet_under') AND m.org_id = s.org_id AND m.case_kind = 'master_lease'
      WHERE s.id = $1 AND s.case_kind = 'sublease' AND s.org_id = current_setting('app.org_id', true)`,
    [subleaseCaseId],
  );
  const row = rows[0];
  return row ? { state: row.state, leaseStart: row.term_start, leaseEnd: row.term_end } : null;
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
  return {
    master: await loadMasterLeaseFactsOfSubleaseCase(tx, caseId),
    sublease: termOf(contract.fields),
    subleaseConsent: await subleaseConsentInForce(tx, caseId),
  };
}

/**
 * 轉租案件連到的包租案件，在呼叫者組織有沒有有效的「轉租同意」出租權源（#855 丙段，ADR-0112 決議 5）。
 * 權源由附件二完成時登錄，包租案件結束時失效，取消退租時重新登錄（#1455），讀 `org.leasing_authorities`。沒有連結或別的組織的案件回 false。
 */
export async function subleaseConsentInForce(tx: OrgTx, subleaseCaseId: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT coalesce(org.sublease_consent_in_force(org.case_prerequisite_id(s.org_id, s.id, 'sublet_under')), false) AS ok
       FROM org.cases s
      WHERE s.id = $1 AND s.case_kind = 'sublease' AND s.org_id = current_setting('app.org_id', true)`,
    [subleaseCaseId],
  );
  return rows[0]?.ok ?? false;
}
