import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readRepoFile } from './source-scan';
import { parseCssRules, tokenValues } from './reui-theme';

// 根目錄的 DESIGN.md 是做後台新畫面的人與代理第一份讀到的外觀文件。
// 依據：使用者 2026-12-25「依照現在的設計系統，完全重構 design.md」「我發現照著跑會看到舊的」。
// 這支測試守住下列事項：文件的值等於現行主題檔與官方元件檔；文件不寫已被取代的外觀；文件指到的檔案都在；官方元件預設裝到現行的目錄。

const DOC = 'DESIGN.md';
const THEME = 'src/components/reui/theme-official.css';
const doc = readRepoFile(DOC);
const theme = tokenValues(parseCssRules(readRepoFile(THEME)));

interface Front {
  colors: Record<string, string>;
  typography: Record<string, { fontSize?: string; fontWeight?: number; lineHeight?: string; fontFamily?: string }>;
  rounded: Record<string, string>;
  spacing: Record<string, string>;
  components: Record<string, Record<string, string>>;
}
const frontOf = (text: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '') as Front;

/** 主題檔的 calc(var(--radius) * n) 換成 rem。 */
const times = (base: string, n: number) => `${Number((parseFloat(base) * n).toFixed(4))}rem`;

/** 文件的顏色和主題檔不同的每一處：值不同、文件缺一個、文件多一個。 */
function colorProblems(colors: Readonly<Record<string, string>>): string[] {
  const names = Object.keys(theme).filter((name) => /^oklch\(/.test(theme[name])).map((name) => name.slice(2));
  return [
    ...names.filter((name) => colors[name] !== theme[`--${name}`]).map((name) => `${name}：主題檔是 ${theme[`--${name}`]}，文件是 ${colors[name] ?? '沒有寫'}`),
    ...Object.keys(colors).filter((name) => !names.includes(name)).map((name) => `${name}：主題檔沒有這個顏色`),
  ];
}

/** 已被取代的外觀的字眼（ADR-0119 決議 10、ADR-0121）。 */
const REPLACED = /antd|ant design|linear|靛藍|hairline|surface-[12]|canvas|reui\/ui\/|theme-reui|#[0-9a-f]{6}\b/gi;

describe('DESIGN.md 寫的是現行的外觀', () => {
  const front = frontOf(doc);

  it('顏色等於主題檔', () => {
    expect(Object.keys(front.colors).length).toBeGreaterThan(20);
    expect(colorProblems(front.colors), `以 ${THEME} 為準，改 ${DOC}`).toEqual([]);
  });

  it('字級、字重、行高、圓角與尺寸等於主題檔', () => {
    const size = (name: string) => theme[`--text-${name}`];
    const line = (name: string) => {
      const [, a, b] = /calc\(([\d.]+) \/ ([\d.]+)\)/.exec(theme[`--text-${name}--line-height`]) ?? [];
      return `${Number(((Number(a) / Number(b)) * parseFloat(size(name))).toFixed(4))}rem`;
    };
    const type = front.typography;
    expect(type['page-title'].fontFamily).toBe(theme['--official-font']);
    expect(['page-title', 'section-title', 'body', 'label'].map((role) => String(type[role].fontWeight))).toEqual([theme['--type-page-weight'], theme['--font-weight-medium'], theme['--ui-font-weight'], theme['--font-weight-medium']]);
    for (const [role, name] of [['page-title', '2xl'], ['section-title', 'base'], ['body', 'sm'], ['label', 'xs']]) {
      expect([role, type[role].fontSize, type[role].lineHeight]).toEqual([role, size(name), line(name)]);
    }
    expect(front.rounded).toEqual({ base: theme['--radius'], xl: times(theme['--radius'], 1.4), '2xl': times(theme['--radius'], 1.8), '3xl': times(theme['--radius'], 2.2), '4xl': times(theme['--radius'], 2.6) });
    expect(front.spacing).toEqual({ unit: theme['--spacing'], 'control-height': theme['--control-height'], 'header-height': theme['--shell-header-height'] });
  });

  // 元件的尺寸寫在官方元件檔的 Tailwind 類別，所以把文件的值換回類別，再確認元件檔有同一個類別。
  it('按鈕與標籤的外觀等於官方元件檔', () => {
    const source = (name: string) => readRepoFile(`src/components/reui/official/ui/${name}.tsx`);
    const variant = (src: string, name: string) => new RegExp(`\\b${name}:\\s*"([^"]*)"`).exec(src)?.[1].split(/\s+/) ?? [];
    const base = (src: string) => /cva\(\s*"([^"]*)"/.exec(src)?.[1].split(/\s+/) ?? [];
    const token = (value: string) => /^\{\w+\.([\w-]+)\}$/.exec(value)?.[1] ?? value;
    const steps = (rem: string) => parseFloat(rem) / parseFloat(theme['--spacing']);
    const button = source('button');
    const badge = source('badge');
    const size = /size:\s*\{\s*default:\s*"([^"]*)"/.exec(button)?.[1].split(/\s+/) ?? [];
    const c = front.components;
    expect(Object.keys(c).sort()).toEqual(['badge-secondary', 'button-default', 'button-outline']);
    for (const [key, src, name] of [['button-default', button, 'default'], ['button-outline', button, 'outline'], ['badge-secondary', badge, 'secondary']] as const) {
      expect(variant(src, name), key).toContain(`bg-${token(c[key].backgroundColor)}`);
      expect(base(src), key).toContain(`rounded-${token(c[key].rounded)}`);
    }
    expect(variant(button, 'default')).toContain(`text-${token(c['button-default'].textColor)}`);
    expect(variant(badge, 'secondary')).toContain(`text-${token(c['badge-secondary'].textColor)}`);
    for (const key of ['button-default', 'button-outline']) expect(size).toContain(`h-${steps(front.spacing[token(c[key].height)])}`);
    expect(size).toContain(`px-${steps(c['button-default'].padding.split(' ')[1])}`);
    expect(base(badge)).toContain(`h-${steps(c['badge-secondary'].height)}`);
  });

  it('不寫已被取代的外觀', () => {
    expect(doc.match(REPLACED) ?? []).toEqual([]);
  });

  it('指到的檔案與目錄都在', () => {
    const paths = [...doc.matchAll(/`((?:src|docs|e2e)\/[^`*\s]+)`/g)].map((m) => m[1]);
    expect(paths.length).toBeGreaterThan(10);
    expect(paths.filter((path) => !existsSync(path))).toEqual([]);
  });

  it('「進行中」用官方外框標籤的樣子，不取舊主題的品牌色', () => {
    expect([theme['--state-info-fg'], theme['--state-info-bg'], theme['--state-info-border']]).toEqual(['var(--foreground)', 'var(--background)', 'var(--border)']);
  });

  it('故意寫錯時抓得到：改掉一個顏色、多一個顏色、寫了被取代的外觀', () => {
    expect(colorProblems({ ...front.colors, primary: '#5e6ad2' })).toHaveLength(1);
    expect(colorProblems({ ...front.colors, brand: 'oklch(0.5 0.1 270)' })).toHaveLength(1);
    expect('強調色是靛藍 #5e6ad2'.match(REPLACED)).toHaveLength(2);
  });
});

describe('官方元件預設裝到現行的目錄', () => {
  it('根目錄的 components.json 和專用目錄的那一份指到同一個地方', () => {
    const root = JSON.parse(readRepoFile('components.json'));
    const official = JSON.parse(readRepoFile('src/components/reui/official/components.json'));
    expect(root.style).toBe(official.style);
    expect(root.aliases).toEqual(official.aliases);
  });
});
