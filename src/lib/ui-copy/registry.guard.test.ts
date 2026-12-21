// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ROUTE_REGISTRY } from '../ui-structure/route-registry.mjs';
import { bannedHitsIn, bareFactTerms, copyHitsIn, DOMAIN_KINDS, EXCEPTIONS, glossaryAvoidEntries, glossaryAvoidWords, hasException, isRegisteredCopy, registeredTermOf, routesWithoutRenderer, TERMS, termPattern, visibleCopyOf } from './check';
import { copyPages, migratedRoutes, RENDERERS } from './pages';
import { copyStringsOf, sourceLiterals } from './source-copy';

// 畫面上的用詞必須登記（#1133、G12）。
// 把登記表（route-registry.mjs）裡每個已遷移的路由渲染出來，取出畫面上的字（標題、標籤、空狀態、給報讀器的名稱），逐段比對 terms.json。
// 沒登記的字讓測試失敗；登記時必須寫來源，來源在下面逐筆查證。使用者自己的資料（名稱、地址）與純數字不比對。
// 展示站的字寫在資料檔（catalog.ts 等）：畫面上對得到資料檔裡寫的字就算有來源（pages.ts 的 DERIVED_FROM），不逐句抄進 terms.json。
// 兩種來源的字都照樣查禁用詞：程式用語、檢查代號、詞彙表 _Avoid_ 欄的詞（GLOSSARY.md）。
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

const AVOID = glossaryAvoidEntries(GLOSSARY);

/** 每一頁資料檔裡寫的字（比對式）。 */
const literalsOf = new Map(copyPages().map((page) => [page.route, page.derivedFrom.flatMap((f) => sourceLiterals(f, read(f)))] as const));

const rendered = (
  await Promise.all(
    copyPages().map(async (page) =>
      (await page.renders()).map((r) => ({
        route: page.route,
        ...r,
        // 畫面上的字，加上靜態畫面看不到、使用者會讀到的字（確認視窗、錯誤訊息）
        copy: [...visibleCopyOf(r.html).filter((text) => !r.userData.some((d) => text === d)), ...(r.extra ?? [])],
      })),
    ),
  )
).flat();

describe('畫面上的用詞都有登記', () => {
  it('檢查器取得到字，也分得出使用者的資料（自我測試）', () => {
    const html = '<main><h2 id="x">要處理</h2><span>3</span><div data-copy="data">臺北市某路 1 號</div><div aria-label="載入中"><p>空置 77 天</p></div><img alt="圖"/><script>var a = "雜訊";</script></main>';
    expect(visibleCopyOf(html)).toEqual(['要處理', '載入中', '空置 77 天', '圖']);
    expect(termPattern('空置 {n} 天').test('空置 77 天')).toBe(true);
    expect(termPattern('空置 {n} 天').test('空置很久')).toBe(false);
    expect(visibleCopyOf('<p>業別核對 · 甲公司 · A12</p>')).toEqual(['業別核對', '甲公司', 'A12']);
    expect(registeredTermOf('租賃住宅代管業者、不動產經紀業者')).not.toBeNull();
    expect(registeredTermOf('租賃住宅代管業者、進行中的流動')).toBeNull();
    expect(registeredTermOf('空置很久')).toBeNull();
    expect(registeredTermOf('進行中的流動')).toBeNull();
    // React 在相鄰的文字節點之間放註解：合成一段
    expect(visibleCopyOf('<p>空置 <!-- -->77<!-- --> 天</p>')).toEqual(['空置 77 天']);
  });

  it('已遷移的路由每一條都有渲染設定；渲染設定的路由都在登記表（登記表是唯一清單）', () => {
    const migrated = migratedRoutes();
    expect(migrated.length).toBeGreaterThan(0);
    expect(routesWithoutRenderer(migrated, RENDERERS), '這些已遷移的路由還沒有文字檢查。在 src/lib/ui-copy/pages.ts 的 RENDERERS 加一筆：').toEqual([]);
    expect(Object.keys(RENDERERS).filter((r) => !migrated.includes(r)), 'pages.ts 有對不到已遷移路由的渲染設定').toEqual([]);
    expect(ROUTE_REGISTRY.length).toBeGreaterThan(migrated.length);
  });

  it('每一條路由至少渲染一種畫面，而且取得到字', () => {
    for (const page of copyPages()) {
      const mine = rendered.filter((r) => r.route === page.route);
      expect(mine.length, `${page.route} 沒有渲染任何畫面`).toBeGreaterThan(0);
      for (const r of mine) expect(r.copy.length, `${page.route}（${r.name}）取不到任何字`).toBeGreaterThan(0);
    }
  });

  it('每一條路由每一種畫面上的字，都對得到登記表的一筆，或這一頁資料檔裡寫的字', () => {
    const missing = rendered.flatMap((r) => r.copy.filter((text) => !isRegisteredCopy(text, literalsOf.get(r.route))).map((text) => `${r.route}（${r.name}）：「${text}」沒有登記`));
    expect([...new Set(missing)], `畫面上有沒登記的字。在 src/lib/ui-copy/terms.json 登記並寫來源，或改用已登記的詞：\n${[...new Set(missing)].join('\n')}`).toEqual([]);
  });

  it('畫面上沒有禁用的詞與句型：程式用語、檢查代號、詞彙表 _Avoid_ 欄的詞（來源是登記表或資料檔都一樣）', () => {
    const hits = rendered.flatMap((r) => r.copy.flatMap((text) => copyHitsIn(text, AVOID).map((h) => `${r.route}（${r.name}）：「${text}」用了「${h.match}」。${h.reason}改法：${h.rewrite}`)));
    expect([...new Set(hits)], [...new Set(hits)].join('\n')).toEqual([]);
  });

  it('登記的每一筆都真的出現在畫面上（沒有用不到的登記）', () => {
    const all = new Set(rendered.flatMap((r) => r.copy));
    const unused = TERMS.filter((term) => ![...all].some((text) => termPattern(term.text).test(text))).map((term) => term.text);
    expect(unused, `這些登記沒有任何畫面用到。拿掉，或在 pages.ts 補上會顯示它的畫面：${unused.join('、')}`).toEqual([]);
  });

  it('例外都寫了理由與規則，而且真的用得到（沒有過期的例外）', () => {
    const all = new Set(rendered.flatMap((r) => r.copy));
    const strings = copyPages().flatMap((p) => p.files.flatMap((f) => copyStringsOf(f, read(f))));
    for (const e of EXCEPTIONS) {
      expect(e.reason.trim(), `例外「${e.text}」必須寫理由`).not.toBe('');
      expect(e.rules.length, `例外「${e.text}」必須寫它放行的規則`).toBeGreaterThan(0);
      const used = [...all, ...strings].some((text) => termPattern(e.text).test(text));
      expect(used, `例外「${e.text}」沒有任何畫面或原始碼用到。拿掉它`).toBe(true);
    }
  });
});

describe('每一條檢查故意寫錯時會失敗', () => {
  const literals = sourceLiterals('x.ts', "const a = '新的字'; const b = `共 ${'n'} 筆資料`; const c = `${'x'}`;");

  it('沒登記的字：不在登記表、也不在資料檔裡的字被抓到', () => {
    expect(isRegisteredCopy('隨便寫的新字', [])).toBe(false);
    expect(isRegisteredCopy('隨便寫的新字', literals)).toBe(false);
    expect(isRegisteredCopy('新的字', literals)).toBe(true);
    expect(isRegisteredCopy('共 5 筆資料', literals)).toBe(true);
    // 只有位置、沒有固定文字的樣板不收，免得什麼字都對得到
    expect(isRegisteredCopy('隨便', sourceLiterals('x.ts', 'const c = `${x}`;'))).toBe(false);
  });

  it('資料檔裡寫的字不會讓禁用詞過關：來源是資料檔的字照樣查禁用詞', () => {
    const bad = ['規則寫在 src/lib/theme.css', '由 G5 檢查', '使用 ListRow 元件', '依據 ADR-0110 決定', '這個 props 傳給 component', '租約內容', '空置 77 天；報修 14 天'];
    for (const text of bad) {
      const fromSource = sourceLiterals('x.ts', `const t = ${JSON.stringify(text)};`);
      expect(isRegisteredCopy(text, fromSource), `「${text}」在資料檔裡，算有來源`).toBe(true);
      expect(copyHitsIn(text, AVOID), `「${text}」必須被禁用詞擋下`).not.toEqual([]);
    }
  });

  it('三類禁用的字各被擋下：程式用語、檢查代號、詞彙表 _Avoid_ 欄的詞', () => {
    expect(copyHitsIn('見 src/lib/x.ts', AVOID).map((h) => h.rule)).toContain('code-path');
    expect(copyHitsIn('詳見 package.json', AVOID).map((h) => h.rule)).toContain('code-path');
    expect(copyHitsIn('守住它的檢查 G12', AVOID).map((h) => h.rule)).toContain('check-code');
    expect(copyHitsIn('票 #1133', AVOID).map((h) => h.rule)).toContain('decision-ref');
    expect(copyHitsIn('改用 ListRow', AVOID).map((h) => h.rule)).toContain('code-name');
    expect(copyHitsIn('className 寫在這', AVOID).map((h) => h.rule)).toContain('code-name');
    expect(copyHitsIn('每個 component 一個 props', AVOID).map((h) => h.rule)).toContain('eng-jargon');
    expect(copyHitsIn('用 Button 送出', AVOID).map((h) => h.rule)).toContain('component-name');
    expect(copyHitsIn('租約到期', AVOID).map((h) => h.rule)).toContain('avoid:租約');
    // 色碼不是票號
    expect(copyHitsIn('在白底（#123456）上', AVOID)).toEqual([]);
  });

  it('例外只放行登記的那一段字與那一條規則', () => {
    const exception = [{ text: '退回的同意書不計入門檻。', rules: ['counting-rule'], reason: '測試' }];
    expect(copyHitsIn('退回的同意書不計入門檻。', [], undefined, exception)).toEqual([]);
    expect(copyHitsIn('退回的同意書不計入門檻。', [], undefined, [])).not.toEqual([]);
    // 換一句話、或同一句帶別的禁用詞，例外不適用
    expect(copyHitsIn('逾期的款項不計入門檻。', [], undefined, exception)).not.toEqual([]);
    expect(copyHitsIn('退回的同意書不計入門檻。', [{ word: '同意書', term: '共有人同意書' }], undefined, exception).map((h) => h.rule)).toEqual(['avoid:同意書']);
    expect(hasException('別的字', 'counting-rule', exception)).toBe(false);
    expect(hasException('退回的同意書不計入門檻。', 'dash', exception)).toBe(false);
  });

  it('事實標籤沒有數字被抓到', () => {
    expect(bareFactTerms([{ kind: 'fact', text: '空置很久' }, { kind: 'fact', text: '空置 {n} 天' }, { kind: 'status', text: '簽署中' }])).toEqual(['空置很久']);
    expect(() => termPattern('空置 {nope} 天')).toThrow();
  });

  it('已遷移的路由沒有渲染設定被抓到', () => {
    expect(routesWithoutRenderer(['/desk', '/new-page'], { '/desk': () => [] })).toEqual(['/new-page']);
    expect(routesWithoutRenderer(['/desk'], { '/desk': () => [] })).toEqual([]);
  });
});

describe('登記表的每一筆都有查得到的來源', () => {
  it('同一段字只登記一次', () => {
    const texts = TERMS.map((t) => t.text);
    expect(texts.filter((t, i) => texts.indexOf(t) !== i)).toEqual([]);
  });

  it('事實標籤必須帶數字：kind 是 fact 的字至少有一個數字位置', () => {
    const bare = bareFactTerms(TERMS);
    expect(bare, `事實標籤得寫出數字（例如「空置 {n} 天」）。沒有數字的，改成帶數字，或把 kind 改成 status、stat：${bare.join('、')}`).toEqual([]);
  });

  it('登記的字本身不含禁用的詞與句型', () => {
    const hits = TERMS.flatMap((t) => bannedHitsIn(t.text).filter((h) => !hasException(t.text, h.rule)).map((h) => `「${t.text}」用了「${h.match}」`));
    expect(hits).toEqual([]);
  });

  it('登記的字不用 GLOSSARY.md _Avoid_ 欄的詞；要保留的（法定文件名）必須寫理由', () => {
    const avoid = glossaryAvoidWords(GLOSSARY);
    expect(avoid.length).toBeGreaterThan(100);
    expect(avoid).toContain('租約');
    const hits = TERMS.flatMap((t) =>
      avoid.filter((w) => t.text.includes(w) && !hasException(t.text, `avoid:${w}`) && !(t.keepsAvoided?.reason.trim() && t.keepsAvoided.words.includes(w))).map((w) => `「${t.text}」用了 GLOSSARY.md _Avoid_ 欄的「${w}」`),
    );
    expect(hits, `改用詞條定義欄的詞；法定文件名這類必須保留原文的，在 terms.json 那一筆寫 keepsAvoided 與理由：\n${hits.join('\n')}`).toEqual([]);
  });

  it('GLOSSARY.md 的「資產總覽」「需要注意清單」定義用「合約」，不用「租約」（#1133）', () => {
    for (const term of ['資產總覽', '需要注意清單']) {
      const entry = glossaryEntry(term);
      expect(entry, `GLOSSARY.md 沒有「${term}」`).not.toBeNull();
      const definition = entry!.split('\n_Avoid_')[0];
      expect(definition, `「${term}」的定義還在用「租約」`).not.toContain('租約');
      expect(definition).toContain('合約');
    }
  });

  it.each(TERMS.map((t) => [t.text, t] as const))('「%s」', (_text, term) => {
    const s = term.source;
    if ((DOMAIN_KINDS as readonly string[]).includes(term.kind)) {
      expect(s.type, `「${term.text}」是${term.kind}，來源必須是 glossary、product 或 code，不得是 generic`).not.toBe('generic');
    } else {
      expect(['action', 'empty', 'aria', 'message'], `「${term.text}」的 kind「${term.kind}」不在清單內`).toContain(term.kind);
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
