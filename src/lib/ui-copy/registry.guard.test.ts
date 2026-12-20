// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { designSystemPages } from '../../../eslint.config.mjs';
import { bannedHitsIn, DOMAIN_KINDS, glossaryAvoidWords, registeredTermOf, TERMS, termPattern, visibleCopyOf } from './check';
import { COPY_PAGES } from './pages';

// 畫面上的用詞必須登記（成因一：用內部的詞當標題）。
// 把每一頁渲染出來，取出畫面上的字（標題、統計名稱、標籤、空狀態、給報讀器的名稱），逐段比對 terms.json。
// 沒登記的字讓測試失敗；登記時必須寫來源，來源在下面逐筆查證。使用者自己的資料（地址、名稱）與純數字不比對。
// 修正方式：先看這個詞是不是使用者會講的詞。是，就在 terms.json 登記並寫來源（GLOSSARY.md 的詞條、同類產品的用詞加網址，或既有的名稱來源）；
// 不是，就改用登記表裡已經有的詞。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const GLOSSARY = read('GLOSSARY.md');

/** 詞彙表的一個詞條：從「**詞（English）**：」到下一個詞條或標題之前。 */
function glossaryEntry(term: string): string | null {
  const start = GLOSSARY.indexOf(`**${term}（`);
  if (start < 0) return null;
  const rest = GLOSSARY.slice(start + 2);
  const end = rest.search(/\n(\*\*|#)/);
  return end < 0 ? rest : rest.slice(0, end);
}

const rendered = COPY_PAGES.flatMap((page) => page.renders().map((r) => ({ page: page.name, ...r, copy: visibleCopyOf(r.html) })));

describe('畫面上的用詞都有登記', () => {
  it('檢查器取得到字，也分得出使用者的資料（自我測試）', () => {
    const html = '<main><h2 id="x">要處理</h2><span>3</span><div data-copy="data">臺北市某路 1 號</div><div aria-label="載入中"><p>空置 77 天</p></div><img alt="圖"/></main>';
    expect(visibleCopyOf(html)).toEqual(['要處理', '載入中', '空置 77 天', '圖']);
    expect(registeredTermOf('空置 77 天')?.text).toBe('空置 {n} 天');
    expect(registeredTermOf('空置很久')).toBeNull();
    expect(registeredTermOf('進行中的流動')).toBeNull();
  });

  it('每一頁每一種畫面上的字，都對得到登記表的一筆', () => {
    const missing = rendered.flatMap((r) => r.copy.filter((text) => !registeredTermOf(text)).map((text) => `${r.page}（${r.name}）：「${text}」沒有登記`));
    expect([...new Set(missing)], `畫面上有沒登記的字。在 src/lib/ui-copy/terms.json 登記並寫來源，或改用已登記的詞：\n${[...new Set(missing)].join('\n')}`).toEqual([]);
  });

  it('畫面上沒有禁用的詞與句型（含使用者的資料以外的全部文字）', () => {
    const hits = rendered.flatMap((r) => r.copy.flatMap((text) => bannedHitsIn(text).map((h) => `${r.page}（${r.name}）：「${text}」用了「${h.match}」。${h.reason}改法：${h.rewrite}`)));
    expect([...new Set(hits)], [...new Set(hits)].join('\n')).toEqual([]);
  });

  it('登記的每一筆都真的出現在畫面上（沒有用不到的登記）', () => {
    const all = new Set(rendered.flatMap((r) => r.copy));
    const unused = TERMS.filter((term) => ![...all].some((text) => termPattern(term.text).test(text))).map((term) => term.text);
    expect(unused, `這些登記沒有任何畫面用到。拿掉，或在 pages.ts 補上會顯示它的畫面：${unused.join('、')}`).toEqual([]);
  });

  it('改用頁面範本的頁面都在 pages.ts 有一筆', () => {
    const covered = new Set(COPY_PAGES.flatMap((p) => p.covers));
    const uncovered = (designSystemPages as string[]).filter((glob) => !covered.has(glob));
    expect(uncovered, `這些頁面改用了頁面範本，但文字還沒有受檢查。在 src/lib/ui-copy/pages.ts 加一筆：${uncovered.join('、')}`).toEqual([]);
  });
});

describe('登記表的每一筆都有查得到的來源', () => {
  it('同一段字只登記一次', () => {
    const texts = TERMS.map((t) => t.text);
    expect(texts.filter((t, i) => texts.indexOf(t) !== i)).toEqual([]);
  });

  it('登記的字本身不含禁用的詞與句型', () => {
    const hits = TERMS.flatMap((t) => bannedHitsIn(t.text).map((h) => `「${t.text}」用了「${h.match}」`));
    expect(hits).toEqual([]);
  });

  it('登記的字不用 GLOSSARY.md _Avoid_ 欄的詞；要保留的（法定文件名）必須寫理由', () => {
    const avoid = glossaryAvoidWords(GLOSSARY);
    expect(avoid.length).toBeGreaterThan(100);
    expect(avoid).toContain('租約');
    const hits = TERMS.flatMap((t) =>
      avoid.filter((w) => t.text.includes(w) && !(t.keepsAvoided?.reason.trim() && t.keepsAvoided.words.includes(w))).map((w) => `「${t.text}」用了 GLOSSARY.md _Avoid_ 欄的「${w}」`),
    );
    expect(hits, `改用詞條定義欄的詞；法定文件名這類必須保留原文的，在 terms.json 那一筆寫 keepsAvoided 與理由：\n${hits.join('\n')}`).toEqual([]);
  });

  it.each(TERMS.map((t) => [t.text, t] as const))('「%s」', (_text, term) => {
    const s = term.source;
    if ((DOMAIN_KINDS as readonly string[]).includes(term.kind)) {
      expect(s.type, `「${term.text}」是${term.kind}，來源必須是 glossary、product 或 code，不得是 generic`).not.toBe('generic');
    } else {
      expect(['action', 'empty', 'aria'], `「${term.text}」的 kind「${term.kind}」不在清單內`).toContain(term.kind);
    }
    if (s.type === 'glossary') {
      const entry = glossaryEntry(s.term);
      expect(entry, `GLOSSARY.md 沒有「${s.term}」這個詞條`).not.toBeNull();
      if (s.quote) expect(entry, `GLOSSARY.md「${s.term}」的定義裡沒有「${s.quote}」`).toContain(s.quote);
    } else if (s.type === 'product') {
      expect(s.name.trim()).not.toBe('');
      expect(s.theirTerm.trim(), `「${term.text}」要寫同類產品畫面上的原文`).not.toBe('');
      expect(s.url).toMatch(/^https:\/\/\S+$/);
    } else if (s.type === 'code') {
      expect(existsSync(join(ROOT, s.file)), `找不到 ${s.file}`).toBe(true);
      const content = read(s.file);
      expect(content, `${s.file} 裡沒有 ${s.symbol}`).toContain(s.symbol);
      // 沒有 {n} 這類位置的字，必須原樣出現在那個檔裡
      if (!term.text.includes('{')) expect(content, `${s.file} 裡沒有「${term.text}」`).toContain(term.text);
    } else {
      expect(s.reason.trim(), `「${term.text}」用 generic 來源時必須寫理由`).not.toBe('');
    }
  });
});
