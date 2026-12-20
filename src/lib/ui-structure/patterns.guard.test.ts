import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile, stripComments } from './source-scan';

// G15（#1130、#1128 第四節）：組合元件至少被兩個版型或頁面匯入。少於 2 時失敗。
// 另外：目錄（patterns/README.md）列出每一個組合元件。

const PATTERN_DIR = 'src/components/reui/patterns';
const name = (path: string) => path.split('/').pop()!.replace(/\.tsx$/, '');

/** 數每個組合元件被幾個檔案匯入（不含它自己與測試檔）。 */
export function importCounts(patterns: readonly string[], sources: ReadonlyMap<string, string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const pattern of patterns) {
    const importers = [...sources.entries()].filter(([file, source]) => file !== pattern && new RegExp(`from\\s+['"]@/components/reui/patterns/${name(pattern)}['"]`).test(source)).map(([file]) => file);
    out.set(pattern, importers);
  }
  return out;
}

const patterns = listFiles(PATTERN_DIR, (p) => p.endsWith('.tsx') && !p.endsWith('.test.tsx'));
const sourceFiles = [...listFiles('src', (p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p))];
const sources = new Map(sourceFiles.map((f) => [f, stripComments(readRepoFile(f))]));

describe('G15 組合元件至少被兩處用到', () => {
  it('目錄裡有組合元件（自我檢查）', () => {
    expect(patterns.length).toBeGreaterThan(0);
  });

  it('每個組合元件被至少 2 個檔案匯入', () => {
    const lacking = [...importCounts(patterns, sources)].filter(([, importers]) => importers.length < 2).map(([p, i]) => `${p}（${i.length} 處）`);
    expect(lacking, 'G15：這些組合元件用到的地方少於 2。改法：確認同一種區塊已在兩處出現再新增；只出現一處的區塊放在那個版型裡。').toEqual([]);
  });

  it('目錄 README 列出每一個組合元件', () => {
    const readme = readRepoFile(`${PATTERN_DIR}/README.md`);
    expect(patterns.filter((p) => !readme.includes(`\`${name(p)}\``))).toEqual([]);
  });

  describe('判斷', () => {
    const fake = new Map([
      [`${PATTERN_DIR}/A.tsx`, ''],
      ['t/One.tsx', `import A from '@/components/reui/patterns/A';`],
      ['t/Two.tsx', `import A from '@/components/reui/patterns/A';`],
      [`${PATTERN_DIR}/B.tsx`, ''],
    ]);
    it('用到兩處通過，一處失敗', () => {
      const counts = importCounts([`${PATTERN_DIR}/A.tsx`, `${PATTERN_DIR}/B.tsx`], fake);
      expect(counts.get(`${PATTERN_DIR}/A.tsx`)).toHaveLength(2);
      expect(counts.get(`${PATTERN_DIR}/B.tsx`)).toHaveLength(0);
    });
  });
});
