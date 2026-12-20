import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile } from './source-scan';

// e2e 開新的瀏覽器 context 時必須明寫 storageState（#1132，CI run 50656811380）。
// playwright.config.ts 的 flows 專案預設 storageState 是屋主的登入狀態，在測試裡呼叫 browser.newContext() 沒寫 storageState 時，
// 新的 context 會帶著屋主的 session：要登入平台營運者時 /login 被導到 /owner，登入一直重試到逾時，之後的 API 用屋主身分呼叫得到 403。
// 要用乾淨的 context 時用 e2e/baseline/session.ts 的 newUserContext（它明寫 storageState），或自己寫 storageState。

/** 回傳沒有寫 storageState 的 browser.newContext( 呼叫，格式「檔案:行」。 */
export function contextsWithoutStorageState(files: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const [file, source] of files) {
    for (const match of source.matchAll(/browser\.newContext\(/g)) {
      // 取到對應的右括號為止的參數
      let depth = 0;
      let end = match.index + match[0].length - 1;
      for (; end < source.length; end += 1) {
        if (source[end] === '(') depth += 1;
        if (source[end] === ')' && --depth === 0) break;
      }
      const args = source.slice(match.index, end);
      if (!/\bstorageState\b/.test(args)) out.push(`${file}:${source.slice(0, match.index).split('\n').length}`);
    }
  }
  return out;
}

describe('e2e 的新 context 明寫 storageState', () => {
  it('e2e 底下每個 browser.newContext( 都寫了 storageState', () => {
    const files = new Map(listFiles('e2e', (p) => p.endsWith('.ts')).map((f) => [f, readRepoFile(f)]));
    expect(contextsWithoutStorageState(files), '改法：用 e2e/baseline/session.ts 的 newUserContext，或在參數寫 storageState').toEqual([]);
  });

  it('判斷：沒寫的抓到，寫了的放過', () => {
    const files = new Map([
      ['a.ts', 'const c = await browser.newContext({ ...FIXED_ENVIRONMENT, deviceScaleFactor: 2 });'],
      ['b.ts', 'const c = await browser.newContext({ storageState: { cookies: [], origins: [] } });'],
      ['c.ts', 'const c = await browser.newContext({\n  ...env,\n  storageState: options.storageState,\n});'],
    ]);
    expect(contextsWithoutStorageState(files)).toEqual(['a.ts:1']);
  });
});
