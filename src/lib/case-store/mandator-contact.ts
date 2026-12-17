import { appendAudit } from '../audit';
import {
  MANDATOR_CONTACT_KEYS,
  parseMandatorContact,
  type MandatorContact,
  type MandatorContactInput,
  type MandatorContactKey,
  type MandatorContactView,
} from '../mandator-contact-rules';
import type { CaseMemberTx } from './member-tx';

// 委託人自己填自己的資料（MIL-212 資料段二，公告應記載事項第 15 點）。
// 委託人是屋主組織的成員，寫的是業者組織的委託管理合約草稿，所以只能走 `withCaseMemberTx`，
// 動作是 `management.fill_mandator_contact`（只有 mandator 關係，只在案件是草稿時）。
//
// 規則：
// - 只寫三個欄位：戶籍地址、通訊地址、聯絡電話，存在合約欄位的 `mandatorContact`。別的欄位與別的合約碰不到：
//   SQL 只更新這一個鍵，而且限定 `tx.caseId` 的案件、案件目前的合約、合約類型是委託管理、合約狀態是草稿。
// - 業者存檔時不能改這三個欄位（`mergeManagementDraft` 不收 `mandatorContact`），但讀得到，要印進契約。
// - 稽核事件只放案件 ID 與欄位名稱，不放地址與電話。

// 規則（欄位、格式、訊息）在純檔 `mandator-contact-rules.ts`，表單共用。這裡重新匯出，既有的呼叫端不用改。
export { MANDATOR_CONTACT_KEYS, parseMandatorContact };
export type { MandatorContact, MandatorContactInput, MandatorContactKey, MandatorContactView };

export type WriteMandatorContactResult = { ok: true } | { ok: false; reason: 'not_draft' };

/**
 * 寫委託人的三個欄位。案件目前的合約必須是委託管理合約，而且是草稿，否則回 `not_draft`，什麼都不寫。
 * 只在合約是草稿時能寫：合約送出之後這三個欄位凍結（欄位快照不可變，ADR-0006）。
 */
export async function writeMandatorContact(tx: CaseMemberTx, contact: MandatorContact): Promise<WriteMandatorContactResult> {
  const patch: MandatorContact = {
    registeredAddress: contact.registeredAddress,
    mailingAddress: contact.mailingAddress,
    phone: contact.phone,
  };
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE org.contracts c
        SET fields = jsonb_set(c.fields, '{mandatorContact}', coalesce(c.fields -> 'mandatorContact', '{}'::jsonb) || $3::jsonb, true),
            updated_at = now()
      WHERE c.org_id = $1
        AND c.case_id = $2
        AND c.contract_type = 'management'
        AND c.status = 'draft'
        AND c.id = (SELECT k.current_contract_id FROM org.cases k WHERE k.id = $2 AND k.org_id = $1 AND k.case_kind = 'management')
      RETURNING c.id`,
    [tx.orgId, tx.caseId, JSON.stringify(patch)],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_draft' };
  await appendAudit(tx, {
    action: 'contract.mandator_contact_fill',
    object: { type: 'contract', id: rows[0].id },
    payload: { caseId: tx.caseId, fields: [...MANDATOR_CONTACT_KEYS] },
  });
  return { ok: true };
}

/** 讀委託人自己填的三個欄位與是否還能改。案件沒有目前的合約回 null。 */
export async function readMandatorContact(tx: CaseMemberTx): Promise<MandatorContactView | null> {
  const { rows } = await tx.query<{ status: string; contact: Partial<MandatorContact> | null }>(
    `SELECT c.status, c.fields -> 'mandatorContact' AS contact
       FROM org.contracts c
      WHERE c.org_id = $1 AND c.case_id = $2 AND c.contract_type = 'management'
        AND c.id = (SELECT k.current_contract_id FROM org.cases k WHERE k.id = $2 AND k.org_id = $1 AND k.case_kind = 'management')`,
    [tx.orgId, tx.caseId],
  );
  const row = rows[0];
  if (!row) return null;
  const contact = {} as MandatorContact;
  for (const key of MANDATOR_CONTACT_KEYS) contact[key] = typeof row.contact?.[key] === 'string' ? (row.contact[key] as string) : '';
  return {
    contactFilled: MANDATOR_CONTACT_KEYS.every((key) => contact[key].trim() !== ''),
    editable: row.status === 'draft',
    contact,
  };
}
