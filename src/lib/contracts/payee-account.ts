// 合約上的租金收款帳號（#1336）：完整帳號存在 org.contract_payee_accounts（migration 0500），合約欄位只留遮罩與版本號。
//
// 誰讀得到完整帳號由資料庫的讀取政策決定：主辦組織，與案件的出租人、承租人、共同承租人。其他人（例如經紀業者）讀不到那一列，
// 拿到的合約欄位只有遮罩，PDF 預覽也印遮罩。這裡不另做身分判斷，所以不會和資料庫的規則分成兩套。
// 稽核事件與合約歷程不寫帳號：存檔（saveDraft）本來就不寫稽核，這裡也不寫。
// 哪些合約類型收這個欄位由 paymentTermsProfileOf 決定：目前只有住宅租賃，包租與轉租由 #1316 接上。

import type { ContractType } from '../labels';
import { LEASE_PAYMENT_PROFILE, maskAccountNumber, normalizeAccountNumber, type PaymentTermsProfile } from '../lease-payment-terms/terms';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields, LeasePaymentTerms } from '../types';

/** 這種合約有沒有租金支付、費用與稅費的欄位，以及用哪一份公告的差異。#1316 在這裡加上包租與轉租。 */
export function paymentTermsProfileOf(type: ContractType): PaymentTermsProfile | null {
  return type === 'lease' ? LEASE_PAYMENT_PROFILE : null;
}

type WithPaymentTerms = { paymentTerms?: LeasePaymentTerms | null };
const termsOf = (fields: ContractFields): LeasePaymentTerms | undefined => (fields as unknown as WithPaymentTerms).paymentTerms ?? undefined;

/** 讀完整帳號。讀不到（沒有存，或目前的身分沒有權限）回 null。 */
export async function getPayeeAccount(tx: OrgTx, contractId: string): Promise<string | null> {
  const { rows } = await tx.query<{ account_number: string }>('SELECT account_number FROM org.contract_payee_accounts WHERE contract_id = $1', [contractId]);
  return rows[0]?.account_number ?? null;
}

async function putPayeeAccount(tx: OrgTx, contractId: string, account: string): Promise<void> {
  await tx.query(
    `INSERT INTO org.contract_payee_accounts (id, org_id, contract_id, account_number)
     VALUES ($1, current_setting('app.org_id', true), $2, $3)
     ON CONFLICT (org_id, contract_id) DO UPDATE SET account_number = EXCLUDED.account_number`,
    [newUlid(), contractId, account],
  );
}

async function deletePayeeAccount(tx: OrgTx, contractId: string): Promise<void> {
  await tx.query('DELETE FROM org.contract_payee_accounts WHERE contract_id = $1', [contractId]);
}

/**
 * 存草稿時處理帳號。`fields` 是請求併進草稿之後、要寫入的欄位；`stored` 是草稿原本的欄位。
 * - 請求的 `paymentTerms.transferAccount`：沒有這個鍵時帳號不變；null 或空字串時刪掉帳號；有值時存進帳號表。
 * - 回傳要寫入的欄位：拿掉完整帳號，遮罩與版本號由這裡寫（請求帶的值一律丟掉）。帳號改了才換版本號。
 * - 請求把 `paymentTerms` 清成 null 時，帳號一起刪掉。
 * 格式已由 paymentTermsInputError 檢查過。只在主辦組織的交易內、草稿狀態呼叫。
 */
export async function storePayeeAccount<F extends ContractFields>(tx: OrgTx, contractId: string, fields: F, stored: ContractFields): Promise<F> {
  const requested = termsOf(fields);
  if (!requested) {
    await deletePayeeAccount(tx, contractId);
    const { paymentTerms: _drop, ...rest } = fields as F & WithPaymentTerms;
    return rest as unknown as F;
  }
  const { transferAccount, transferAccountMasked: _m, transferAccountRevision: _r, ...terms } = requested as LeasePaymentTerms & { transferAccount?: string | null };
  const before = termsOf(stored);
  const keep = (): LeasePaymentTerms =>
    before?.transferAccountMasked ? { ...terms, transferAccountMasked: before.transferAccountMasked, transferAccountRevision: before.transferAccountRevision } : terms;
  let next: LeasePaymentTerms;
  if (transferAccount === undefined) {
    next = keep();
  } else if (transferAccount === null || transferAccount.trim() === '') {
    await deletePayeeAccount(tx, contractId);
    next = terms;
  } else {
    const account = normalizeAccountNumber(transferAccount);
    if (account === null) throw new Error('帳號格式應先由 paymentTermsInputError 檢查');
    if (before?.transferAccountMasked && account === (await getPayeeAccount(tx, contractId))) {
      next = keep();
    } else {
      await putPayeeAccount(tx, contractId, account);
      next = { ...terms, transferAccountMasked: maskAccountNumber(account), transferAccountRevision: newUlid() };
    }
  }
  return { ...fields, paymentTerms: next };
}

/** 讀取的回應與 PDF 用：目前的身分讀得到完整帳號時，把它放回 `paymentTerms.transferAccount`。讀不到時欄位原樣（只有遮罩）。 */
export async function withPayeeAccount<C extends { id: string; contract_type: ContractType; fields: ContractFields }>(tx: OrgTx, contract: C): Promise<C> {
  const terms = termsOf(contract.fields);
  if (!paymentTermsProfileOf(contract.contract_type) || !terms?.transferAccountMasked) return contract;
  const account = await getPayeeAccount(tx, contract.id);
  if (account === null) return contract;
  return { ...contract, fields: { ...contract.fields, paymentTerms: { ...terms, transferAccount: account } } };
}

/** 複製為新草稿時一起複製帳號（欄位裡的遮罩與版本號隨欄位複製）。 */
export async function copyPayeeAccount(tx: OrgTx, sourceId: string, targetId: string): Promise<void> {
  const account = await getPayeeAccount(tx, sourceId);
  if (account !== null) await putPayeeAccount(tx, targetId, account);
}
