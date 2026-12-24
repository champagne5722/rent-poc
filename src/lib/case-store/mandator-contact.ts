import { appendAudit } from '../audit';
import {
  MANDATOR_CONTACT_KEYS,
  parseMandatorContact,
  type MandatorContact,
  type MandatorContactInput,
  type MandatorContactKey,
  type MandatorContactView,
} from '../mandator-contact-rules';
import { mandatorNoticeState, recordedMandatorChoice, type MandatorNoticeInput } from '../mandator-notice-choice';
import type { ManagementContractFields } from '../types';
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
// - 電子通知同意的委託人部分也在這裡寫（#1321），和三個欄位同一次存檔。業者寫不進去：存檔丟掉，資料庫的觸發器也擋（migration 0462）。

// 規則（欄位、格式、訊息）在純檔 `mandator-contact-rules.ts`，表單共用。這裡重新匯出，既有的呼叫端不用改。
export { MANDATOR_CONTACT_KEYS, parseMandatorContact };
export type { MandatorContact, MandatorContactInput, MandatorContactKey, MandatorContactView };

export type WriteMandatorContactResult = { ok: true } | { ok: false; reason: 'not_draft' };

/** 讀到的合約：狀態，與判斷電子通知要用的幾個鍵。 */
interface MandatorContractRow {
  id: string;
  status: string;
  contact: Partial<MandatorContact> | null;
  notice_fields: Pick<ManagementContractFields, 'templateVersion' | 'mandatorEmail' | 'managementTerms'>;
}

async function readRow(tx: CaseMemberTx): Promise<MandatorContractRow | null> {
  const { rows } = await tx.query<MandatorContractRow>(
    `SELECT c.id, c.status, c.fields -> 'mandatorContact' AS contact,
            jsonb_build_object('templateVersion', c.fields -> 'templateVersion', 'mandatorEmail', c.fields -> 'mandatorEmail',
                               'managementTerms', jsonb_build_object('electronicNotice', jsonb_build_object('mandator', c.fields #> '{managementTerms,electronicNotice,mandator}'))) AS notice_fields
       FROM org.contracts c
      WHERE c.org_id = $1 AND c.case_id = $2 AND c.contract_type = 'management'
        AND c.id = org.case_contract_id($1, $2)`,
    [tx.orgId, tx.caseId],
  );
  return rows[0] ?? null;
}

const noticeApplicable = (f: MandatorContractRow['notice_fields']): boolean => {
  const state = mandatorNoticeState(f as ManagementContractFields);
  return state === 'chosen' || state === 'pending';
};

/**
 * 寫委託人的三個欄位，與電子通知的同意（#1321，有帶時）。案件目前的合約必須是委託管理合約，而且是草稿，否則回 `not_draft`，什麼都不寫。
 * 只在合約是草稿時能寫：合約送出之後這些欄位凍結（欄位快照不可變，ADR-0006）。
 * 電子通知：選擇和已記錄的相同時不重寫（選擇的時間不變，交付日也不因此清空）。選的人與時間由資料庫的觸發器寫（migration 0462）。
 * 這份合約不問這一題（範本 v2 以下、代辦帳號）時，帶了也不寫。
 */
export async function writeMandatorContact(tx: CaseMemberTx, contact: MandatorContact, notice?: MandatorNoticeInput): Promise<WriteMandatorContactResult> {
  const patch: MandatorContact = {
    registeredAddress: contact.registeredAddress,
    mailingAddress: contact.mailingAddress,
    phone: contact.phone,
  };
  const current = await readRow(tx);
  if (!current || current.status !== 'draft') return { ok: false, reason: 'not_draft' };
  const recorded = recordedMandatorChoice(current.notice_fields);
  const writeNotice =
    notice !== undefined &&
    noticeApplicable(current.notice_fields) &&
    !(recorded && recorded.email === notice.email && recorded.platform === notice.platform && recorded.textVersion === notice.textVersion);
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE org.contracts c
        SET fields = CASE WHEN $4::jsonb IS NULL THEN f.next
                          ELSE jsonb_set(f.next, '{managementTerms}', coalesce(f.next -> 'managementTerms', '{}'::jsonb)
                                 || jsonb_build_object('electronicNotice', coalesce(f.next #> '{managementTerms,electronicNotice}', '{}'::jsonb) || jsonb_build_object('mandator', $4::jsonb)), true)
                     END,
            updated_at = now()
       FROM (SELECT x.id, jsonb_set(x.fields, '{mandatorContact}', coalesce(x.fields -> 'mandatorContact', '{}'::jsonb) || $3::jsonb, true) AS next
               FROM org.contracts x WHERE x.id = $5) f
      WHERE c.id = f.id
        AND c.org_id = $1
        AND c.case_id = $2
        AND c.contract_type = 'management'
        AND c.status = 'draft'
        AND c.id = org.case_contract_id($1, $2)
      RETURNING c.id`,
    [tx.orgId, tx.caseId, JSON.stringify(patch), writeNotice ? JSON.stringify(notice) : null, current.id],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_draft' };
  await appendAudit(tx, {
    action: 'contract.mandator_contact_fill',
    object: { type: 'contract', id: rows[0].id },
    payload: { caseId: tx.caseId, fields: [...MANDATOR_CONTACT_KEYS] },
  });
  if (writeNotice) {
    // 稽核只放選擇本身與文字版本，不放聯絡資料
    await appendAudit(tx, {
      action: 'contract.mandator_notice_choose',
      object: { type: 'contract', id: rows[0].id },
      payload: { caseId: tx.caseId, email: notice.email, platform: notice.platform, textVersion: notice.textVersion },
    });
  }
  return { ok: true };
}

/** 讀委託人自己填的三個欄位、電子通知的選擇與是否還能改。案件沒有目前的合約回 null。 */
export async function readMandatorContact(tx: CaseMemberTx): Promise<MandatorContactView | null> {
  const row = await readRow(tx);
  if (!row) return null;
  const contact = {} as MandatorContact;
  for (const key of MANDATOR_CONTACT_KEYS) contact[key] = typeof row.contact?.[key] === 'string' ? (row.contact[key] as string) : '';
  const applicable = noticeApplicable(row.notice_fields);
  const choice = applicable ? recordedMandatorChoice(row.notice_fields) : null;
  return {
    contactFilled: MANDATOR_CONTACT_KEYS.every((key) => contact[key].trim() !== ''),
    editable: row.status === 'draft',
    contact,
    notice: { applicable, choice: choice ? { email: choice.email, platform: choice.platform, chosenAt: choice.chosenAt } : null },
  };
}
