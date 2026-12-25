// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import InfoTemplate from '@/components/reui/templates/InfoTemplate';
import { Sheet, SheetContent, SheetTitle } from '@/components/reui/ui/sheet';
import { NAV_LABEL } from '@/lib/nav/labels';
import { queueTypeLabel } from '@/lib/practice-entities/display';
import { ROUTE_REGISTRY } from '../ui-structure/route-registry.mjs';
import { matchesTermText, bannedHitsIn, bareFactTerms, copyHitsIn, staleExceptionRules, DOMAIN_KINDS, EXCEPTIONS, glossaryAvoidEntries, glossaryAvoidWords, hasException, isRegisteredCopy, registeredTermOf, routesWithoutRenderer, TERMS, termPattern, visibleCopyOf } from './check';
import { copyPages, migratedRoutes, RENDERERS, sharedTemplateFiles, stateFilesOf } from './pages';
import { copyOkReason, copyStringsOf, sourceLiterals, visibleSourceCopy } from './source-copy';

// 畫面上的用詞必須登記（#1133、G12）。
// 把登記表（route-registry.mjs）裡每個已遷移的路由渲染出來，取出畫面上的字（標題、標籤、空狀態、給報讀器的名稱），逐段比對 terms.json。
// 沒登記的字讓測試失敗；登記時必須寫來源，來源在下面逐筆查證。使用者自己的資料（名稱、地址）與純數字不比對。
// 展示站的字寫在資料檔（catalog.ts 等）：畫面上對得到資料檔裡寫的字就算有來源（pages.ts 的 derivedFrom），不逐句抄進 terms.json。
// 兩種來源的字都照樣查禁用詞：程式用語、檢查代號、詞彙表 _Avoid_ 欄的詞（GLOSSARY.md）。
// 修正方式：先看這個詞是不是使用者會講的詞。是，就在 terms.json 登記並寫來源（GLOSSARY.md 的詞條、同類產品的用詞加網址，或既有的名稱來源）；
// 不是，就改用登記表裡已經有的詞。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/settings/design-system' }));

// 「第 n／共 m」與上一筆、下一筆（InfoTemplate 的 Pager）在載入後才讀瀏覽器存的列表順序：靜態渲染不跑 effect，也沒有 sessionStorage。
// 渲染「從列表進來」的畫面時，把 Pager 的初始狀態（唯一一個 useState(null)）換成列表順序。只在 listPosition.armed 時生效。
const listPosition = vi.hoisted(() => ({ armed: false, value: { index: 2, total: 5, prev: '/desk/items/a', next: '/desk/items/b' } }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useState: ((init: unknown) => (listPosition.armed && init === null ? [listPosition.value, () => undefined] : actual.useState(init as never))) as unknown as typeof actual.useState };
});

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

/** 「從列表進來」：詳情頁首有「第 n／共 m」與上一筆、下一筆。用審核台詳情頁的版型與標籤，只開版型的這一塊。 */
function listEntryRenders(): { route: string; name: string; html: string; userData: readonly string[]; extra?: readonly string[] }[] {
  listPosition.armed = true;
  try {
    const props = { list: { label: NAV_LABEL.desk, href: '/desk' }, title: '共有人同意書核對', sections: [], aside: { facts: [{ label: '類型', value: queueTypeLabel('co_owner_consent') }] } };
    return [
      { route: '/desk/co-owner-consents/[id]', name: '從列表進來（上一筆、下一筆）', html: renderToStaticMarkup(createElement(InfoTemplate, props)), userData: [] },
      // 引導式建立是在做一筆新的，沒有上一筆、下一筆
      { route: '/desk/co-owner-consents/[id]', name: '引導式建立不顯示上一筆、下一筆', html: renderToStaticMarkup(createElement(InfoTemplate, { ...props, mode: 'guided' })), userData: [] },
    ];
  } finally {
    listPosition.armed = false;
  }
}

const rendered = [
  ...listEntryRenders().map((r) => ({ ...r, copy: visibleCopyOf(r.html) })),
  ...(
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
  ).flat(),
];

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
    // 按鈕有 aria-label 時，裡面的 sr-only 讀不到；沒有 aria-label、不是 sr-only 或不是按鈕時照常檢查
    expect(visibleCopyOf('<button aria-label="收合"><svg></svg><span class="sr-only">Toggle Sidebar</span></button>')).toEqual(['收合']);
    expect(visibleCopyOf('<button><span class="sr-only">Toggle Sidebar</span></button>')).toEqual(['Toggle Sidebar']);
    expect(visibleCopyOf('<button aria-label="收合"><span>Toggle</span></button>')).toEqual(['收合', 'Toggle']);
    expect(visibleCopyOf('<div aria-label="收合"><span class="sr-only">Toggle</span></div>')).toEqual(['收合', 'Toggle']);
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

  it('登記的每一筆都真的出現在畫面上，或寫在真實頁面的原始碼裡（沒有用不到的登記）', () => {
    const all = new Set(rendered.flatMap((r) => r.copy));
    const unused = TERMS.filter((term) => ![...all].some((text) => termPattern(term.text).test(text)) && ![...sourceTexts].some((text) => matchesTermText(text, term.text, true))).map((term) => term.text);
    expect(unused, `這些登記沒有任何畫面或原始碼用到。拿掉，或在 pages.ts 補上會顯示它的畫面：${unused.join('、')}`).toEqual([]);
  });

  it('例外都寫了理由與規則，而且每一條放行的規則不套例外時真的會命中（沒有過期的例外）', () => {
    const all = [...new Set(rendered.flatMap((r) => r.copy))];
    for (const e of EXCEPTIONS) {
      expect(e.reason.trim(), `例外「${e.text}」必須寫理由`).not.toBe('');
      expect(e.rules.length, `例外「${e.text}」必須寫它放行的規則`).toBeGreaterThan(0);
    }
    const stale = staleExceptionRules(EXCEPTIONS, [...all, ...sourceTexts], AVOID);
    expect(stale, `這些例外放行的規則，不套例外時沒有任何畫面或原始碼的字會命中（字改掉了，或規則改了）。拿掉那條規則或整筆例外：\n${stale.join('\n')}`).toEqual([]);
  });
});

/** 每個真實頁面（沒有 derivedFrom 的）要掃的原始碼：頁面自己的檔，加上共用的版型與基礎元件。 */
const realPages = copyPages().filter((p) => p.derivedFrom.length === 0);
const sharedFiles = sharedTemplateFiles();
const sourceCopyOf = (file: string) => visibleSourceCopy(file, read(file));
/** 所有頁面檔、共用版型與產生文字的檔裡，使用者看得到的字（含中文字串與給報讀器的英文）。例外與登記用得到沒有，要看這些。 */
const sourceTexts = new Set([...copyPages().flatMap((p) => p.files), ...sharedFiles].flatMap((f) => [...sourceCopyOf(f).map((s) => s.text), ...copyStringsOf(f, read(f))]));

describe('真實頁面原始碼裡使用者看得到的字都有登記（不靠手寫的渲染清單）', () => {
  it('每個真實頁面的檔、共用版型與它們用的基礎元件，原始碼裡的字都在登記表有來源', () => {
    expect(realPages.length, '沒有真實頁面可檢查').toBeGreaterThan(0);
    expect(sharedFiles.some((f) => f.endsWith('reui/ui/sheet.tsx')), '共用版型用到的基礎元件沒有納入掃描').toBe(true);
    const missing = realPages.flatMap((page) => [...new Set([...page.files, ...sharedFiles])].flatMap((f) => sourceCopyOf(f).filter((s) => registeredTermOf(s.text, true) === null).map((s) => `${f}:${s.line} 「${s.text}」`)));
    expect([...new Set(missing)], `原始碼裡有沒登記的字。在 src/lib/ui-copy/terms.json 登記並寫來源，或改用已登記的詞：\n${[...new Set(missing)].join('\n')}`).toEqual([]);
  });

  it('「從列表進來」的畫面有第 n／共 m 與上一筆、下一筆；引導式建立沒有', () => {
    const [detail, guided] = listEntryRenders().map((r) => visibleCopyOf(r.html));
    expect(detail).toEqual(expect.arrayContaining(['換一筆', '第 2／共 5', '上一筆', '下一筆', '查看屬性']));
    expect(guided).not.toContain('第 2／共 5');
    expect(guided).not.toContain('下一筆');
  });

  it('屬性抽屜打開後的字（屬性、{標題}的屬性、Close）靜態渲染看不到，只能靠原始碼掃描涵蓋', () => {
    // 抽屜的內容經 portal 掛到 document.body，伺服器端渲染（vitest 的 node 環境，沒有 DOM 套件）不輸出。
    // 這個測試一旦失敗，代表抽屜可以渲染了：把抽屜打開的畫面加進 listEntryRenders，不再只靠原始碼掃描。
    expect(renderToStaticMarkup(createElement(Sheet, { open: true }, createElement(SheetContent, null, createElement(SheetTitle, null, '屬性'))))).toBe('');
    const texts = sharedFiles.flatMap((f) => sourceCopyOf(f).map((s) => s.text));
    expect(texts).toEqual(expect.arrayContaining(['屬性', '◯的屬性', 'Close']));
  });

  it('頁面檔同目錄的 error、not-found、loading 自動納入掃描，不靠手寫', () => {
    const files = Object.fromEntries(copyPages().map((p) => [p.route, p.files]));
    expect(files['/desk/co-owner-consents/[id]']).toEqual(expect.arrayContaining(['src/app/desk/co-owner-consents/[id]/error.tsx', 'src/app/desk/co-owner-consents/[id]/not-found.tsx', 'src/app/desk/co-owner-consents/[id]/loading.tsx']));
    expect(files['/desk']).toContain('src/app/desk/(list)/loading.tsx');
    // 每個頁面檔旁邊真的存在的，都在清單裡
    for (const page of copyPages()) {
      for (const state of stateFilesOf(page.files[0], (p) => existsSync(join(ROOT, p)))) expect(page.files, `${page.route} 漏了 ${state}`).toContain(state);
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

  it('事實標籤的位置必須代表數字：空置 {any} 這種什麼字都收的位置被抓到（自我測試）', () => {
    expect(bareFactTerms([{ kind: 'fact', text: '空置 {any}' }, { kind: 'fact', text: '空置 {title} 天' }, { kind: 'fact', text: '空置 {date}' }])).toEqual(['空置 {any}', '空置 {title} 天', '空置 {date}']);
    expect(bareFactTerms([{ kind: 'fact', text: '空置 {n} 天' }, { kind: 'fact', text: '寬 {px}' }, { kind: 'fact', text: '{any}：空置 {n} 天' }])).toEqual([]);
  });

  it('過期的例外被抓到：放行的規則在那段字上不會命中（自我測試）', () => {
    const live = [{ text: '退回的同意書不計入門檻。', rules: ['counting-rule'], reason: '測試' }];
    expect(staleExceptionRules(live, ['退回的同意書不計入門檻。'], [])).toEqual([]);
    // 字還在、規則已經不擋它：放行的規則過期
    const staleRule = [{ text: '照常寫的一句話', rules: ['counting-rule'], reason: '測試' }];
    expect(staleExceptionRules(staleRule, ['照常寫的一句話'], [])).toEqual(['照常寫的一句話／counting-rule']);
    // 一筆例外放行兩條規則，只有一條還在擋：另一條被抓到
    const half = [{ text: '退回的同意書不計入門檻。', rules: ['counting-rule', 'dash'], reason: '測試' }];
    expect(staleExceptionRules(half, ['退回的同意書不計入門檻。'], [])).toEqual(['退回的同意書不計入門檻。／dash']);
    // 字已經不在畫面與原始碼：也算過期
    expect(staleExceptionRules(live, ['別的字'], [])).toEqual(['退回的同意書不計入門檻。／counting-rule']);
  });

  it('頁面檔同目錄的 error、not-found、loading 自動找出來（自我測試）', () => {
    const exists = (p: string) => ['src/app/x/error.tsx', 'src/app/x/loading.tsx', 'src/app/y/page.tsx'].includes(p);
    expect(stateFilesOf('src/app/x/page.tsx', exists)).toEqual(['src/app/x/error.tsx', 'src/app/x/loading.tsx']);
    expect(stateFilesOf('src/app/y/page.tsx', exists)).toEqual([]);
  });

  it('原始碼的字：文字與 {…} 夾在一起合成一段，報讀器的英文名稱抓得到，className 不算（自我測試）', () => {
    const texts = (code: string) => visibleSourceCopy('x.tsx', code).map((s) => s.text);
    expect(texts('const a = <p>第 {i}／共 {n}</p>;')).toEqual(['第 ◯／共 ◯']);
    expect(texts('const a = <p>{title}的屬性</p>;')).toEqual(['◯的屬性']);
    expect(texts('const a = <span className="sr-only">Close</span>;')).toEqual(['Close']);
    expect(texts('const a = <b aria-label="Close" className="cn-sheet-close" data-slot="x" />;')).toEqual(['Close']);
    expect(texts('const a = `共 ${n} 筆`; const b = "換一筆";')).toEqual(['共 ◯ 筆', '換一筆']);
    expect(texts('const a = <p className="p-4 flex">{label}</p>;')).toEqual([]);
    // 沒登記的字抓得到，登記過的抓不到
    expect(registeredTermOf('隨便寫的新字', true)).toBeNull();
    expect(registeredTermOf('第 ◯／共 ◯', true)).not.toBeNull();
  });

  it('copy-ok: 標記要有理由：沒有理由的標記不放行（自我測試）', () => {
    expect(copyOkReason('// copy-ok: 引用舊畫面的字當測試資料')).toBe('引用舊畫面的字當測試資料');
    expect(copyOkReason('{/* copy-ok: 法定文件名 */}')).toBe('法定文件名');
    expect(copyOkReason('// copy-ok:')).toBeNull();
    expect(copyOkReason('// copy-ok:   ')).toBeNull();
    expect(copyOkReason('{/* copy-ok: */}')).toBeNull();
    expect(copyOkReason('const a = 1;')).toBeNull();
    const source = ['// copy-ok:', "const a = '進行中的流動';", '// copy-ok: 理由', "const b = '進行中的流動';"].join('\n');
    expect(visibleSourceCopy('x.ts', source).map((s) => s.line)).toEqual([2]);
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
