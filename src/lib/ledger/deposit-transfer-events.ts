// 押金從上一件案件轉入續約案件的兩個事件（#1557，規格 #1553）。
// 一筆分錄只屬於一件案件（ADR-0015 決議 3 的複合外鍵），所以一筆移轉是兩筆分錄，各在自己的案件：
//   deposit_transferred_out  上一件：借 liability.deposit.{上一件}，貸 asset.bank.{押金所在的帳戶}
//   deposit_transferred_in   續約案件：借 asset.bank.{帳戶}，貸 liability.deposit.{續約案件}
// 兩件在同一個組織時錢沒有離開收款帳戶，兩筆用相同的帳戶與金額。在不同組織時，轉入用續約案件那個組織自己的帳戶（ADR-0123 決議 9）。
// 兩種情況押金與帳戶的合計都不變。
// 和 ADR-0015 決議 2 的 deposit_transferred 不同：那是同一件案件換收款帳戶，負債不動。
// 業務事件 ID 是各自的案件編號：一件案件最多轉出一次、轉入一次，承租人從分錄也看不出另一件案件。

import { bankAccount, depositAccount } from './accounts';
import { defaultLedgerRegistry } from './events';
import { asRecord, readAmount, readId } from './payload';
import { defineLedgerEvent, extendLedgerRegistry, type ParseResult } from './registry';

/** 押金在哪些收款帳戶、各多少。 */
export interface DepositTransferPayload {
  accounts: { paymentAccountId: string; amount: number }[];
}

function parsePayload(raw: unknown): ParseResult<DepositTransferPayload> {
  const errors: string[] = [];
  const source = asRecord(raw, errors);
  const list = source?.accounts;
  if (!Array.isArray(list) || list.length === 0) return { ok: false, errors: [...errors, 'accounts 至少要有一個收款帳戶'] };
  const accounts = list.flatMap((item: unknown) => {
    const row = asRecord(item, errors);
    return row ? [{ paymentAccountId: readId(row, 'paymentAccountId', errors), amount: readAmount(row, 'amount', errors, { positive: true }) }] : [];
  });
  if (new Set(accounts.map((a) => a.paymentAccountId)).size !== accounts.length) errors.push('同一個收款帳戶不得重複');
  if (!Number.isSafeInteger(totalOf({ accounts }))) errors.push('移轉金額合計超過安全整數範圍');
  return errors.length === 0 ? { ok: true, value: { accounts } } : { ok: false, errors };
}

const totalOf = ({ accounts }: DepositTransferPayload) => accounts.reduce((sum, a) => sum + a.amount, 0);

export const depositTransferredOut = defineLedgerEvent<DepositTransferPayload>({
  type: 'deposit_transferred_out',
  label: '押金轉出到續約案件',
  parsePayload,
  template: (payload, { caseId }) => [
    { account: depositAccount(caseId), debit: totalOf(payload), credit: 0 },
    ...payload.accounts.map((a) => ({ account: bankAccount(a.paymentAccountId), debit: 0, credit: a.amount })),
  ],
});

export const depositTransferredIn = defineLedgerEvent<DepositTransferPayload>({
  type: 'deposit_transferred_in',
  label: '押金從上一件案件轉入',
  parsePayload,
  template: (payload, { caseId }) => [
    ...payload.accounts.map((a) => ({ account: bankAccount(a.paymentAccountId), debit: a.amount, credit: 0 })),
    { account: depositAccount(caseId), debit: 0, credit: totalOf(payload) },
  ],
});

export const depositTransferRegistry = extendLedgerRegistry(defaultLedgerRegistry, [depositTransferredOut, depositTransferredIn]);
