import { withTx } from '../pg/database';
import { provisionAccount, type Account } from './account-service';

// 測試工具用：登入前先明確建立帳號（#424）。測試不再靠「通過驗證碼就建帳號」取得帳號。
// 帳號與成員資格的結果與登入第一次建帳號相同：帳號第一次建立時，依 env 補成員資格。能重複呼叫，帳號已存在時沿用。

export function createTestAccount(
  email: string,
  options: { now: Date; env?: Readonly<Record<string, string | undefined>> },
): Promise<Account> {
  return withTx({ kind: 'control' }, (tx) => provisionAccount(tx, { email, now: options.now, env: options.env ?? {} }));
}
