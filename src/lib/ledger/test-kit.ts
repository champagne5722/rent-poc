import type { OrgTx } from '../pg/with-tx';
import { newUlid } from '../pg/ulid';
import { postJournal } from './post';

// 只給測試用，正式程式不得匯入，index.ts 也不匯出。
// 這三種事件還沒有正式的業務函式，其他模組的測試要造出「曾經退還、扣抵、代收交付」的帳時走這裡，
// 不直接呼叫 postJournal（見 post.guard.test.ts 的守門）。有正式的業務函式之後，改用正式的並刪掉這一份。

export async function postDepositHistoryForTest(
  tx: OrgTx,
  eventType: 'deposit_returned' | 'deposit_deducted' | 'funds_handed_over',
  caseId: string,
  effectiveDate: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const posted = await postJournal(tx, { eventType, eventId: newUlid(), caseId, effectiveDate, payload });
  if (!posted.ok) throw new Error(JSON.stringify(posted.errors));
}
