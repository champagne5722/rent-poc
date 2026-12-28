import type { OrgTx } from '../pg/with-tx';
import { defaultLedgerRegistry, receiptConfirmed } from './events';
import { postJournal } from './post';
import { extendLedgerRegistry } from './registry';

// 只驗分錄本身的測試用。形狀和 receipt_confirmed 一樣，但不是入帳：
// 入帳的分錄必須同時有入帳確認，而且一次只有一個用途（0622，#1793），由 confirm-receipt-limits.pglite.test.ts 與 receipt-limits-schema.test.ts 驗。
export const TEST_POSTING = 'test_posting';
const registry = extendLedgerRegistry(defaultLedgerRegistry, [{ ...receiptConfirmed, type: TEST_POSTING }]);

export const postTestJournal = (tx: OrgTx, input: Parameters<typeof postJournal>[1], events = registry) => postJournal(tx, input, events);
