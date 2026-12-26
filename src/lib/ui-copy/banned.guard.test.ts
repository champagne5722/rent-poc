// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile } from '../ui-structure/source-scan';
import banned from './banned.json';
import { bannedHitsIn, glossaryAvoidEntries } from './check';
import { formatSourceHit, scanSourceCopy } from './source-copy';
import { copyPages, DESIGN_SYSTEM_DIRS } from './pages';

// 給使用者看的字串不得用內部的詞或 AI 味的詞，不得解釋系統怎麼運作，也不得用程式用語、檢查代號與詞彙表 _Avoid_ 欄的詞（#1133、G12）。
// 掃原始碼裡的字串字面值、樣板字串與 JSX 文字：頁面範本、組合元件、每個已遷移路由的頁面檔與主元件、產生文字的檔（pages.ts 的 copySources）。
// 已遷移路由的清單來自路由登記表（src/lib/ui-structure/route-registry.mjs）。禁用的詞與句型只在 banned.json 一處，每一筆有理由與改法。
// 註解不掃。真的要用時在那一行或上一行寫 copy-ok: 加理由。渲染後的畫面另外在 registry.guard.test.ts 掃一次。

const isSource = (p: string) => /\.tsx?$/.test(p) && !/\.(test|fixture)\.tsx?$/.test(p);
const AVOID = glossaryAvoidEntries(readRepoFile('GLOSSARY.md'));
const hitsOf = (files: string[]) => files.flatMap((f) => scanSourceCopy(f, readRepoFile(f), AVOID));

describe('給使用者看的字串沒有禁用的詞與句型', () => {
  it('每一筆禁用的詞與句型都有理由與改法，句型的例子真的會被擋下（自我測試）', () => {
    expect(banned.words.length).toBeGreaterThan(20);
    for (const w of banned.words) {
      expect(w.reason.trim() && w.rewrite.trim() && w.from.trim(), `「${w.word}」缺理由、改法或出處`).not.toBe('');
      expect(bannedHitsIn(`前${w.word}後`).map((h) => h.rule)).toContain(w.word);
    }
    for (const p of banned.patterns) {
      expect(p.reason.trim() && p.rewrite.trim() && p.from.trim(), `${p.id} 缺理由、改法或出處`).not.toBe('');
      expect(bannedHitsIn(p.example).map((h) => h.rule), `${p.id} 的例子「${p.example}」沒有被擋下`).toContain(p.id);
    }
  });

  it('使用者點名的「進行中的流動」被擋下（自我測試）', () => {
    expect(bannedHitsIn('進行中的流動').map((h) => h.rule)).toContain('流動');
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

  it('程式用語、檢查代號、詞彙表 _Avoid_ 欄的詞寫在字串裡會被擋下；例外只放行登記的那一段字（自我測試）', () => {
    const source = [
      "const a = '規則寫在 src/lib/x.ts';",
      "const b = <p>由 G5 檢查</p>;",
      "const c = '改用 ListRow';",
      "const d = '租約到期前通知屋主';",
      "const e = '這個 props 傳給 component';",
      "const ok = '合約到期前通知屋主';",
    ].join('\n');
    expect(scanSourceCopy('x.tsx', source, AVOID).map((h) => [h.line, h.rule])).toEqual([
      [1, 'code-path'],
      [2, 'check-code'],
      [3, 'code-name'],
      [4, 'avoid:租約'],
      [5, 'eng-jargon'],
    ]);
    // 登記的例外只對一模一樣的那一句有效
    expect(scanSourceCopy('x.tsx', "const t = '這份契約由{甲}蒐集你的個人資料。本平台由租房雲端管理平台的營運者營運。本平台受{乙}委託，依{丙}的指示保存並顯示這份契約。';", AVOID)).toEqual([]);
    expect(scanSourceCopy('x.tsx', "const t = '別的頁面｜租房雲端管理平台，請看 src/';", AVOID).length).toBeGreaterThan(0);
  });

  it('copy-ok: 後面沒有理由時不放行；有理由才放行（自我測試）', () => {
    const bare = ['// copy-ok:', "const a = '進行中的流動';", '// copy-ok: 引用舊畫面的字當測試資料', "const b = '進行中的流動';", "const c = '進行中的流動'; // copy-ok:"].join('\n');
    expect(scanSourceCopy('x.ts', bare).map((h) => h.line)).toEqual([2, 5]);
  });

  it('頁面範本與組合元件', () => {
    const files = DESIGN_SYSTEM_DIRS.flatMap((dir) => listFiles(dir, isSource));
    expect(files.length, '沒有掃到範本與組合元件').toBeGreaterThan(5);
    const hits = hitsOf(files).map(formatSourceHit);
    expect(hits, hits.join('\n')).toEqual([]);
  });

  it('登記表有已遷移的路由可以檢查', () => {
    expect(copyPages().length).toBeGreaterThan(0);
  });

  it.each(copyPages().map((p) => [p.route, p] as const))('%s：頁面檔、主元件與產生文字的檔', (_route, page) => {
    expect(page.files.length, '這一頁沒有要掃的檔').toBeGreaterThan(0);
    const hits = hitsOf(page.files).map(formatSourceHit);
    expect(hits, hits.join('\n')).toEqual([]);
  });
});
