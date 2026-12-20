import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile } from '@/lib/ui-structure/source-scan';
import { withManualAccountsTable } from './login-accounts';
import { findManualAccountViolations, formatManualAccountViolation } from './manual-account-check';
import { ACCOUNTS } from './mock-data/organizations';
import { TENANTS } from './mock-data/parties';
import { PROPERTIES } from './mock-data/properties';

// 操作手冊與示範資料一致（#1088、#1089）。帳號只定義在示範資料，手冊出現的 example.com 帳號必須在定義裡且 canLogin 是 true。
// 失敗時：手冊寫了舊的或打錯的 email，改成帳號定義裡的 email；帳號表不同步時執行 npm run manual:accounts。

const MANUAL_DIR = 'docs/manual';
const ACCOUNTS_PAGE = 'docs/manual/getting-started/accounts.md';

describe('操作手冊的示範帳號', () => {
  const pages = listFiles(MANUAL_DIR, (p) => p.endsWith('.md'));

  it('每個 example.com 帳號都在示範資料的帳號定義裡，而且 canLogin 是 true', () => {
    const violations = findManualAccountViolations(
      pages.map((path) => ({ path, text: readRepoFile(path) })),
      ACCOUNTS,
      TENANTS,
    );
    expect(violations.map(formatManualAccountViolation)).toEqual([]);
  });

  it('手冊提到的示範物件編號都在示範資料的物件定義裡', () => {
    const known = new Set<string>(PROPERTIES.map((p) => p.code));
    const unknown = pages.flatMap((page) =>
      readRepoFile(page)
        .split('\n')
        .flatMap((text, i) => (text.match(/\b(?:RE|RA)-\d{2}\b/g) ?? []).filter((c) => !known.has(c)).map((c) => `${page}:${i + 1}：${c}`)),
    );
    expect(unknown).toEqual([]);
  });

  it('「示範帳號與角色」頁的帳號表與帳號定義一致', () => {
    const doc = readRepoFile(ACCOUNTS_PAGE);
    expect(doc).toBe(withManualAccountsTable(doc));
  });
});
