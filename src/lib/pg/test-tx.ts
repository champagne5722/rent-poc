import { currentTxDriver, useTxDriver } from './database';
import { createWithTx, type LooseDbContext, type Tx } from './with-tx';

// 測試準備資料與觀察用的 withTx：和正式的 withTx（database.ts）走同一個驅動，差別是不要求說出是誰在做。
// 測試常只寫組織（{ kind: 'org', orgId }）或只寫組織與當事人來建資料、讀結果；正式程式這樣寫編不過，執行期也被拒絕。
// 只給測試檔引用：正式程式引用它會被 org-membership.guard.test.ts 擋下，而且不在 vitest 裡執行時直接丟錯。

export { useTxDriver };

/** 同 database.ts 的 withTx，但收測試寫的寬鬆脈絡。帶當事人的仍然確認成員資格；有帶角色時也確認角色。 */
export function withTx<C extends LooseDbContext, R>(ctx: C, fn: (tx: Tx<C['kind']>) => Promise<R>): Promise<R> {
  if (process.env.VITEST === undefined) throw new Error('test-tx 的 withTx 只給測試用，正式程式用 database.ts 的 withTx');
  return createWithTx(currentTxDriver())(ctx, fn);
}
