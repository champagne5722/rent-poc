import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listFiles } from './source-scan';

// G3（#1130、#1128 第四節）：基礎元件不改寫。ReUI 與 shadcn/ui 的原始碼（ui/、filters/、cascader/、hooks/）的內容雜湊，
// 必須和登記的一致。改了元件要同時更新登記檔，diff 裡看得到。外觀差異只經主題檔的 variants 調整。
// 更新登記：UPDATE_BASE_HASHES=1 npm test -- src/lib/ui-structure/base-components.guard.test.ts

const REGISTRY = 'src/lib/ui-structure/base-components.hashes.json';
const DIRS = ['ui', 'filters', 'cascader', 'hooks'];

export const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** 登記與實際的差異。純函式。 */
export function diffHashes(registered: Record<string, string>, actual: Record<string, string>) {
  const changed = Object.keys(actual).filter((f) => f in registered && registered[f] !== actual[f]);
  const added = Object.keys(actual).filter((f) => !(f in registered));
  const removed = Object.keys(registered).filter((f) => !(f in actual));
  return { changed, added, removed };
}

function currentHashes(): Record<string, string> {
  const files = DIRS.flatMap((d) => listFiles(`src/components/reui/${d}`, (p) => /\.(ts|tsx)$/.test(p)));
  return Object.fromEntries(files.map((f) => [f, sha(readFileSync(join(process.cwd(), f), 'utf8'))]));
}

describe('G3 基礎元件原始碼雜湊不變', () => {
  it('和登記檔一致', () => {
    const actual = currentHashes();
    if (process.env.UPDATE_BASE_HASHES === '1') writeFileSync(join(process.cwd(), REGISTRY), `${JSON.stringify(actual, null, 2)}\n`);
    const registered = JSON.parse(readFileSync(join(process.cwd(), REGISTRY), 'utf8')) as Record<string, string>;
    const diff = diffHashes(registered, actual);
    expect(diff, 'G3：基礎元件的原始碼和登記的雜湊不同。基礎元件不得改寫；若是升級 ReUI 或 shadcn/ui，用 UPDATE_BASE_HASHES=1 更新登記並在 PR 說明。').toEqual({ changed: [], added: [], removed: [] });
  });

  it('判斷：改了、新增、刪除都抓得到', () => {
    expect(diffHashes({ a: '1', b: '2', c: '3' }, { a: '1', b: 'x', d: '4' })).toEqual({ changed: ['b'], added: ['d'], removed: ['c'] });
    expect(diffHashes({ a: '1' }, { a: '1' })).toEqual({ changed: [], added: [], removed: [] });
  });
});
