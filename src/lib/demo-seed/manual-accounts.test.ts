import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile } from '@/lib/ui-structure/source-scan';
import { withManualAccountsTable } from './login-accounts';
import { ACCOUNTS } from './mock-data/organizations';
import { TENANTS } from './mock-data/parties';

// 操作手冊與示範資料一致（#1088）。帳號只定義在示範資料，手冊不得出現定義裡沒有的示範 email。
// 失敗時：手冊寫了舊的或打錯的 email，改成帳號定義裡的 email；帳號表不同步時執行 npm run manual:accounts。

const MANUAL_DIR = 'docs/manual';
const ACCOUNTS_PAGE = 'docs/manual/getting-started/accounts.md';
// 承租人沒有帳號，但示範資料定義了他們的 email（簽約時填的位址），手冊得引用。
const KNOWN = new Set<string>([...ACCOUNTS.map((a) => a.email), ...TENANTS.map((t) => t.email)]);
// 手冊用 example.com 當示範信箱。只檢查這個網域，其他位址（如 name@example.com 的格式說明沒有，.invalid 的說明文字）不在範圍。
const EMAIL = /[A-Za-z0-9._-]+@example\.com/g;

describe('操作手冊的示範帳號', () => {
  const pages = listFiles(MANUAL_DIR, (p) => p.endsWith('.md'));

  it('每一頁出現的 example.com email 都在示範資料的帳號或承租人定義裡', () => {
    const unknown = pages.flatMap((page) => (readRepoFile(page).match(EMAIL) ?? []).filter((e) => !KNOWN.has(e)).map((e) => `${page}：${e}`));
    expect(unknown).toEqual([]);
  });

  it('「示範帳號與角色」頁的帳號表與帳號定義一致', () => {
    const doc = readRepoFile(ACCOUNTS_PAGE);
    expect(doc).toBe(withManualAccountsTable(doc));
  });
});
