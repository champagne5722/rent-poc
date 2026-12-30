import { describe, expect, it } from 'vitest';
import { RULE_DIFFERENCES, SHARED_RULES, TOKEN_DIFFERENCES, type Difference } from './official-differences';
import { isTokenRule, parseCssRules } from './reui-theme';
import { listFiles, readRepoFile } from './source-scan';

// 風格檔和官方安裝出來的樣式檔逐項比對（#1709）。使用者 2026-12-29：「有正確使用框架的風格檔，禁止自己改樣式」。
// 已知的差異與原因在 official-differences.ts；沒有登記的差異一律失敗。

const STYLE_FILE = 'src/components/reui/theme-official.css';
const ROOT = ':root:has([data-official])';
const style = readRepoFile(STYLE_FILE);
const preset = readRepoFile('src/components/reui/official/fixtures/preset-b27GcrRo.css');
const entry = readRepoFile('src/components/reui/reui.css');
const reui = readRepoFile('src/components/reui/theme-reui.css');

const tidy = (text: string) => text.replace(/\s+/g, ' ').replace(/"/g, "'").trim();
const declarationsOf = (body: string) => body.split(';').map(tidy).filter(Boolean);

/** 頂層的每一段：@ 敘述（沒有大括號）與規則。巢狀的內容整段留在 body。 */
function statements(css: string): { name: string; body: string | null }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { name: string; body: string | null }[] = [];
  let depth = 0;
  let start = 0;
  let name = '';
  for (let i = 0; i < clean.length; i += 1) {
    if (clean[i] === '{' && depth++ === 0) {
      name = tidy(clean.slice(start, i));
      start = i + 1;
    } else if (clean[i] === '}' && --depth === 0) {
      out.push({ name, body: tidy(clean.slice(start, i)).replace(/;$/, '') });
      start = i + 1;
    } else if (clean[i] === ';' && depth === 0) {
      out.push({ name: tidy(clean.slice(start, i)), body: null });
      start = i + 1;
    }
  }
  if (tidy(clean.slice(start))) out.push({ name: tidy(clean.slice(start)), body: null });
  return out;
}
const tokensOf = (body: string | null | undefined) => new Map(declarationsOf(body ?? '').map((d) => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1).trim()]));

type Found = Omit<Difference, 'reason'>;
const key = ({ kind, name, official, ours }: Found) => JSON.stringify({ kind, name, official, ours });
const sorted = (list: readonly Found[]) => list.map(key).sort();

/** 風格檔和官方原檔的每一處差異。 */
function diff(ours: string, official: string): { tokens: Found[]; rules: Found[]; repeated: string[] } {
  const mine = statements(ours);
  const theirs = statements(official);
  const a = tokensOf(mine.find((s) => s.name === ROOT)?.body);
  const b = tokensOf(theirs.find((s) => s.name === ':root')?.body);
  const tokens: Found[] = [];
  for (const [name, value] of a) {
    if (!b.has(name)) tokens.push({ kind: 'added', name, ours: value });
    else if (b.get(name) !== value) tokens.push({ kind: 'changed', name, official: b.get(name), ours: value });
  }
  for (const [name, value] of b) if (!a.has(name)) tokens.push({ kind: 'omitted', name, official: value });
  const label = (s: { name: string; body: string | null }) => (s.name === '@font-face' ? `@font-face ${tokensOf(s.body).get('font-family')}` : s.name);
  // 字型名稱已經在 label 裡，內容不重複寫。宣告的字型和 label 不同時照樣留在內容裡
  const content = (s: { name: string; body: string | null }) => (s.name === '@font-face' ? declarationsOf(s.body ?? '').filter((d) => `@font-face ${d.replace(/^font-family: /, '')}` !== label(s)).join('; ') : (s.body ?? undefined));
  const rules: Found[] = [
    ...theirs.filter((s) => s.name !== ':root').map((s): Found => ({ kind: 'omitted', name: label(s) })),
    ...mine.filter((s, i) => s.name !== ROOT || mine.findIndex((x) => x.name === ROOT) !== i).map((s): Found => ({ kind: 'added', name: label(s), ours: content(s) })),
  ];
  const names = declarationsOf(mine.find((s) => s.name === ROOT)?.body ?? '').map((d) => d.slice(0, d.indexOf(':')));
  return { tokens, rules, repeated: names.filter((n, i) => names.indexOf(n) !== i) };
}

/** 也會作用在官方頁的舊外觀規則：選擇器清單裡有任何一段沒排除 data-official，就算。 */
const shared = (css: string) =>
  parseCssRules(css)
    .filter((r) => !isTokenRule(r) && !r.selector.split(/,\s*\n/).every((s) => s.includes(':not(:has([data-official]))')))
    .map((r) => ({ selector: tidy(r.selector), declarations: r.declarations.map((d) => `${d.name}: ${tidy(d.value)}`).join('; ') }));
const plain = (list: readonly { selector: string; declarations: string }[]) => list.map((r) => `${r.selector} { ${r.declarations} }`).sort();

const HOW = '風格檔和官方原版有沒有登記的差異。改法：還原 theme-official.css；真的有決定要改時，在 official-differences.ts 寫一項並附依據';

describe('風格檔 theme-official.css 和官方原版', () => {
  const found = diff(style, preset);

  it('代號：差異只有登記的這些，值也相同', () => {
    expect(sorted(found.tokens), HOW).toEqual(sorted(TOKEN_DIFFERENCES));
    expect(found.repeated, '同一個代號寫了兩次').toEqual([]);
  });

  it('規則：差異只有登記的這些，內容也相同', () => {
    expect(sorted(found.rules), HOW).toEqual(sorted(RULE_DIFFERENCES));
  });

  it('每一項差異都寫了原因，沒有重複的項目', () => {
    for (const list of [TOKEN_DIFFERENCES, RULE_DIFFERENCES]) {
      expect(new Set(list.map((d) => d.name)).size).toBe(list.length);
      for (const d of list) expect(d.reason.length, d.name).toBeGreaterThan(5);
    }
    for (const r of SHARED_RULES) expect(r.reason.length, r.selector).toBeGreaterThan(5);
  });

  describe('改壞會失敗', () => {
    const changed = (from: string, to: string) => {
      expect(style).toContain(from);
      const now = diff(style.replace(from, to), preset);
      return sorted(now.tokens).join() !== sorted(TOKEN_DIFFERENCES).join() || sorted(now.rules).join() !== sorted(RULE_DIFFERENCES).join() || now.repeated.length > 0;
    };
    it.each([
      ['改主色', '--primary: oklch(0.205 0 0);', '--primary: oklch(0.55 0.2 260);'],
      ['改圓角', '--radius: 0.625rem;', '--radius: 0.25rem;'],
      ['改間距', '--spacing: 0.25rem;', '--spacing: 0.3rem;'],
      ['改已登記的值', '--muted-foreground: oklch(0.53 0 0);', '--muted-foreground: oklch(0.4 0 0);'],
      ['改字型', "'Inter Variable', 'PingFang TC'", "'PingFang TC'"],
      ['刪一個代號', '--ring: oklch(0.708 0 0);', ''],
      ['加一個代號', '--ring: oklch(0.708 0 0);', '--ring: oklch(0.708 0 0); --my-accent: red;'],
      ['後面再寫一次同一個代號', '--type-page-weight: 600;', '--type-page-weight: 600; --card: oklch(1 0 0);'],
      ['加一條規則', '/* 根字級', ":root:has([data-official]) [data-slot='button'] { box-shadow: none; }\n/* 根字級"],
      ['另開一段同樣的選擇器', '/* 根字級', ':root:has([data-official]) { --primary: red; }\n/* 根字級'],
      ['改規則的內容', 'color: inherit;', 'color: blue;'],
      ['改規則的範圍', ":not(:disabled) {", ' {'],
      ['加一段 @media', '/* 根字級', '@media (min-width: 1px) { [data-official] { color: red; } }\n/* 根字級'],
      ['換字型的名稱', "'Inter Variable';\n  font-style", "'Other';\n  font-style"],
      ['換字型檔', 'inter-latin-wght-normal.woff2', 'other.woff2'],
      ['匯入另一個樣式檔', '@font-face {', "@import './mine.css';\n@font-face {"],
    ])('%s', (_name, from, to) => {
      expect(changed(from, to)).toBe(true);
    });
  });
});

describe('總入口 reui.css 替風格檔帶進來的官方內容', () => {
  /** 官方 @theme inline 的對照，和總入口不同的。 */
  const mapping = (css: string) => {
    const theirs = tokensOf(statements(preset).find((s) => s.name === '@theme inline')?.body);
    const ours = tokensOf(statements(css).find((s) => s.name === '@theme inline')?.body);
    expect(theirs.size).toBeGreaterThan(35);
    return [...theirs].filter(([name, value]) => ours.get(name) !== value).map(([name]) => `${name}: ${ours.get(name) ?? '沒有'}`);
  };
  // 字型：官方頁由 --official-font 直接套在根容器；沒有這兩個對照時，元件沿用根容器的字型
  // 圓角：--radius-surface 在官方頁是 initial，所以落到後面的算法，和官方相同
  const KNOWN = ['--font-heading: 沒有', '--font-sans: 沒有', '--radius-xl: var(--radius-surface, calc(var(--radius) * 1.4))'];

  it('類別對到代號的方式和官方相同，不同的只有登記的三個', () => {
    expect(mapping(entry)).toEqual(KNOWN);
  });

  it('官方頁的顏色對照沒有被多加的類別繞過：載入順序與檔案固定', () => {
    expect(statements(entry).filter((s) => s.name.startsWith('@import')).map((s) => s.name)).toEqual([
      "@import 'tailwindcss/theme.css' layer(theme)",
      "@import 'tw-animate-css'",
      "@import './shadcn-tailwind.css'",
      "@import './reui-style-nova.css'",
      "@import './theme-linear.css'",
      "@import './theme-reui.css'",
      "@import './theme-official.css'",
      "@import 'tailwindcss/utilities.css'",
    ]);
  });

  it('shadcn-tailwind.css 和官方套件附的檔相同（只多一行出處）', () => {
    expect(readRepoFile('src/components/reui/shadcn-tailwind.css').split('\n').slice(1).join('\n')).toBe(readRepoFile('node_modules/shadcn/dist/tailwind.css'));
  });

  it('改壞會失敗：把主色的類別指到別的代號', () => {
    expect(mapping(entry.replace('--color-primary: var(--primary);', '--color-primary: var(--brand);'))).toContain('--color-primary: var(--brand)');
  });
});

describe('舊外觀不漏進官方頁', () => {
  it('theme-reui.css：也作用在官方頁的規則只有登記的這些', () => {
    expect(plain(shared(reui)), "這些舊外觀的規則會改到官方元件。改法：選擇器開頭寫 :root:has([data-theme='reui']):where(:not(:has([data-official])))").toEqual(plain(SHARED_RULES));
  });

  it('改壞會失敗：清單的間距規則拿掉排除條件（#1709 找到的漏洞）', () => {
    const broken = reui.replace(/(:root:has\(\[data-theme='reui'\]\)):where\(:not\(:has\(\[data-official\]\)\)\)( \[data-slot='item'\])/, '$1$2');
    expect(broken).not.toBe(reui);
    expect(plain(shared(broken))).not.toEqual(plain(SHARED_RULES));
  });

  it('其他樣式檔不碰官方元件的標記', () => {
    const allowed = /^src\/components\/reui\/(theme-(official|linear|reui)|reui|reui-style-nova|shadcn-tailwind)\.css$|^src\/components\/reui\/official\//;
    const touching = listFiles('src', (p) => p.endsWith('.css')).filter((p) => !allowed.test(p) && /data-slot|data-official/.test(readRepoFile(p)));
    expect(touching, '官方元件的外觀只在風格檔').toEqual([]);
  });
});
