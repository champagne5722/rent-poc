import type { OrgTx } from './with-tx';

/**
 * 做一段寫入，結果不是 ok 就把這一段寫過的全部收回（#1594）。
 * 交易只有在丟錯時才回滾；函式回 { ok: false }、route 回 4xx 時照樣提交，已經寫的會留下來。
 */
export async function undoUnlessOk<R extends { ok: boolean }>(tx: OrgTx, fn: () => Promise<R>): Promise<R> {
  await tx.query('SAVEPOINT undo_unless_ok');
  const result = await fn();
  await tx.query(result.ok ? 'RELEASE SAVEPOINT undo_unless_ok' : 'ROLLBACK TO SAVEPOINT undo_unless_ok');
  return result;
}
