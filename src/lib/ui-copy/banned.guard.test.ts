// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { listFiles, globToRegExp, readRepoFile } from '../ui-structure/source-scan';
import banned from './banned.json';
import { bannedHitsIn, formatSourceHit, scanSourceCopy } from './check';
import { COPY_PAGES, TEMPLATE_DIR } from './pages';

// 給使用者看的字串不得用內部的詞，也不得解釋系統怎麼運作（成因二）。
// 掃原始碼裡的字串字面值、樣板字串與 JSX 文字：所有頁面範本、每一頁的頁面檔與主元件、產生文字的檔（pages.ts 的 copySources）。
// 禁用的詞與句型在 banned.json，每一筆有理由與改法。註解不掃。真的要用時在那一行或上一行寫 copy-ok: 加理由。
// 渲染後的畫面另外在 registry.guard.test.ts 掃一次，所以從別的檔帶進來的字也擋得到。

const isSource = (p: string) => /\.tsx?$/.test(p) && !/\.(test|fixture)\.tsx?$/.test(p);

function filesOf(page: (typeof COPY_PAGES)[number]): string[] {
  const covers = page.covers.map(globToRegExp);
  const pageFiles = [...listFiles('src/app', isSource), ...listFiles('src/components', isSource)].filter((p) => covers.some((re) => re.test(p)));
  return [...pageFiles, ...page.copySources];
}

describe('給使用者看的字串沒有禁用的詞與句型', () => {
  it('每一筆禁用的詞與句型都有理由與改法，句型的例子真的會被擋下（自我測試）', () => {
    for (const w of banned.words) {
      expect(w.reason.trim() && w.rewrite.trim() && w.from.trim(), `「${w.word}」缺理由、改法或出處`).not.toBe('');
      expect(bannedHitsIn(`前${w.word}後`).map((h) => h.rule)).toContain(w.word);
    }
    for (const p of banned.patterns) {
      expect(p.reason.trim() && p.rewrite.trim() && p.from.trim(), `${p.id} 缺理由、改法或出處`).not.toBe('');
      expect(bannedHitsIn(p.example).map((h) => h.rule), `${p.id} 的例子「${p.example}」沒有被擋下`).toContain(p.id);
    }
  });

  it('檢查器只看字串，不看註解與識別字；樣板字串整句一起看（自我測試）', () => {
    const source = [
      '// 健康度是內部的詞，註解得寫',
      "const healthLabel = '進行中的流動';",
      'const note = `件數與狀態由${source}算出`;',
      'const ok = <p>空置 77 天</p>;',
      '// copy-ok: 引用舊畫面的字當測試資料',
      "const quoted = '健康度';",
    ].join('\n');
    expect(scanSourceCopy('x.tsx', source).map((h) => [h.line, h.rule])).toEqual([[2, '流動'], [3, 'system-computes']]);
  });

  it('頁面範本', () => {
    const hits = listFiles(TEMPLATE_DIR, isSource).flatMap((f) => scanSourceCopy(f, readRepoFile(f)));
    expect(hits.map(formatSourceHit), hits.map(formatSourceHit).join('\n')).toEqual([]);
  });

  it.each(COPY_PAGES.map((p) => [p.name, p] as const))('%s：頁面檔、主元件與產生文字的檔', (_name, page) => {
    const files = filesOf(page);
    expect(files.length, '這一頁沒有掃到任何檔，檢查 pages.ts 的 covers 與 copySources').toBeGreaterThan(page.copySources.length);
    const hits = files.flatMap((f) => scanSourceCopy(f, readRepoFile(f)));
    expect(hits.map(formatSourceHit), hits.map(formatSourceHit).join('\n')).toEqual([]);
  });
});
