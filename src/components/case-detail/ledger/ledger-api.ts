// 帳務區的網路呼叫（#1042）。只用既有 API：GET /api/cases/[id]/ledger、GET /api/payment-accounts、POST /api/cases/[id]/receipts。
// 每個函式回 { ok: true, data } 或 { ok: false, ... }，不丟例外。網路失敗時 status 是 0。

import type { DepositLedger } from '@/lib/case-ledger';
import { DEPOSIT_HOLDER_MESSAGE_TEXT } from '@/lib/labels/case-ledger-labels';
import type { PeriodView, ReceiptListItem } from '@/lib/ledger/receipts';

export interface LedgerSetup {
  /** 能不能登錄收租（出租人，或委託範圍含收租的代管業者）。控制項只看它，真正的檢查在 route。 */
  canRecordPayment: boolean;
  /** 不能登錄只是因為案件已結束時，這筆錢要記到哪裡（#1781）。 */
  caseEnded?: { message: string; renewalCaseId: string | null } | null;
  depositLedger: DepositLedger | null;
  depositBalance: number;
  depositCollected: number;
  prepaidBalance: number;
  periods: PeriodView[];
  receipts: ReceiptListItem[];
  defaultAccounts: { rentAccountId: string | null; depositAccountId: string | null } | null;
}

export interface AccountOption {
  id: string;
  name: string;
  holderKind: string;
  isCash: boolean;
  active: boolean;
}

export interface LedgerData {
  setup: LedgerSetup;
  accounts: AccountOption[];
}

const NETWORK_ERROR = '網路連線失敗，請稍後再試';

async function json(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function loadLedger(caseId: string): Promise<{ ok: true; data: LedgerData } | { ok: false; message: string }> {
  try {
    const [ledgerRes, accountsRes] = await Promise.all([fetch(`/api/cases/${caseId}/ledger`), fetch('/api/payment-accounts')]);
    if (!ledgerRes.ok) {
      const body = await json(ledgerRes);
      return { ok: false, message: typeof body.error === 'string' ? body.error : `讀取失敗（${ledgerRes.status}）` };
    }
    const setup = (await json(ledgerRes)).data as LedgerSetup | undefined;
    if (!setup || !Array.isArray(setup.periods) || !Array.isArray(setup.receipts)) return { ok: false, message: '帳務資料的格式不符，請稍後再試' };
    // 收款帳戶讀不到時，仍能看帳務；登錄表單的帳戶清單是空的
    const accounts = accountsRes.ok ? (((await json(accountsRes)).data ?? []) as AccountOption[]).filter((a) => a.active) : [];
    return { ok: true, data: { setup, accounts } };
  } catch {
    return { ok: false, message: NETWORK_ERROR };
  }
}

export interface ReceiptResult {
  prepaid: number;
  allocations: { periodKey: string; amount: number }[];
  evidenceReused: boolean;
  /** 同一個冪等鍵已入帳過，這次沒有新增。 */
  duplicate?: boolean;
}

export type PostReceiptResult =
  | { ok: true; data: ReceiptResult }
  | { ok: false; kind: 'holder_ack' | 'holder_blocked'; text: string }
  | { ok: false; kind: 'error'; message: string; /** 案件已結束而有續約案件時，這筆錢要去的那一件。 */ renewalCaseId?: string };

const noticeText = (notice: unknown): string => {
  const n = (notice ?? {}) as { text?: string; messageKey?: string | null };
  return n.text || (n.messageKey ? (DEPOSIT_HOLDER_MESSAGE_TEXT[n.messageKey] ?? '') : '');
};

export async function postReceipt(caseId: string, body: FormData): Promise<PostReceiptResult> {
  let res: Response;
  try {
    res = await fetch(`/api/cases/${caseId}/receipts`, { method: 'POST', body });
  } catch {
    return { ok: false, kind: 'error', message: NETWORK_ERROR };
  }
  const data = await json(res);
  if (res.ok) return { ok: true, data: data.data as ReceiptResult };
  if (res.status === 409 && data.code === 'holder_ack_required') return { ok: false, kind: 'holder_ack', text: noticeText(data.notice) };
  if (res.status === 422 && data.code === 'holder_blocked') return { ok: false, kind: 'holder_blocked', text: noticeText(data.notice) };
  const renewal = typeof data.renewalCaseId === 'string' ? { renewalCaseId: data.renewalCaseId } : {};
  return { ok: false, kind: 'error', message: typeof data.error === 'string' ? data.error : '登錄失敗', ...renewal };
}
