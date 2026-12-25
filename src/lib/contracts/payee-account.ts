// 合約上的租金收款帳號（#1336）：完整帳號存在 org.contract_payee_accounts（migration 0500），合約欄位只留遮罩與版本號。
//
// 誰讀得到完整帳號由資料庫的讀取政策決定：主辦組織，與案件的出租人、承租人、共同承租人。其他人（例如經紀業者）讀不到那一列，
// 拿到的合約欄位只有遮罩，PDF 預覽也印遮罩。這裡不另做身分判斷，所以不會和資料庫的規則分成兩套。
// 注意：withPayeeAccount、getPayeeAccount 不得在 withCaseMemberTx 裡呼叫。那裡會把連線切成主辦組織，讀取政策看到的是主辦組織，
// 任何案件成員（包含經紀業者）都會讀到完整帳號。只在主辦組織的交易（inOrgTx、readInOrgTx）或當事人自己的連線裡呼叫。
// 稽核事件與合約歷程不寫帳號：存檔（saveDraft）本來就不寫稽核，這裡也不寫。
// 哪些合約類型收這個欄位由 lease-payment-terms 的 paymentTermsProfileOf 決定：住宅租賃、包租與轉租。包租 v5 以下與轉租 v4 以下存草稿時不收（#1316）。
// 轉租案件的屋主連轉租契約都讀不到（org.contracts 的讀取政策，MIL-211）；經紀業者與管理人員讀得到契約，帳號只有遮罩。

import type { ContractType } from '../labels';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { maskAccountNumber, normalizeAccountNumber, paymentTermsProfileOf } from '../lease-payment-terms/terms';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ContractFields, LeasePaymentTerms } from '../types';

type WithPaymentTerms = { paymentTerms?: LeasePaymentTerms | null };
const termsOf = (fields: ContractFields): LeasePaymentTerms | undefined => (fields as unknown as WithPaymentTerms).paymentTerms ?? undefined;

/** 拿掉指定鍵的副本。 */
const omit = <T extends object>(value: T, ...keys: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(value).filter(([k]) => !keys.includes(k)));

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

/** 存草稿時帳號的處理計畫。產生計畫不寫任何東西；`commit` 才寫帳號表。 */
export interface PayeeAccountPlan<F extends ContractFields> {
  /** 要寫入合約的欄位：沒有完整帳號，遮罩與版本號由伺服器端決定。 */
  stored: F;
  /**
   * 預覽 PDF 用的欄位：和主辦組織讀 `GET /api/contracts/{id}/pdf` 看到的相同，印完整帳號。
   * 不含版本號：帳號有改時，每次產生計畫都會產生新的版本號，放進來會讓同一份內容每次都不相同，量頁數的比對（preview-pdf.ts 的 previewLayoutKey）就永遠對不上。
   */
  printed: F;
  /** 把帳號寫進帳號表（或刪除）。沒有要改時什麼都不做。 */
  commit(): Promise<void>;
}

/**
 * 存草稿時處理帳號。`fields` 是請求併進草稿之後、要寫入的欄位；`stored` 是草稿原本的欄位。
 * - 請求的 `paymentTerms.transferAccount`：沒有這個鍵時帳號不變；null 或空字串時刪掉帳號；有值時存進帳號表。
 * - 請求把 `paymentTerms` 清成 null 時，帳號一起刪掉。
 * - 請求沒有 `paymentTerms`（`touched` 是 false）時，欄位與帳號都不動，`printed` 仍印草稿存的完整帳號。
 * - 請求自己帶的遮罩與版本號一律丟掉。帳號改了才換版本號。
 * 先拿計畫、做完其他會回 400 的檢查，才呼叫 `commit`：檢查不通過時帳號表不得已被改動。
 * 格式已由 paymentTermsInputError 檢查過。只在主辦組織的交易內、草稿狀態呼叫。
 */
export async function planPayeeAccount<F extends ContractFields>(
  tx: OrgTx,
  contractId: string,
  fields: F,
  storedFields: ContractFields,
  touched: boolean,
): Promise<PayeeAccountPlan<F>> {
  const noop = async () => {};
  const before = termsOf(storedFields);
  if (!touched) {
    const account = before?.transferAccountMasked ? await getPayeeAccount(tx, contractId) : null;
    return { stored: fields, printed: printable(fields, account), commit: noop };
  }
  const requested = termsOf(fields);
  if (!requested) {
    const rest = omit(fields, 'paymentTerms') as unknown as F;
    return { stored: rest, printed: rest, commit: () => deletePayeeAccount(tx, contractId) };
  }
  const { transferAccount } = requested;
  // 請求自己帶的遮罩、版本號與完整帳號都不進欄位：遮罩與版本號由這裡決定，完整帳號只進帳號表
  const terms = omit(requested, 'transferAccount', 'transferAccountMasked', 'transferAccountRevision') as unknown as LeasePaymentTerms;
  const keep = (): LeasePaymentTerms =>
    before?.transferAccountMasked ? { ...terms, transferAccountMasked: before.transferAccountMasked, transferAccountRevision: before.transferAccountRevision } : terms;
  const current = before?.transferAccountMasked ? await getPayeeAccount(tx, contractId) : null;
  let next: LeasePaymentTerms;
  let printedAccount: string | null;
  let commit = noop;
  if (transferAccount === undefined) {
    next = keep();
    printedAccount = current;
  } else if (transferAccount === null || transferAccount.trim() === '') {
    next = terms;
    printedAccount = null;
    commit = () => deletePayeeAccount(tx, contractId);
  } else {
    const account = normalizeAccountNumber(transferAccount);
    if (account === null) throw new Error('帳號格式必須先由 paymentTermsInputError 檢查');
    printedAccount = account;
    if (before?.transferAccountMasked && account === current) {
      next = keep();
    } else {
      next = { ...terms, transferAccountMasked: maskAccountNumber(account), transferAccountRevision: newUlid() };
      commit = () => putPayeeAccount(tx, contractId, account);
    }
  }
  return { stored: { ...fields, paymentTerms: next }, printed: printable({ ...fields, paymentTerms: next }, printedAccount), commit };
}

/** 預覽用：放回完整帳號，拿掉版本號。沒有帳號時只拿掉版本號。 */
function printable<F extends ContractFields>(fields: F, account: string | null): F {
  const terms = termsOf(fields);
  if (!terms) return fields;
  const rest = omit(terms, 'transferAccountRevision') as unknown as LeasePaymentTerms;
  return { ...fields, paymentTerms: account === null ? rest : { ...rest, transferAccount: account } };
}

/** 讀取的回應與 PDF 用：目前的身分讀得到完整帳號時，把它放回 `paymentTerms.transferAccount`。讀不到時欄位原樣（只有遮罩）。 */
export async function withPayeeAccount<C extends { id: string; contract_type: ContractType; fields: ContractFields }>(tx: OrgTx, contract: C): Promise<C> {
  const terms = termsOf(contract.fields);
  if (!paymentTermsProfileOf(contract.contract_type) || !terms?.transferAccountMasked) return contract;
  const account = await getPayeeAccount(tx, contract.id);
  if (account === null) return contract;
  return { ...contract, fields: { ...contract.fields, paymentTerms: { ...terms, transferAccount: account } } };
}

/** 複製合約欄位時的帳號處理（複製為新草稿、建立續約草稿共用）。 */
export interface PayeeCopy<F extends ContractFields> {
  /** 要寫進新草稿的欄位：來源有遮罩卻讀不到帳號時，拿掉遮罩與版本號，免得草稿有遮罩卻沒有帳號。 */
  fields: F;
  /** 新草稿的列建立之後呼叫（帳號表要草稿列先存在）。來源沒有帳號時什麼都不做。 */
  commit(targetId: string): Promise<void>;
}

/** 來源合約的帳號只讀一次。來源欄位沒有遮罩時，欄位原樣、不讀帳號表。 */
export async function preparePayeeCopy<F extends ContractFields>(tx: OrgTx, sourceId: string, fields: F): Promise<PayeeCopy<F>> {
  const terms = termsOf(fields);
  if (!terms?.transferAccountMasked) return { fields, commit: async () => {} };
  const account = await getPayeeAccount(tx, sourceId);
  if (account === null) {
    return { fields: { ...fields, paymentTerms: omit(terms, 'transferAccountMasked', 'transferAccountRevision') as unknown as LeasePaymentTerms }, commit: async () => {} };
  }
  return { fields, commit: (targetId) => putPayeeAccount(tx, targetId, account) };
}

/**
 * 送簽前檢查用：由雙方選的範本版本（租賃 v7、包租 v6、轉租 v5 起）選轉帳、欄位有遮罩，但完整帳號不在（`contract` 是 `withPayeeAccount` 之後的合約，沒有 `transferAccount`）。
 * 呼叫端必須是主辦組織，才讀得到帳號列；讀不到的身分拿到的合約沒有完整帳號，會被誤判成缺漏。
 */
export function payeeAccountMissing(contract: { contract_type: ContractType; fields: ContractFields }): boolean {
  if (!usesAgreedTerms(contract.contract_type, contract.fields)) return false;
  const t = termsOf(contract.fields);
  return t?.rentPayment === 'transfer' && !!t.transferAccountMasked && !t.transferAccount;
}
