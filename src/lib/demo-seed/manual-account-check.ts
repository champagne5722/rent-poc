// 操作手冊的示範帳號檢查（#1089）。手冊出現的每個 example.com email 都必須在示範資料的帳號定義裡，而且 canLogin 是 true。
// 承租人沒有帳號，手冊填表時引用的承租人 email 以承租人定義為準。

export interface ManualPage {
  path: string;
  text: string;
}

export type ManualAccountViolationReason = 'unknown' | 'cannot_login';

export interface ManualAccountViolation {
  path: string;
  line: number;
  email: string;
  reason: ManualAccountViolationReason;
}

const EMAIL = /[A-Za-z0-9._-]+@example\.com/g;

export function findManualAccountViolations(
  pages: readonly ManualPage[],
  accounts: readonly { email: string; canLogin: boolean }[],
  tenants: readonly { email: string }[],
): ManualAccountViolation[] {
  const accountByEmail = new Map(accounts.map((a) => [a.email, a]));
  const tenantEmails = new Set(tenants.map((t) => t.email));
  const violations: ManualAccountViolation[] = [];
  for (const page of pages) {
    page.text.split('\n').forEach((lineText, index) => {
      for (const email of lineText.match(EMAIL) ?? []) {
        const account = accountByEmail.get(email);
        if (account) {
          if (!account.canLogin) violations.push({ path: page.path, line: index + 1, email, reason: 'cannot_login' });
        } else if (!tenantEmails.has(email)) {
          violations.push({ path: page.path, line: index + 1, email, reason: 'unknown' });
        }
      }
    });
  }
  return violations;
}

export function formatManualAccountViolation(v: ManualAccountViolation): string {
  const why =
    v.reason === 'unknown'
      ? '不在示範資料的帳號定義裡（src/lib/demo-seed/mock-data/organizations.ts）'
      : '的 canLogin 是 false，沒有人能用它登入';
  return `${v.path}:${v.line}：${v.email} ${why}`;
}
