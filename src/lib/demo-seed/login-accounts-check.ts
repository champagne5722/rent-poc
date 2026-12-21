// 登入頁示範帳號清單與實際帳號一致的檢查（#1132）。清單上的每個帳號登入後都必須有身分，
// 而且身分種類和帳號定義相符：平台營運者是 operator，其他是 org（組織身分）。
// 純函式：怎麼登入由呼叫端傳入（login-accounts.seeded.test.ts 用真實的登入流程，反例測試用假的）。

export type LoginIdentityKind = 'org' | 'operator' | 'none';

export interface LoginAccountExpectation {
  email: string;
  /** 帳號定義標為平台營運者。 */
  operator: boolean;
}

/** 回傳每個不一致的帳號的說明；全部一致回空陣列。 */
export async function loginAccountProblems(
  accounts: readonly LoginAccountExpectation[],
  identityOf: (email: string) => Promise<LoginIdentityKind>,
): Promise<string[]> {
  const problems: string[] = [];
  for (const account of accounts) {
    const kind = await identityOf(account.email);
    if (kind === 'none') problems.push(`${account.email}：登入後沒有身分`);
    else if (account.operator && kind !== 'operator') problems.push(`${account.email}：標為平台營運者，登入後的身分是 ${kind}`);
    else if (!account.operator && kind !== 'org') problems.push(`${account.email}：不是平台營運者，登入後的身分是 ${kind}，必須是組織身分`);
  }
  return problems;
}
