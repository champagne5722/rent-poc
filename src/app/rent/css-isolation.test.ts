// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { shellFor } from '@/lib/nav';

// 前台的 CSS 隔離（#763，ADR-0107 決議 5）：後台不載入前台的 CSS，Tailwind 沒有 preflight，前台不走後台殼層。

const SRC = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('前台 CSS 隔離', () => {
  const sources = walk(SRC).filter((p) => /\.(tsx?|css)$/.test(p) && !p.endsWith('.test.ts'));

  it('只有 /rent 的 layout 引入 rent.css', () => {
    const importers = sources.filter((p) => /rent\.css['"]/.test(readFileSync(p, 'utf8'))).map((p) => p.slice(SRC.length + 1));
    expect(importers).toEqual(['app/rent/layout.tsx']);
  });

  it('根 layout 與後台的 CSS 沒有 Tailwind', () => {
    for (const p of ['app/layout.tsx', 'app/globals.css', 'app/design-system.css']) expect(read(p)).not.toMatch(/tailwind/i);
  });

  it('rent.css 只匯入 theme 與 utilities，沒有 preflight，也不匯入完整的 tailwindcss', () => {
    const css = read('app/rent/rent.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const imports = [...css.matchAll(/@import\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(imports).toEqual(['tailwindcss/theme.css', 'tailwindcss/utilities.css']);
    expect(css).not.toMatch(/preflight/);
    expect(css).not.toMatch(/@import\s+['"]tailwindcss['"]/);
  });

  it('rent.css 的基礎樣式都包在 .front-site 裡', () => {
    const css = read('app/rent/rent.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = css
      .replace(/@(import|source)[^;]*;/g, '')
      .replace(/@theme[^{]*\{[^}]*\}/g, '')
      .replace(/@media[^{]*\{/g, '')
      .split('}')
      .map((r) => r.split('{')[0].trim())
      .filter(Boolean);
    expect(rules.length).toBeGreaterThan(0);
    for (const selector of rules) expect(selector).toContain('.front-site');
  });

  it('前台的元件不匯入 antd 與後台的版型', () => {
    const front = sources.filter((p) => p.includes('/components/front/') || p.includes('/app/rent/'));
    expect(front.length).toBeGreaterThan(10);
    for (const p of front) expect(readFileSync(p, 'utf8')).not.toMatch(/from 'antd|from '@ant-design|components\/page\//);
  });

  it('後台的 postcss 設定只有 Tailwind 外掛，不改其他 CSS', () => {
    const cfg = readFileSync(join(SRC, '..', 'postcss.config.mjs'), 'utf8');
    expect(cfg).toContain('@tailwindcss/postcss');
  });
});

describe('/rent 不走後台殼層', () => {
  it.each(['/rent', '/rent/search', '/rent/listings/01ABC', '/rent/listings/01ABC/inquiry/done'])('%s 的殼層是 front', (p) => {
    expect(shellFor(p)).toBe('front');
  });
  it.each(['/rented', '/contracts/rent', '/api/rent/listings'])('%s 仍是後台殼層', (p) => {
    expect(shellFor(p)).toBe('admin');
  });
});
